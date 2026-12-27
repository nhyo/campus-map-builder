// Adds inspected files and suggested mappings to a config. Only fills gaps: an input or
// mapping that the config (or its preset) already has is never changed.

import { isAbsolute, relative, resolve } from 'node:path';
import type { BuilderConfig, InputSpec, LayerName } from '../config/types.ts';
import { both, type Bilingual } from '../text.ts';
import { whereMisses, type Where } from './split.ts';
import type { LayerSuggestion } from './suggest.ts';
import type { RoutingSuggestion } from './routing.ts';

export interface ConfigUpdate {
	config: Record<string, any>;
	added: { path: string; value: unknown }[];
	kept: Bilingual[];
	/** Data that an existing input leaves out or takes in by mistake; the config has to be changed by hand. */
	missed: Bilingual[];
}

/** Path as written in the config: relative to its folder, with forward slashes. */
export function configPath(baseDir: string, file: string): string {
	return (relative(baseDir, file) || file).replaceAll('\\', '/');
}

const missedKinds = (at: string, path: string, where: Where) =>
	both(
		`${at} 已有 ${path}，但它的 where 没有正好选出这些要素；要改成 ${JSON.stringify(where)}`,
		`${at} already has ${path}, but its where does not pick out exactly these features; it should be ${JSON.stringify(where)}`
	);

/**
 * `raw` is the config file as written; `merged` the same with its preset underneath and
 * `resolveInput` turns a `file` value into an absolute path.
 */
export function planUpdate(
	raw: Record<string, any>,
	merged: Partial<BuilderConfig>,
	baseDir: string,
	suggestions: LayerSuggestion[],
	resolveInput: (file: string) => string = (file) => (isAbsolute(file) ? resolve(file) : resolve(baseDir, file)),
	routing: RoutingSuggestion[] = []
): ConfigUpdate {
	const config = structuredClone(raw);
	const update: ConfigUpdate = { config, added: [], kept: [], missed: [] };
	for (const { layer, files, where, fields } of suggestions) {
		const present = (merged.inputs?.[layer] ?? []) as InputSpec[];
		const fromPreset = present.length > 0 && !raw.inputs?.[layer];
		const known = new Set(present.map((input) => resolveInput(input.file)));
		const fresh = files.filter((file) => !known.has(resolve(file)));
		for (const file of files) {
			const filter = where?.[file];
			const inputs = present.filter((input) => resolveInput(input.file) === resolve(file));
			if (filter && inputs.length && inputs.every((input) => whereMisses(input.where, filter))) update.missed.push(missedKinds(`inputs.${layer}`, configPath(baseDir, resolve(file)), filter));
		}
		if (fromPreset && fresh.length) {
			update.kept.push(both(`inputs.${layer} 由预设给出，没有加入新文件`, `inputs.${layer} comes from the preset; no file was added`));
			continue;
		}
		for (const file of fresh) {
			const value = { file: configPath(baseDir, resolve(file)), ...(where?.[file] ? { where: where[file] } : {}) };
			config.inputs ??= {};
			(config.inputs[layer] ??= []).push(value);
			update.added.push({ path: `inputs.${layer}`, value });
		}
		for (const { target, expression } of fields) {
			const own = mapping(merged, layer, target);
			if (own) {
				update.kept.push(both(`${own}.${target} 已有映射，保持不变`, `${own}.${target} is already mapped; left as it is`));
				continue;
			}
			config.layers ??= {};
			config.layers[layer] ??= {};
			(config.layers[layer].fields ??= {})[target] = expression;
			update.added.push({ path: `layers.${layer}.fields.${target}`, value: expression });
		}
	}
	addRouting(update, raw, merged, baseDir, suggestions, resolveInput, routing);
	return update;
}

/** The `routing` section: outdoor paths, points, and `{}` for indoor lines alone. Only what `build` can use. */
function addRouting(
	update: ConfigUpdate,
	raw: Record<string, any>,
	merged: Partial<BuilderConfig>,
	baseDir: string,
	suggestions: LayerSuggestion[],
	resolveInput: (file: string) => string,
	routing: RoutingSuggestion[]
): void {
	const { config } = update;
	const has = (layer: LayerName) => Boolean(merged.inputs?.[layer]?.length || config.inputs?.[layer]?.length);
	const lines = has('routes') || has('differentLevel');
	const newLines = suggestions.some(({ layer }) => layer === 'routes' || layer === 'differentLevel');
	const section = () => (config.routing ??= {});

	const current = merged.routing?.outdoor;
	let outdoor = Boolean(current && current.source !== 'none');
	let outdoorFile = current && current.source !== 'none' ? resolveInput(current.file) : null;
	for (const { role, source, file, where } of routing) {
		if (role !== 'outdoor') continue;
		const path = configPath(baseDir, resolve(file));
		if (outdoorFile === resolve(file) && where && whereMisses(current && 'where' in current ? current.where : undefined, where)) {
			update.missed.push(missedKinds('routing.outdoor', path, where));
		} else if (outdoorFile === resolve(file)) {
			update.kept.push(both('routing.outdoor 已经是这个文件，保持不变', 'routing.outdoor already is this file; left as it is'));
		} else if (current || outdoorFile) {
			update.kept.push(both(`routing.outdoor 只能有一个来源，已经设置，没有加入 ${path}`, `routing.outdoor takes one source and is already set; ${path} was not added`));
		} else if (!lines && !has('buildings') && !merged.routing?.sources?.footprints) {
			update.kept.push(both(`${path}：规划室外路线还需要建筑轮廓，没有写入；加入建筑后再运行一次`, `${path}: outdoor routes also need building outlines, so it was not added; run this again once there are buildings`));
		} else {
			const value = { source, file: path, ...(where ? { where } : {}) };
			section().outdoor = value;
			update.added.push({ path: 'routing.outdoor', value });
			outdoor = true;
			outdoorFile = resolve(file);
		}
	}

	for (const { role, file, where, fields, objectId, open } of routing) {
		if (role === 'outdoor') continue;
		const path = configPath(baseDir, resolve(file));
		const at = `routing.sources.${role}`;
		const present = merged.routing?.sources?.[role];
		const same = present?.inputs?.filter((input) => resolveInput(input.file) === resolve(file)) ?? [];
		if (where && same.length && same.every((input) => whereMisses(input.where, where))) {
			update.missed.push(missedKinds(at, path, where));
			continue;
		}
		if (same.length) {
			update.kept.push(both(`${at} 已有 ${path}，保持不变`, `${at} already has ${path}; left as it is`));
			continue;
		}
		if (config.routing?.sources?.[role] || present) {
			update.kept.push(both(`${at} 已经设置，没有加入 ${path}`, `${at} is already set; ${path} was not added`));
			continue;
		}
		if (!lines && (role !== 'entrances' || !outdoor)) {
			update.kept.push(
				role === 'entrances'
					? both(`${path}：入口要有室外道路或室内通道线才用得上，没有写入`, `${path}: entrances are of use only with outdoor paths or indoor lines, so it was not added`)
					: both(`${path}：电梯和楼梯要有室内通道线才用得上，没有写入`, `${path}: elevators and stairs are of use only with indoor lines, so it was not added`)
			);
			continue;
		}
		if (open.length) {
			const targets = open.map((o) => o.target).join(', ');
			update.kept.push(both(`${path}：没有找到 ${targets}，没有写入；请手工写进 ${at}`, `${path}: no field for ${targets}, so it was not added; add it to ${at} by hand`));
			continue;
		}
		const value = {
			inputs: [{ file: path, ...(where ? { where } : {}) }],
			...(fields.length ? { fields: Object.fromEntries(fields.map((f) => [f.target, f.expression])) } : {}),
			...(objectId ? { objectId } : {})
		};
		(section().sources ??= {})[role] = value;
		update.added.push({ path: at, value });
	}

	if (newLines && !merged.routing && !config.routing) {
		config.routing = {};
		update.added.push({ path: 'routing', value: {} });
	}
}

function mapping(config: Partial<BuilderConfig>, layer: LayerName, target: string): string | null {
	if (config.layers?.[layer]?.fields && target in config.layers[layer].fields!) return `layers.${layer}.fields`;
	return config.fields && target in config.fields ? 'fields' : null;
}

/** JSON text in the style of the original file: its indentation, line ends and final newline. */
export function formatLike(original: string, value: unknown): string {
	const indent = /^([ \t]+)"/m.exec(original)?.[1] ?? '  ';
	const text = `${JSON.stringify(value, null, indent)}\n`;
	return original.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
}
