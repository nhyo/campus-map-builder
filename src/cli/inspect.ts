import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { ConfigError, deepMerge, readPreset, resolveConfig } from '../config/load.ts';
import { LAYERS, type BuilderConfig, type LayerName } from '../config/types.ts';
import { profileFile, type FileProfile } from '../inspect/profile.ts';
import { checkSharedIds, guessLayer, suggestFields, type LayerGuess, type LayerSuggestion } from '../inspect/suggest.ts';
import { formatLike, planUpdate, type ConfigUpdate } from '../inspect/update.ts';
import { readFailure, readJsonFile } from '../json-file.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

const cut = (value: unknown, max = 40): string => {
	const text = JSON.stringify(value) ?? '';
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Shows what GeoJSON files contain and drafts their mapping; `--write` adds it to the config. */
export async function runInspect(options: CommonOptions, files: string[], extra: { layer?: string; write: boolean }): Promise<number> {
	const L = options.lang;
	if (!files.length) throw new UsageError(both('inspect 需要至少一个 GeoJSON 文件：inspect <文件...>', 'inspect needs at least one GeoJSON file: inspect <file...>'));
	if (extra.layer && !LAYERS.includes(extra.layer as LayerName)) {
		throw new UsageError(both(`--layer 只能是 ${LAYERS.join('、')}`, `--layer must be one of ${LAYERS.join(', ')}`));
	}
	const inspected: { profile: FileProfile; guess: LayerGuess }[] = [];
	for (const file of new Set(files.map((f) => resolve(f)))) {
		let profile: FileProfile;
		try {
			profile = await profileFile(file);
		} catch (error) {
			const reason = readFailure(error);
			throw new UsageError(both(`${file}：${reason['zh-CN']}`, `${file}: ${reason.en}`));
		}
		const guess: LayerGuess = extra.layer
			? { layer: extra.layer as LayerName, reason: both('由 --layer 指定', 'given with --layer') }
			: guessLayer(profile);
		inspected.push({ profile, guess });
	}
	const usable = inspected.filter(({ profile }) => !profile.problems.length);
	const suggestions = LAYERS.flatMap((layer) => {
		const profiles = usable.filter(({ guess }) => guess.layer === layer).map(({ profile }) => profile);
		return profiles.length ? [suggestFields(layer, profiles)] : [];
	});

	const warnings = checkSharedIds(
		suggestions.map((suggestion) => ({
			suggestion,
			features: usable.filter(({ guess }) => guess.layer === suggestion.layer).flatMap(({ profile }) => profile.features)
		}))
	);

	let update: ConfigUpdate | null = null;
	let remaining: string[] = [];
	if (extra.write) {
		const written = await writeUpdate(options, suggestions);
		update = written.update;
		remaining = written.remaining;
	}
	const ok = usable.length === inspected.length;
	if (options.json) {
		print(
			JSON.stringify(
				{
					command: 'inspect',
					ok,
					files: inspected.map(({ profile, guess }) => ({
						file: profile.file,
						features: profile.features.length,
						geometryTypes: profile.geometryTypes,
						bounds: profile.bounds,
						crs: profile.crs,
						layer: guess.layer,
						layerReason: guess.reason[L],
						problems: profile.problems.map((p) => p[L]),
						hints: profile.hints.map((h) => h[L]),
						fields: profile.fields
					})),
					suggestions: suggestions.map((s) => ({
						...s,
						fields: s.fields.map((f) => ({ ...f, reason: f.reason[L] })),
						open: s.open.map((o) => ({ ...o, reason: o.reason[L] }))
					})),
					warnings: warnings.map((w) => w[L]),
					written: update && { config: resolve(options.config), added: update.added, kept: update.kept.map((k) => k[L]), remaining }
				},
				null,
				2
			)
		);
		return ok ? EXIT.ok : EXIT.dataErrors;
	}

	for (const { profile, guess } of inspected) printFile(profile, guess, L);
	for (const suggestion of suggestions) printSuggestion(suggestion, L);
	for (const warning of warnings) print(`! ${warning[L]}\n`);
	if (!update) {
		if (suggestions.length) print(t(L, '核对后加 --write 写进配置（只补空缺，不改已有的映射）。', 'Check the draft, then add --write to put it in the config (it only fills gaps).'));
	} else {
		print('');
		for (const { path, value } of update.added) print(`  + ${path}: ${JSON.stringify(value)}`);
		for (const kept of update.kept) print(`  = ${kept[L]}`);
		print(
			update.added.length
				? t(L, `已写入 ${options.config}（${update.added.length} 处）`, `Updated ${options.config} (${update.added.length} additions)`)
				: t(L, `${options.config} 没有需要补的内容，未改动`, `Nothing to add; ${options.config} is unchanged`)
		);
		if (remaining.length) {
			print(t(L, '还要手工补上：', 'Still to be filled in by hand:'));
			for (const problem of remaining) print(`  - ${problem}`);
		}
	}
	return ok ? EXIT.ok : EXIT.dataErrors;
}

async function writeUpdate(options: CommonOptions, suggestions: LayerSuggestion[]): Promise<{ update: ConfigUpdate; remaining: string[] }> {
	const path = resolve(options.config);
	const baseDir = dirname(path);
	let raw: Record<string, any>;
	try {
		raw = (await readJsonFile(path)) as Record<string, any>;
	} catch (error) {
		const reason = readFailure(error);
		throw new UsageError(both(`${path}：${reason['zh-CN']}（--write 需要现成的配置，先运行 init）`, `${path}: ${reason.en} (--write needs a config; run init first)`));
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError([both('配置必须是一个 JSON 对象', 'the configuration must be a JSON object')]);
	const merged = (typeof raw.preset === 'string' ? deepMerge(await readPreset(raw.preset), raw) : raw) as Partial<BuilderConfig>;
	const vars: Record<string, string> = { ...merged.vars, ...options.vars };
	const resolveInput = (file: string) => {
		const text = file.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => vars[name] ?? whole);
		return isAbsolute(text) ? resolve(text) : resolve(baseDir, text);
	};
	const update = planUpdate(raw, merged, baseDir, suggestions, resolveInput);
	if (update.added.length) await writeFile(path, formatLike(await readFile(path, 'utf8'), update.config));
	try {
		await resolveConfig(update.config, baseDir, { vars: options.vars });
		return { update, remaining: [] };
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		return { update, remaining: error.localized.map((p) => p[options.lang]) };
	}
}

function printFile(profile: FileProfile, guess: LayerGuess, L: CommonOptions['lang']): void {
	const total = profile.features.length;
	print(relative(process.cwd(), profile.file) || profile.file);
	const types = Object.entries(profile.geometryTypes).map(([type, n]) => `${type} ${n}`).join(', ');
	print(`  ${t(L, `${total} 个要素`, `${total} features`)}${types ? `: ${types}` : ''}`);
	const b = profile.bounds;
	if (b) print(`  ${t(L, '范围', 'Extent')}: ${b.south}, ${b.west} – ${b.north}, ${b.east}`);
	for (const problem of profile.problems) print(`  ✗ ${problem[L]}`);
	for (const hint of profile.hints) print(`  ! ${hint[L]}`);
	if (!profile.problems.length) print(`  ${t(L, '图层', 'Layer')}: ${guess.layer ?? t(L, '不加入显示图层', 'not a display layer')} (${guess.reason[L]})`);
	if (profile.fields.length) {
		const width = Math.min(32, Math.max(...profile.fields.map((f) => f.name.length)));
		print(`  ${t(L, '字段（非空比例，不同值，类型，示例）', 'Fields (filled, distinct, type, examples)')}:`);
		// Rarely filled fields (OSM tags) come last.
		for (const f of [...profile.fields].sort((x, y) => y.filled - x.filled)) {
			const filled = f.filled === total ? '100%' : `${Math.min(99, Math.round((f.filled / total) * 100))}%`;
			print(`    ${f.name.padEnd(width)} ${filled.padStart(4)} ${String(f.distinct).padStart(6)}  ${(f.types.join('/') || '—').padEnd(8)} ${f.samples.map((s) => cut(s)).join(', ')}`);
		}
	}
	print('');
}

function printSuggestion(suggestion: LayerSuggestion, L: CommonOptions['lang']): void {
	print(t(L, `映射草稿 layers.${suggestion.layer}.fields：`, `Draft mapping, layers.${suggestion.layer}.fields:`));
	for (const { target, expression, reason, uncovered } of suggestion.fields) {
		print(`  ${target.padEnd(13)} ${JSON.stringify(expression)}`);
		const gap = uncovered ? t(L, `；${uncovered} 个要素没有值`, `; ${uncovered} features have no value`) : '';
		print(`  ${''.padEnd(13)} ${t(L, '依据', 'based on')}: ${reason[L]}${gap}`);
	}
	for (const { target, reason } of suggestion.open) print(`  ${target.padEnd(13)} ? ${reason[L]}`);
	print('');
}
