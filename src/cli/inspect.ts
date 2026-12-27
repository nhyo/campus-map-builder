import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { ConfigError, deepMerge, readPreset, resolveConfig } from '../config/load.ts';
import { LAYERS, type BuilderConfig, type LayerName } from '../config/types.ts';
import { profileFile, type FileProfile } from '../inspect/profile.ts';
import { CAMPUS_OUTLINE, campusOutlines, checkSharedIds, guessLayer, suggestFields, type LayerGuess, type LayerSuggestion } from '../inspect/suggest.ts';
import { ROUTING_ROLES, guessRole, suggestRouting, type RoleGuess, type RoutingRole, type RoutingSuggestion } from '../inspect/routing.ts';
import { mixedHint, splitKinds, type Split, type Where } from '../inspect/split.ts';
import { configPath, formatLike, planUpdate, type ConfigUpdate } from '../inspect/update.ts';
import { readFailure, readJsonFile } from '../json-file.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

const cut = (value: unknown, max = 40): string => {
	const text = JSON.stringify(value) ?? '';
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Shows what map files contain and drafts their mapping; `--write` adds it to the config. */
export async function runInspect(options: CommonOptions, files: string[], extra: { layer?: string; write: boolean }): Promise<number> {
	const L = options.lang;
	if (!files.length) throw new UsageError(both('inspect 需要至少一个地图文件：inspect <文件...>', 'inspect needs at least one map file: inspect <file...>'));
	const choices: string[] = [...LAYERS, ...ROUTING_ROLES];
	if (extra.layer && !choices.includes(extra.layer)) {
		throw new UsageError(both(`--layer 只能是 ${choices.join('、')}`, `--layer must be one of ${choices.join(', ')}`));
	}
	const given = both('由 --layer 指定', 'given with --layer');
	const inspected: { profile: FileProfile; guess: LayerGuess; role: RoleGuess | null; split: Split | null }[] = [];
	for (const file of new Set(files.map((f) => resolve(f)))) {
		let profile: FileProfile;
		try {
			profile = await profileFile(file);
		} catch (error) {
			const reason = readFailure(error);
			throw new UsageError(both(`${file}：${reason['zh-CN']}`, `${file}: ${reason.en}`));
		}
		if (extra.layer && profile.snapshot && extra.layer !== 'outdoor') throw new UsageError(both(`${file} 是 OSM 道路快照，只能用作 outdoor`, `${file} is an OSM snapshot of paths; it can only be outdoor`));
		const asRole = ROUTING_ROLES.includes(extra.layer as RoutingRole);
		const role: RoleGuess | null = !extra.layer ? guessRole(profile) : asRole ? { role: extra.layer as RoutingRole, reason: given } : null;
		const guess: LayerGuess = role ? { layer: null, reason: role.reason } : extra.layer ? { layer: extra.layer as LayerName, reason: given } : guessLayer(profile);
		// --layer takes the file as a whole.
		const split = extra.layer || profile.problems.length ? null : splitKinds(profile);
		const mixed = split || extra.layer ? null : mixedHint(profile);
		if (mixed) profile.hints.push(mixed);
		if (split) profile.hints.push(...split.left);
		inspected.push({ profile, guess, role, split });
	}
	if (!extra.layer) {
		const outlines = campusOutlines(inspected.filter(({ profile, guess, split }) => guess.layer === 'buildings' && !split && !profile.problems.length).map(({ profile }) => profile));
		for (const item of inspected) if (outlines.includes(item.profile)) item.guess = { layer: null, reason: CAMPUS_OUTLINE };
	}
	const usable = inspected.filter(({ profile }) => !profile.problems.length);
	// From here on a part of a mixed file counts like a file.
	interface Piece {
		profile: FileProfile;
		layer: LayerName | null;
		role: RoutingRole | null;
		where?: Where;
	}
	const pieces = usable.flatMap(({ profile, guess, role, split }): Piece[] =>
		split
			? split.parts.map((part) => ({ profile: part.profile, layer: 'layer' in part.use ? part.use.layer : null, role: 'role' in part.use ? part.use.role : null, where: part.where }))
			: [{ profile, layer: guess.layer, role: role?.role ?? null }]
	);
	const suggestions = LAYERS.flatMap((layer) => {
		const own = pieces.filter((piece) => piece.layer === layer);
		if (!own.length) return [];
		const filtered = own.flatMap(({ profile, where }) => (where ? [[profile.file, where] as const] : []));
		return [{ ...suggestFields(layer, own.map(({ profile }) => profile)), ...(filtered.length ? { where: Object.fromEntries(filtered) } : {}) }];
	});

	const routed = pieces.flatMap(({ profile, role, where }) => (role ? [{ profile, suggestion: { ...suggestRouting(role, profile), ...(where ? { where } : {}) } }] : []));
	const routing: RoutingSuggestion[] = routed.map(({ suggestion }) => suggestion);

	const warnings = checkSharedIds([
		...suggestions.map((suggestion) => ({
			suggestion,
			features: pieces.filter(({ layer }) => layer === suggestion.layer).flatMap(({ profile }) => profile.features)
		})),
		...routed.map(({ profile, suggestion }) => ({
			suggestion: { layer: suggestion.role, fields: suggestion.fields },
			features: profile.features
		}))
	]);

	let update: ConfigUpdate | null = null;
	let remaining: string[] = [];
	if (extra.write) {
		const written = await writeUpdate(options, suggestions, routing, inspected.filter(({ guess }) => guess.reason === CAMPUS_OUTLINE).map(({ profile }) => profile.file));
		update = written.update;
		remaining = written.remaining;
		warnings.push(...update.missed);
	}
	const ok = usable.length === inspected.length;
	if (options.json) {
		print(
			JSON.stringify(
				{
					command: 'inspect',
					ok,
					files: inspected.map(({ profile, guess, role, split }) => ({
						file: profile.file,
						features: profile.snapshot?.ways ?? profile.features.length,
						geometryTypes: profile.geometryTypes,
						bounds: profile.bounds,
						crs: profile.crs,
						convertedFrom: profile.convertedFrom ?? null,
						layer: split ? null : guess.layer,
						routing: split ? null : (role?.role ?? null),
						/** Set for a file that holds several kinds. */
						parts: split?.parts.map(({ use, where, profile: part }) => ({ use: 'layer' in use ? use.layer : use.role, where, features: part.features.length })) ?? null,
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
					routing: routing.map((s) => ({
						...s,
						fields: s.fields.map((f) => ({ ...f, reason: f.reason[L] })),
						open: s.open.map((o) => ({ ...o, reason: o.reason[L] })),
						hints: s.hints.map((h) => h[L])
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

	for (const { profile, guess, role, split } of inspected) printFile(profile, guess, role, split, L);
	for (const suggestion of suggestions) printSuggestion(suggestion, `layers.${suggestion.layer}.fields`, L);
	for (const suggestion of routing) {
		if (suggestion.role !== 'outdoor') printSuggestion(suggestion, `routing.sources.${suggestion.role}.fields`, L);
		for (const hint of suggestion.hints) print(`! ${relative(process.cwd(), suggestion.file) || suggestion.file}: ${hint[L]}\n`);
	}
	for (const warning of warnings) print(`! ${warning[L]}\n`);
	if (!update) {
		if (suggestions.length || routing.length) print(t(L, '核对后加 --write 写进配置（只补空缺，不改已有的映射）。', 'Check the draft, then add --write to put it in the config (it only fills gaps).'));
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

async function writeUpdate(options: CommonOptions, suggestions: LayerSuggestion[], routing: RoutingSuggestion[], outlines: string[]): Promise<{ update: ConfigUpdate; remaining: string[] }> {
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
	const update = planUpdate(raw, merged, baseDir, suggestions, resolveInput, routing);
	// Written by an earlier version, or by hand.
	const buildings = new Set((merged.inputs?.buildings ?? []).map((input) => resolveInput(input.file)));
	for (const file of outlines.filter((f) => buildings.has(resolve(f)))) {
		const at = configPath(baseDir, resolve(file));
		update.missed.push(
			both(
				`inputs.buildings 里的 ${at} 像是校园边界，会被当成一栋建筑，影响导航；不是建筑就从配置里删掉这一项`,
				`${at} in inputs.buildings looks like the campus boundary; it counts as a building and disturbs navigation. Unless it is a building, remove it from the config`
			)
		);
	}
	if (update.added.length) await writeFile(path, formatLike(await readFile(path, 'utf8'), update.config));
	try {
		await resolveConfig(update.config, baseDir, { vars: options.vars });
		return { update, remaining: [] };
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		return { update, remaining: error.localized.map((p) => p[options.lang]) };
	}
}

function printFile(profile: FileProfile, guess: LayerGuess, role: RoleGuess | null, split: Split | null, L: CommonOptions['lang']): void {
	const total = profile.features.length;
	print(relative(process.cwd(), profile.file) || profile.file);
	const types = Object.entries(profile.geometryTypes).map(([type, n]) => `${type} ${n}`).join(', ');
	if (profile.snapshot) print(`  ${t(L, `${profile.snapshot.ways} 条道路，${profile.snapshot.entrances} 个入口`, `${profile.snapshot.ways} ways, ${profile.snapshot.entrances} entrances`)}`);
	else print(`  ${t(L, `${total} 个要素`, `${total} features`)}${types ? `: ${types}` : ''}`);
	const b = profile.bounds;
	if (b) print(`  ${t(L, '范围', 'Extent')}: ${b.south}, ${b.west} – ${b.north}, ${b.east}`);
	if (profile.convertedFrom) print(`  ${t(L, `坐标系 ${profile.convertedFrom}，已换算成 WGS 84`, `Coordinate system ${profile.convertedFrom}, converted to WGS 84`)}`);
	for (const problem of profile.problems) print(`  ✗ ${problem[L]}`);
	for (const hint of profile.hints) print(`  ! ${hint[L]}`);
	if (split) {
		print(`  ${t(L, '一个文件里有几种数据，分别处理', 'Several kinds in one file, handled separately')}:`);
		for (const { use, profile: part, reason } of split.parts) print(`    ${reason[L]} → ${'layer' in use ? use.layer : use.role} (${t(L, `${part.features.length} 个要素`, `${part.features.length} features`)})`);
	} else if (role && !profile.problems.length) print(`  ${t(L, '路线数据', 'Routing data')}: ${role.role} (${role.reason[L]})`);
	else if (!profile.problems.length) print(`  ${t(L, '图层', 'Layer')}: ${guess.layer ?? t(L, '不加入显示图层', 'not a display layer')} (${guess.reason[L]})`);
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

function printSuggestion(suggestion: Pick<RoutingSuggestion, 'open' | 'fields'>, path: string, L: CommonOptions['lang']): void {
	if (!suggestion.fields.length && !suggestion.open.length) return;
	print(t(L, `映射草稿 ${path}：`, `Draft mapping, ${path}:`));
	for (const { target, expression, reason, uncovered } of suggestion.fields) {
		print(`  ${target.padEnd(13)} ${JSON.stringify(expression)}`);
		const gap = uncovered ? t(L, `；${uncovered} 个要素没有值`, `; ${uncovered} features have no value`) : '';
		print(`  ${''.padEnd(13)} ${t(L, '依据', 'based on')}: ${reason[L]}${gap}`);
	}
	for (const { target, reason } of suggestion.open) print(`  ${target.padEnd(13)} ? ${reason[L]}`);
	print('');
}
