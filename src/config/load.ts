// Reads campus-map.config.json: merges the preset under it, substitutes ${VAR} in file
// paths, resolves paths against the config file's folder, checks the structure (JSON
// Schema) and every mapping expression, and loads the lookup tables.

import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { readDataFile } from '../formats/read.ts';
import { JsonFileError, readFailure, readJsonFile } from '../json-file.ts';
import type { Lang } from '../report/issues.ts';
import { needsReview, reviewName } from '../names/sources.ts';
import { both, closest, type Bilingual } from '../text.ts';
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
	/** The problems in English. */
	readonly problems: string[];
	readonly localized: Bilingual[];
	constructor(problems: Bilingual[]) {
		super(`Configuration problems:\n- ${problems.map((p) => p.en).join('\n- ')}`);
		this.name = 'ConfigError';
		this.localized = problems;
		this.problems = problems.map((p) => p.en);
	}
	text(lang: Lang): string {
		return `${lang === 'zh-CN' ? '配置有问题：' : 'Configuration problems:'}\n- ${this.localized.map((p) => p[lang]).join('\n- ')}`;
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

export interface HeldName {
	file: string;
	osmId: string;
	name: string;
	problems: Bilingual[];
}

export interface LoadedConfig {
	/** Merged with the preset; `file` paths are absolute. */
	config: BuilderConfig;
	/** Folder of the config file; relative paths start here. */
	baseDir: string;
	/** Checked expressions per layer (`fields` overlaid with `layers.<name>.fields`). */
	fields: Record<LayerName, LayerFields>;
	lookups: Map<string, Map<string, unknown>>;
	/** Rows of name tables whose sources do not confirm the name; they are not in `lookups`. */
	heldNames: HeldName[];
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

/** Names of the built-in presets. */
export async function presetNames(): Promise<string[]> {
	const entries = await readdir(PRESETS_DIR, { withFileTypes: true });
	return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

export async function readPreset(name: string): Promise<Record<string, unknown>> {
	if (!/^[a-z0-9-]+$/.test(name)) throw new ConfigError([both(`preset "${name}"：不是预设名称`, `preset "${name}": not a preset name`)]);
	try {
		const preset = await readJsonFile(resolve(PRESETS_DIR, name, 'preset.json'));
		if (!isPlainObject(preset)) throw new Error('not an object');
		delete preset.name;
		delete preset.description;
		return preset;
	} catch (error) {
		if (error instanceof JsonFileError && error.kind === 'missing') {
			const names = await presetNames();
			throw new ConfigError([both(`没有预设 "${name}"（现有：${names.join('、')}）`, `preset "${name}" does not exist (available: ${names.join(', ')})`)]);
		}
		const reason = readFailure(error);
		throw new ConfigError([both(`preset "${name}"：${reason['zh-CN']}`, `preset "${name}": ${reason.en}`)]);
	}
}

function substitute(text: string, vars: Record<string, string>, where: string, problems: Bilingual[]): string {
	return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => {
		if (name in vars) return vars[name]!;
		problems.push(both(`${where}：变量 \${${name}} 没有值（写进 "vars"，或加 --var ${name}=<路径>）`, `${where}: \${${name}} is not set (add it to "vars" or pass --var ${name}=<path>)`));
		return whole;
	});
}

/** Applies vars and resolves every `file` value (inputs, lookups, routing sources). */
function resolveFiles(node: unknown, baseDir: string, vars: Record<string, string>, path: string, problems: Bilingual[]): unknown {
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
function structureProblem(e: ErrorObject): Bilingual {
	const path = e.instancePath.slice(1).replaceAll('/', '.');
	const say = (zh: string, en: string) => both(`${path || '（最外层）'}：${zh}`, `${path || '(top level)'}: ${en}`);
	switch (e.keyword) {
		case 'additionalProperties': {
			const key = (e.params as { additionalProperty: string }).additionalProperty;
			const hint = closest(key, Object.keys((e.parentSchema as { properties?: object }).properties ?? {}));
			return say(`不认识的键 "${key}"${hint ? `（是不是 "${hint}"？）` : ''}`, `${e.message} "${key}"${hint ? ` (did you mean "${hint}"?)` : ''}`);
		}
		case 'required':
			return say(`缺少 "${(e.params as { missingProperty: string }).missingProperty}"`, e.message ?? '');
		case 'type':
			return say(`类型应当是 ${[(e.params as { type: string | string[] }).type].flat().join(' 或 ')}`, e.message ?? '');
		case 'enum': {
			const allowed = (e.params as { allowedValues: unknown[] }).allowedValues.map((v) => JSON.stringify(v));
			return say(`只能是 ${allowed.join('、')}`, `must be one of ${allowed.join(', ')}`);
		}
		case 'const': {
			const allowed = JSON.stringify((e.params as { allowedValue: unknown }).allowedValue);
			return say(`应当是 ${allowed}`, `must be ${allowed}`);
		}
		case 'oneOf':
			return say('不符合任何一种允许的写法', 'matches none of the allowed forms');
		case 'minLength':
		case 'minItems':
			return say('不能为空', 'must not be empty');
		default:
			return say(e.message ?? e.keyword, e.message ?? e.keyword);
	}
}

async function structureProblems(config: unknown): Promise<Bilingual[]> {
	if (!schemaValidator) {
		const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true, verbose: true });
		schemaValidator = ajv.compile((await readJsonFile(CONFIG_SCHEMA)) as object);
	}
	if (schemaValidator(config)) return [];
	return (schemaValidator.errors ?? []).map(structureProblem);
}

/** Checked expressions of one layer; `failed` lists targets whose expression had a problem. */
function layerFields(config: BuilderConfig, layer: LayerName, problems: Bilingual[]): { fields: LayerFields; failed: Set<TargetField> } {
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
			problems.push(both(error.zh, error.message));
		}
	}
	return { fields, failed };
}

function checked(input: unknown, path: string, problems: Bilingual[]): Expression | null | undefined {
	try {
		return checkExpression(input as never, path);
	} catch (error) {
		if (!(error instanceof ExpressionError)) throw error;
		problems.push(both(error.zh, error.message));
		return undefined;
	}
}

function routingSection(config: BuilderConfig, problems: Bilingual[]): LoadedRouting | null {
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
			if (!fields[required] && ok) problems.push(both(`routing.sources.${kind}：没有 ${required} 的映射（请设置 routing.sources.${kind}.fields.${required}）`, `routing.sources.${kind}: no mapping for ${required} (set routing.sources.${kind}.fields.${required})`));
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

async function loadLookup(name: string, spec: LookupSpec, held: HeldName[]): Promise<Map<string, unknown>> {
	if ('values' in spec) return new Map(Object.entries(spec.values));
	const data = await readDataFile(spec.file);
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
		// The table that `names` writes: a name without two independent sources stays out.
		if (spec.key === 'osmId' && spec.value === 'name' && needsReview(record)) {
			const review = reviewName(record);
			if (!review.ok) {
				held.push({ file: spec.file, osmId: String(key), name: String(record.name), problems: review.problems });
				continue;
			}
		}
		table.set(String(key), spec.value ? record[spec.value] : record);
	}
	return table;
}

/** Turns a raw config object (already parsed) into a loaded config. */
/**
 * Preset, paths and structure only. `fetch` needs no more: it runs before there are any
 * data files to list in `inputs` or to map.
 */
async function mergeConfig(raw: unknown, baseDir: string, options: LoadOptions): Promise<BuilderConfig> {
	if (!isPlainObject(raw)) throw new ConfigError([both('配置必须是一个 JSON 对象', 'the configuration must be a JSON object')]);
	let merged: Record<string, unknown> = raw;
	if (typeof raw.preset === 'string') merged = deepMerge(await readPreset(raw.preset), raw);

	const problems: Bilingual[] = [];
	const vars = { ...(merged.vars as Record<string, string> | undefined), ...options.vars };
	const config = resolveFiles(merged, baseDir, vars, '', problems) as BuilderConfig;
	problems.push(...(await structureProblems(config)));
	if (problems.length) throw new ConfigError(problems);
	return config;
}

export async function resolveConfig(raw: unknown, baseDir: string, options: LoadOptions = {}): Promise<LoadedConfig> {
	const config = await mergeConfig(raw, baseDir, options);
	const problems: Bilingual[] = [];
	const layers = LAYERS.filter((layer) => (config.inputs?.[layer]?.length ?? 0) > 0);
	if (!layers.includes('buildings') && !layers.includes('routes')) {
		problems.push(
			both(
				'inputs：至少要有 "buildings" 或 "routes"（用 inspect <文件> --write 加入数据文件）',
				'inputs: give at least "buildings" or "routes" (add data files with inspect <file> --write)'
			)
		);
	}
	const fields = {} as Record<LayerName, LayerFields>;
	for (const layer of LAYERS) {
		const checked = layerFields(config, layer, problems);
		fields[layer] = checked.fields;
		if (!layers.includes(layer)) continue;
		for (const required of ['buildingId', 'floor'] as const) {
			if (!fields[layer][required] && !checked.failed.has(required)) {
				problems.push(
					both(
						`${layer}：没有 ${required} 的映射（设置 layers.${layer}.fields.${required} 或 fields.${required}；inspect 会给出建议）`,
						`${layer}: no mapping for ${required} (set layers.${layer}.fields.${required} or fields.${required}; inspect suggests one)`
					)
				);
			}
		}
		if (LINE_LAYERS.has(layer) && !fields[layer].featureId && !checked.failed.has('featureId')) {
			problems.push(
				both(
					`${layer}：没有 featureId 的映射；线需要在本层唯一的 ID（数据里没有时用 { "generate": "geometry-hash" }）`,
					`${layer}: no mapping for featureId; lines need an id unique in the file (use { "generate": "geometry-hash" } if the data has none)`
				)
			);
		}
	}

	const routing = routingSection(config, problems);
	if (routing && !layers.includes('routes') && !layers.includes('differentLevel')) {
		// Without indoor lines, routes run outdoors between buildings: that takes outlines and paths.
		const outlines = layers.includes('buildings') || Boolean(routing.sources.footprints);
		const paths = (routing.config.outdoor?.source ?? 'none') !== 'none';
		if (!outlines || !paths) {
			problems.push(
				both(
					'routing：没有室内通道线（inputs.routes 或 inputs.differentLevel）时只能规划室外路线，需要 inputs.buildings 和 routing.outdoor；只要地图时删掉 routing 一节',
					'routing: without indoor lines (inputs.routes or inputs.differentLevel) only outdoor routes are possible, which need inputs.buildings and routing.outdoor; remove the routing section for a map only'
				)
			);
		}
	}

	const lookups = new Map<string, Map<string, unknown>>();
	const heldNames: HeldName[] = [];
	for (const [name, spec] of Object.entries(config.lookups ?? {})) {
		try {
			lookups.set(name, await loadLookup(name, spec, heldNames));
		} catch (error) {
			const reason = readFailure(error);
			problems.push(both(`lookups.${name}：${reason['zh-CN']}`, `lookups.${name}: ${reason.en}`));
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
	for (const name of used) if (!config.lookups?.[name]) problems.push(both(`映射里用到了 lookup "${name}"，但 "lookups" 里没有定义`, `lookup "${name}" is used but not defined in "lookups"`));

	if (problems.length) throw new ConfigError(problems);
	return {
		config,
		baseDir,
		fields,
		lookups,
		heldNames,
		layers,
		routing,
		outputDir: resolve(baseDir, config.output?.dir ?? 'out')
	};
}

async function readConfig(path: string): Promise<unknown> {
	try {
		return await readJsonFile(path);
	} catch (error) {
		const reason = readFailure(error);
		const missing = error instanceof JsonFileError && error.kind === 'missing';
		throw new ConfigError([
			both(
				`${path}：${reason['zh-CN']}${missing ? '（用 init 新建配置，或用 --config 指定位置）' : ''}`,
				`${path}: ${reason.en}${missing ? ' (create one with init, or name it with --config)' : ''}`
			)
		]);
	}
}

export async function loadConfig(path: string, options: LoadOptions = {}): Promise<LoadedConfig> {
	return resolveConfig(await readConfig(path), dirname(resolve(path)), options);
}

/** The config for `fetch` and `names`, which may not have data files or mappings yet. */
export async function loadConfigStructure(path: string, options: LoadOptions = {}): Promise<Pick<LoadedConfig, 'config' | 'baseDir'>> {
	const baseDir = dirname(resolve(path));
	return { config: await mergeConfig(await readConfig(path), baseDir, options), baseDir };
}
