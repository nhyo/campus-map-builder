// Reads campus-map.config.json: merges the preset under it, substitutes ${VAR} in file
// paths, resolves paths against the config file's folder, checks the structure (JSON
// Schema) and every mapping expression, and loads the lookup tables.

import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ExpressionError, checkExpression, type Expression } from '../mapping/expression.ts';
import {
	LAYERS,
	LINE_LAYERS,
	TARGET_FIELDS,
	type BuilderConfig,
	type FieldMap,
	type LayerName,
	type LookupSpec,
	type TargetField
} from './types.ts';
import { SOURCE_FIELDS, SOURCE_KINDS, type RoutingConfig, type RoutingInputSpec, type SourceKind } from '../routing/settings.ts';

export const CONFIG_FILE_NAME = 'campus-map.config.json';
const PRESETS_DIR = fileURLToPath(new URL('../../presets/', import.meta.url));
const CONFIG_SCHEMA = fileURLToPath(new URL('../../schemas/config.schema.json', import.meta.url));

export class ConfigError extends Error {
	readonly problems: string[];
	constructor(problems: string[]) {
		super(`Configuration problems:\n- ${problems.join('\n- ')}`);
		this.name = 'ConfigError';
		this.problems = problems;
	}
}

export type LayerFields = Partial<Record<TargetField, Expression | null>>;

/** A routing source layer with its checked expressions. */
export interface LoadedSource {
	inputs: RoutingInputSpec[];
	fields: Record<string, Expression | null>;
	objectId: Expression;
	noteName?: string;
	idPrefix?: string;
	note?: string;
}

export interface LoadedRouting {
	config: RoutingConfig;
	sources: Partial<Record<SourceKind, LoadedSource>>;
	segmentFields: Record<string, Expression | null>;
}

/** Default id of a source feature: OBJECTID when the data has one. */
const DEFAULT_OBJECT_ID: Expression = { field: 'OBJECTID' };

export interface LoadedConfig {
	/** Merged with the preset; `file` paths are absolute. */
	config: BuilderConfig;
	/** Folder of the config file; relative paths start here. */
	baseDir: string;
	/** Checked expressions per layer (`fields` overlaid with `layers.<name>.fields`). */
	fields: Record<LayerName, LayerFields>;
	lookups: Map<string, Map<string, unknown>>;
	outputDir: string;
	/** Layers that have at least one input file. */
	layers: LayerName[];
	/** The routing section, checked; null when the config has none. */
	routing: LoadedRouting | null;
}

export interface LoadOptions {
	/** `--var NAME=value`; overrides `vars` in the config and preset. */
	vars?: Record<string, string>;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Objects merge key by key; anything else (arrays, null, scalars) in `over` replaces `base`. */
export function deepMerge<T>(base: T, over: unknown): T {
	if (!isPlainObject(base) || !isPlainObject(over)) return (over === undefined ? base : over) as T;
	const out: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) out[key] = key in out ? deepMerge(out[key], value) : value;
	return out as T;
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));

export async function readPreset(name: string): Promise<Record<string, unknown>> {
	if (!/^[a-z0-9-]+$/.test(name)) throw new ConfigError([`preset "${name}": not a preset name`]);
	try {
		const preset = await readJson(resolve(PRESETS_DIR, name, 'preset.json'));
		if (!isPlainObject(preset)) throw new Error('not an object');
		delete preset.name;
		delete preset.description;
		return preset;
	} catch (error) {
		throw new ConfigError([`preset "${name}": cannot be read (${(error as Error).message})`]);
	}
}

function substitute(text: string, vars: Record<string, string>, where: string, problems: string[]): string {
	return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => {
		if (name in vars) return vars[name]!;
		problems.push(`${where}: \${${name}} is not set (add it to "vars" or pass --var ${name}=<path>)`);
		return whole;
	});
}

/** Applies vars and resolves every `file` value (inputs, lookups, routing sources). */
function resolveFiles(node: unknown, baseDir: string, vars: Record<string, string>, path: string, problems: string[]): unknown {
	if (Array.isArray(node)) return node.map((item, i) => resolveFiles(item, baseDir, vars, `${path}[${i}]`, problems));
	if (!isPlainObject(node)) return node;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(node)) {
		const where = path ? `${path}.${key}` : key;
		if (key === 'file' && typeof value === 'string') {
			const text = substitute(value, vars, where, problems);
			out[key] = isAbsolute(text) ? resolve(text) : resolve(baseDir, text);
		} else if (key === 'fields' || key === 'site') {
			out[key] = value; // expressions and site settings have no paths
		} else {
			out[key] = resolveFiles(value, baseDir, vars, where, problems);
		}
	}
	return out;
}

let schemaValidator: ReturnType<Ajv2020['compile']> | null = null;
async function structureProblems(config: unknown): Promise<string[]> {
	if (!schemaValidator) {
		const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
		schemaValidator = ajv.compile((await readJson(CONFIG_SCHEMA)) as object);
	}
	if (schemaValidator(config)) return [];
	return (schemaValidator.errors ?? []).map((e) => {
		const at = e.instancePath ? e.instancePath.slice(1).replaceAll('/', '.') : '(top level)';
		const extra = e.keyword === 'additionalProperties' ? ` "${(e.params as { additionalProperty: string }).additionalProperty}"` : '';
		return `${at}: ${e.message}${extra}`;
	});
}

/** Checked expressions of one layer; `failed` lists targets whose expression had a problem. */
function layerFields(config: BuilderConfig, layer: LayerName, problems: string[]): { fields: LayerFields; failed: Set<TargetField> } {
	const merged: FieldMap = { ...config.fields, ...config.layers?.[layer]?.fields };
	const fields: LayerFields = {};
	const failed = new Set<TargetField>();
	for (const target of TARGET_FIELDS) {
		if (!(target in merged)) continue;
		const source = config.layers?.[layer]?.fields && target in config.layers[layer].fields! ? `layers.${layer}.fields` : 'fields';
		try {
			fields[target] = checkExpression(merged[target], `${source}.${target}`);
		} catch (error) {
			if (!(error instanceof ExpressionError)) throw error;
			failed.add(target);
			problems.push(error.message);
		}
	}
	return { fields, failed };
}

function checked(input: unknown, path: string, problems: string[]): Expression | null | undefined {
	try {
		return checkExpression(input as never, path);
	} catch (error) {
		if (!(error instanceof ExpressionError)) throw error;
		problems.push(error.message);
		return undefined;
	}
}

function routingSection(config: BuilderConfig, problems: string[]): LoadedRouting | null {
	const routing = config.routing as RoutingConfig | undefined;
	if (!routing) return null;
	const sources: LoadedRouting['sources'] = {};
	for (const kind of SOURCE_KINDS) {
		const spec = routing.sources?.[kind];
		if (!spec) continue;
		const fields: Record<string, Expression | null> = {};
		let ok = true;
		for (const [name, input] of Object.entries(spec.fields ?? {})) {
			const expr = checked(input, `routing.sources.${kind}.fields.${name}`, problems);
			if (expr === undefined) ok = false;
			else fields[name] = expr;
		}
		for (const required of SOURCE_FIELDS[kind].required) {
			if (!fields[required] && ok) problems.push(`routing.sources.${kind}: no mapping for ${required} (set routing.sources.${kind}.fields.${required})`);
		}
		const objectId = spec.objectId === undefined ? DEFAULT_OBJECT_ID : checked(spec.objectId, `routing.sources.${kind}.objectId`, problems);
		sources[kind] = { inputs: spec.inputs, fields, objectId: objectId ?? DEFAULT_OBJECT_ID, noteName: spec.noteName, idPrefix: spec.idPrefix, note: spec.note };
	}
	const segmentFields: Record<string, Expression | null> = {};
	for (const [name, input] of Object.entries(routing.segments?.fields ?? {})) {
		const expr = checked(input, `routing.segments.fields.${name}`, problems);
		if (expr !== undefined) segmentFields[name] = expr;
	}
	return { config: routing, sources, segmentFields };
}

async function loadLookup(name: string, spec: LookupSpec): Promise<Map<string, unknown>> {
	if ('values' in spec) return new Map(Object.entries(spec.values));
	const data = await readJson(spec.file);
	let rows: unknown[] | null = null;
	if (Array.isArray(data)) rows = data;
	else if (isPlainObject(data) && data.type === 'FeatureCollection' && Array.isArray(data.features)) rows = data.features;
	const table = new Map<string, unknown>();
	if (!rows) {
		if (!isPlainObject(data)) throw new Error('expected an array, a FeatureCollection or an object');
		for (const [key, value] of Object.entries(data)) {
			table.set(key, spec.value && isPlainObject(value) ? value[spec.value] : value);
		}
		return table;
	}
	if (!spec.key) throw new Error(`lookup "${name}" reads a list: "key" names the key column`);
	for (const row of rows) {
		const record = isPlainObject(row) && isPlainObject(row.properties) ? row.properties : row;
		if (!isPlainObject(record)) continue;
		const key = record[spec.key];
		if (key === undefined || key === null) continue;
		table.set(String(key), spec.value ? record[spec.value] : record);
	}
	return table;
}

/** Turns a raw config object (already parsed) into a loaded config. */
export async function resolveConfig(raw: unknown, baseDir: string, options: LoadOptions = {}): Promise<LoadedConfig> {
	if (!isPlainObject(raw)) throw new ConfigError(['the configuration must be a JSON object']);
	let merged: Record<string, unknown> = raw;
	if (typeof raw.preset === 'string') merged = deepMerge(await readPreset(raw.preset), raw);

	const problems: string[] = [];
	const vars = { ...(merged.vars as Record<string, string> | undefined), ...options.vars };
	const config = resolveFiles(merged, baseDir, vars, '', problems) as BuilderConfig;
	problems.push(...(await structureProblems(config)));
	if (problems.length) throw new ConfigError(problems);

	const layers = LAYERS.filter((layer) => (config.inputs?.[layer]?.length ?? 0) > 0);
	if (!layers.includes('buildings') && !layers.includes('routes')) {
		problems.push('inputs: give at least "buildings" or "routes"');
	}
	const fields = {} as Record<LayerName, LayerFields>;
	for (const layer of LAYERS) {
		const checked = layerFields(config, layer, problems);
		fields[layer] = checked.fields;
		if (!layers.includes(layer)) continue;
		for (const required of ['buildingId', 'floor'] as const) {
			if (!fields[layer][required] && !checked.failed.has(required)) {
				problems.push(`${layer}: no mapping for ${required} (set fields.${required})`);
			}
		}
		if (LINE_LAYERS.has(layer) && !fields[layer].featureId && !checked.failed.has('featureId')) {
			problems.push(
				`${layer}: no mapping for featureId; lines need an id unique in the file (use { "generate": "geometry-hash" } if the data has none)`
			);
		}
	}

	const routing = routingSection(config, problems);
	if (routing && !layers.includes('routes') && !layers.includes('differentLevel')) {
		problems.push('routing: the routing data is built from the network lines; give inputs.routes or inputs.differentLevel');
	}

	const lookups = new Map<string, Map<string, unknown>>();
	for (const [name, spec] of Object.entries(config.lookups ?? {})) {
		try {
			lookups.set(name, await loadLookup(name, spec));
		} catch (error) {
			problems.push(`lookups.${name}: ${(error as Error).message}`);
		}
	}
	const used = new Set<string>();
	const collect = (expr: Expression | null | undefined) => {
		if (!expr) return;
		if (expr.lookup) used.add(expr.lookup);
		for (const branch of expr.firstOf ?? []) collect(branch as Expression);
	};
	for (const layer of LAYERS) for (const expr of Object.values(fields[layer])) collect(expr);
	for (const source of Object.values(routing?.sources ?? {})) {
		for (const expr of Object.values(source.fields)) collect(expr);
		collect(source.objectId);
	}
	for (const expr of Object.values(routing?.segmentFields ?? {})) collect(expr);
	for (const name of used) if (!config.lookups?.[name]) problems.push(`lookup "${name}" is used but not defined in "lookups"`);

	if (problems.length) throw new ConfigError(problems);
	return {
		config,
		baseDir,
		fields,
		lookups,
		layers,
		routing,
		outputDir: resolve(baseDir, config.output?.dir ?? 'out')
	};
}

export async function loadConfig(path: string, options: LoadOptions = {}): Promise<LoadedConfig> {
	let raw: unknown;
	try {
		raw = await readJson(path);
	} catch (error) {
		throw new ConfigError([`${path}: cannot be read as JSON (${(error as Error).message})`]);
	}
	return resolveConfig(raw, dirname(resolve(path)), options);
}
