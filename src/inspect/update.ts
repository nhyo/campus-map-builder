// Adds inspected files and suggested mappings to a config. Only fills gaps: an input or
// mapping that the config (or its preset) already has is never changed.

import { isAbsolute, relative, resolve } from 'node:path';
import type { BuilderConfig, InputSpec, LayerName } from '../config/types.ts';
import { both, type Bilingual } from '../text.ts';
import type { LayerSuggestion } from './suggest.ts';

export interface ConfigUpdate {
	config: Record<string, any>;
	added: { path: string; value: unknown }[];
	kept: Bilingual[];
}

/** Path as written in the config: relative to its folder, with forward slashes. */
export function configPath(baseDir: string, file: string): string {
	return (relative(baseDir, file) || file).replaceAll('\\', '/');
}

/**
 * `raw` is the config file as written; `merged` the same with its preset underneath and
 * `resolveInput` turns a `file` value into an absolute path.
 */
export function planUpdate(
	raw: Record<string, any>,
	merged: Partial<BuilderConfig>,
	baseDir: string,
	suggestions: LayerSuggestion[],
	resolveInput: (file: string) => string = (file) => (isAbsolute(file) ? resolve(file) : resolve(baseDir, file))
): ConfigUpdate {
	const config = structuredClone(raw);
	const update: ConfigUpdate = { config, added: [], kept: [] };
	for (const { layer, files, fields } of suggestions) {
		const present = (merged.inputs?.[layer] ?? []) as InputSpec[];
		const fromPreset = present.length > 0 && !raw.inputs?.[layer];
		const known = new Set(present.map((input) => resolveInput(input.file)));
		const fresh = files.filter((file) => !known.has(resolve(file)));
		if (fromPreset && fresh.length) {
			update.kept.push(both(`inputs.${layer} 由预设给出，没有加入新文件`, `inputs.${layer} comes from the preset; no file was added`));
			continue;
		}
		for (const file of fresh) {
			const value = { file: configPath(baseDir, resolve(file)) };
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
	return update;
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
