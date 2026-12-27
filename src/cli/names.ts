import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { deepMerge, loadConfigStructure, readPreset } from '../config/load.ts';
import { formatLike, configPath } from '../inspect/update.ts';
import { JsonFileError, readFailure, readJsonFile } from '../json-file.ts';
import { completeNames, type NameRow, type NamedFeature } from '../names/classify.ts';
import { compareLists, locateList, readNameLists, type ListComparison, type NameList } from '../names/lists.ts';
import { connectNames } from '../names/config.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

/** Buildings from this size on are worth looking up one by one. */
const LARGE_M2 = 500;

async function features(file: string): Promise<{ list: NamedFeature[]; date: string }> {
	try {
		const data = (await readJsonFile(file)) as { type?: string; features?: NamedFeature[]; source?: { osmBase?: string; retrievedAt?: string } };
		if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('not a GeoJSON FeatureCollection');
		// The day of the snapshot, for the OpenStreetMap entries in the sources of a name.
		const day = data.source?.retrievedAt ?? data.source?.osmBase ?? (await stat(file)).mtime.toISOString();
		return { list: data.features, date: String(day).slice(0, 10) };
	} catch (error) {
		const reason = readFailure(error);
		throw new UsageError(both(`${file}：${reason['zh-CN']}`, `${file}: ${reason.en}`));
	}
}

/**
 * Sorts out OpenStreetMap buildings without a name. `--write` saves the name table and the
 * list still to be confirmed, and connects the table to the config.
 */
export async function runNames(options: CommonOptions, extra: { write: boolean }): Promise<number> {
	const L = options.lang;
	const { config, baseDir } = await loadConfigStructure(options.config, { vars: options.vars });
	const files = (config.inputs?.buildings ?? []).map((input) => input.file);
	if (!files.length) throw new UsageError(both('配置里还没有 inputs.buildings，先运行 inspect <文件> --write', 'The config has no inputs.buildings yet; run inspect <file> --write first'));
	const snapshots = await Promise.all(files.map(features));
	const buildings = snapshots.flatMap(({ list }) => list);
	const date = snapshots.map((s) => s.date).sort()[0]!;
	if (!buildings.length || buildings.some((f) => !f.properties?.osmId)) {
		throw new UsageError(both('names 只处理 OpenStreetMap 建筑（每个要素都有 osmId，由 fetch 生成）', 'names works on OpenStreetMap buildings only (an osmId on every feature, as fetch writes them)'));
	}
	const sources = join(baseDir, 'sources');
	const wanted = config.fetch?.overpass?.places;
	const placesFile = resolve(sources, (typeof wanted === 'object' ? wanted.path : undefined) ?? join('osm', 'places.geojson'));
	let places: NamedFeature[] | null = null;
	try {
		await readFile(placesFile);
		places = (await features(placesFile)).list;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}

	const table = join(sources, 'names.json');
	const todo = join(sources, 'names-pending.json');
	let previous: NameRow[] = [];
	try {
		const data = await readJsonFile(table);
		if (!Array.isArray(data) || data.some((row) => typeof row?.osmId !== 'string')) throw new Error('expected a list of rows with osmId');
		previous = data as NameRow[];
	} catch (error) {
		if (!(error instanceof JsonFileError && error.kind === 'missing')) {
			const reason = readFailure(error);
			throw new UsageError(both(`${table}：${reason['zh-CN']}`, `${table}: ${reason.en}`));
		}
	}

	const listsFile = join(sources, 'name-lists.json');
	const check = join(sources, 'names-check.json');
	const lists: NameList[] = [];
	try {
		for (const [i, spec] of readNameLists(await readJsonFile(listsFile)).entries()) {
			if (spec.names) lists.push({ url: spec.url, date: spec.date, names: spec.names });
			else {
				const { list } = await features(resolve(sources, spec.file!));
				try {
					lists.push(locateList(spec, list, buildings));
				} catch (error) {
					throw new Error(`entry ${i + 1}: ${(error as Error).message}`);
				}
			}
		}
	} catch (error) {
		if (error instanceof UsageError) throw error;
		if (!(error instanceof JsonFileError && error.kind === 'missing')) {
			const reason = readFailure(error);
			throw new UsageError(both(`${listsFile}：${reason['zh-CN']}`, `${listsFile}: ${reason.en}`));
		}
	}

	const result = completeNames(buildings, places ?? [], previous, L, date);
	const compared: ListComparison | null = lists.length ? compareLists(lists, result.named, (places ?? []).map((p) => String(p.properties?.name ?? '')), buildings, result.pending.map((row) => row.osmId)) : null;
	const unchecked = result.named.filter((b) => !b.proven).length;
	const { counts, pending } = result;
	const warnings = [...result.warnings];
	if (!places) {
		warnings.unshift(
			both(
				'没有 osm/places.geojson，认不出园区和机构：在 fetch.overpass 里加 "places": true，再运行 fetch --only osm-places',
				'No osm/places.geojson, so areas and offices are not recognised: add "places": true to fetch.overpass and run fetch --only osm-places'
			)
		);
	}
	let changed: string[] = [];
	if (extra.write) {
		const path = resolve(options.config);
		const original = await readFile(path, 'utf8');
		const raw = (await readJsonFile(path)) as Record<string, any>;
		const merged = typeof raw.preset === 'string' ? (deepMerge(await readPreset(raw.preset), raw) as Record<string, any>) : raw;
		await mkdir(sources, { recursive: true });
		await writeFile(table, `${JSON.stringify(result.rows, null, 2)}\n`);
		await writeFile(todo, `${JSON.stringify(pending, null, 2)}\n`);
		await writeFile(check, `${JSON.stringify({ unproven: result.unproven, lists: compared }, null, 2)}\n`);
		const update = connectNames(raw, merged, configPath(baseDir, table));
		changed = update.changed;
		warnings.push(...update.notes);
		if (changed.length) await writeFile(path, formatLike(original, update.config));
	}

	const large = pending.filter((row) => row.m2 >= LARGE_M2);
	if (options.json) {
		const portable = (p: string) => relative(baseDir, p).replaceAll('\\', '/');
		print(JSON.stringify({ command: 'names', ok: true, counts, pending: pending.length, pendingLarge: large.length, sameName: result.sameName, unproven: result.unproven, lists: compared, warnings: warnings.map((w) => w[L]), written: extra.write ? { names: portable(table), pending: portable(todo), check: portable(check), config: changed } : null }, null, 2));
		return EXIT.ok;
	}
	const line = (zh: string, en: string, n: number) => print(`  ${String(n).padStart(5)}  ${t(L, zh, en)}`);
	print(t(L, `${counts.buildings} 个建筑轮廓，${counts.unnamed} 个没有名称：`, `${counts.buildings} building outlines, ${counts.unnamed} without a name:`));
	line('已确认，有两个以上独立来源', 'confirmed by two or more independent sources', counts.confirmed);
	if (counts.unproven) line('填了名称但依据不足，不进地图', 'name entered without enough support, not on the map', counts.unproven);
	if (counts.checked) line('查过，没有找到名称', 'looked up, no name found', counts.checked);
	if (counts.alias) line('用 OSM 里其他语言的名称或别名', 'named by another name tag in OpenStreetMap', counts.alias);
	line('是另一栋楼的一部分，归并过去', 'part of a named building, merged into it', counts.part);
	line('标用途，例如自行车棚', 'labelled by use, for example bicycle parking', counts.function);
	line('用 OSM 地址里的园区和楼栋号', 'named by the block number of its address', counts.address);
	line('用楼内唯一机构的名称', 'named after the only office inside', counts.occupant);
	line('只知道在哪个园区（名称待补）', 'only the surrounding area is known', counts.area);
	line('没有线索，名称留空', 'no clue, left without a name', counts.open);
	if (counts.qualified) print(t(L, `另有 ${counts.qualified} 栋重名的建筑加上了所在园区。`, `${counts.qualified} buildings that share a name got the name of their area.`));
	if (result.sameName.length) print(t(L, `仍然重名：${result.sameName.map((s) => `${s.name}×${s.count}`).join('、')}`, `Still sharing a name: ${result.sameName.map((s) => `${s.name} ×${s.count}`).join(', ')}`));
	for (const warning of warnings) print(`! ${warning[L]}`);
	if (result.unproven.length) {
		print(t(L, `\n${result.unproven.length} 个楼名依据不足，不进地图：`, `\n${result.unproven.length} names lack support and stay out of the map:`));
		for (const row of result.unproven.slice(0, 10)) print(`  ${row.osmId}  ${row.name}  ${row.problems.join(t(L, '；', '; '))}`);
		if (result.unproven.length > 10) print(t(L, `  ……另有 ${result.unproven.length - 10} 个`, `  … and ${result.unproven.length - 10} more`));
	}
	if (compared) {
		const big = compared.unlisted.filter((row) => row.m2 >= LARGE_M2);
		print(t(L, `\n与 ${lists.length} 份名单比对：名单上 ${compared.listed} 个名称，地图上找到 ${compared.found} 个，缺 ${compared.missing.length} 个。`, `\nCompared with ${lists.length} list(s): ${compared.listed} names, ${compared.found} found on the map, ${compared.missing.length} missing.`));
		if (compared.missing.length) print(`  ${compared.missing.slice(0, 10).map((m) => m.name).join(t(L, '、', ', '))}${compared.missing.length > 10 ? ' …' : ''}`);
		print(t(L, `有名称的建筑：${compared.agreed} 栋与名单一致；${compared.unlisted.length} 栋只有 OSM 的名称，名单上没有、有重名或位置不符（${LARGE_M2} 平方米以上 ${big.length} 栋）。`, `Buildings with a name: ${compared.agreed} agree with a list; ${compared.unlisted.length} have only the OpenStreetMap name, which is on no list, shared, or elsewhere (${big.length} of ${LARGE_M2} m² or larger).`));
		for (const at of compared.positions) {
			const { shift } = at;
			print(t(L, `按位置比对 ${at.url}`, `By position, ${at.url}`));
			if (shift.pairs < 3) print(t(L, '  同名建筑不足 3 栋，没有校正整体偏移', '  Fewer than 3 buildings with the same name, so no shift was corrected'));
			else print(t(L, `  名单整体偏东 ${shift.east} 米、偏北 ${shift.north} 米（按 ${shift.pairs} 栋同名建筑），已校正`, `  The list is ${shift.east} m east and ${shift.north} m north (from ${shift.pairs} buildings with the same name); corrected`));
			if (Math.hypot(shift.east, shift.north) > 200) print(t(L, '  ! 偏移太大，检查这份名单的 crs', '  ! That is a lot: check the crs of this list'));
			print(t(L, `  名称和位置都一致 ${at.agreed} 栋，名称不同 ${at.differs.length} 栋，无名建筑的候选 ${at.suggested.length} 栋，同名但位置不符 ${at.moved.length} 栋，地图上可能漏画 ${at.notDrawn.length} 处`, `  ${at.agreed} agree in name and position, ${at.differs.length} have another name, ${at.suggested.length} candidates for unnamed buildings, ${at.moved.length} with the same name elsewhere, ${at.notDrawn.length} perhaps not drawn`));
			for (const row of at.differs.filter((d) => !d.proven).slice(0, 10)) print(`    ≠ ${row.osmId}  ${row.name} → ${row.source.name}`);
			for (const row of at.suggested.slice(0, 10)) print(`    ? ${row.osmId}  ${row.m2} m² → ${row.source.name}`);
			for (const row of at.moved.slice(0, 5)) print(`    ↔ ${row.osmId}  ${row.name}  ${row.meters} m`);
			if (at.notDrawn.length) print(`    + ${at.notDrawn.slice(0, 10).map((n) => n.name).join(t(L, '、', ', '))}`);
		}
		if (compared.positions.length) print(t(L, `完整结果见 names-check.json（要加 --write）。位置比对只是线索，名称仍要按来源规则确认。`, `All of it is in names-check.json (with --write). Positions are clues only: a name still needs its sources.`));
	} else if (unchecked) print(t(L, `\n${unchecked} 栋的名称只来自 OSM，没有核对。把学校的楼名单写进 ${relative(process.cwd(), listsFile) || listsFile}，再运行一次就能比对。`, `\n${unchecked} buildings have their name from OpenStreetMap only, unchecked. Put the school's list of buildings in ${relative(process.cwd(), listsFile) || listsFile} and run this again to compare.`));
	const rel = (p: string) => relative(process.cwd(), p) || p;
	if (pending.length) {
		print(t(L, `\n待核对 ${pending.length} 栋，其中 ${LARGE_M2} 平方米以上 ${large.length} 栋：`, `\n${pending.length} to confirm, ${large.length} of them ${LARGE_M2} m² or larger:`));
		for (const row of large.slice(0, 10)) print(`  ${row.osmId}  ${row.m2} m²  ${row.center[1]}, ${row.center[0]}  ${[row.area, ...row.contains, ...row.places].filter(Boolean).join(' · ')}`);
		if (large.length > 10) print(t(L, `  ……另有 ${large.length - 10} 栋`, `  … and ${large.length - 10} more`));
	}
	if (extra.write) {
		print(t(L, `\n已写入 ${rel(table)}、${rel(todo)} 和 ${rel(check)}`, `\nWrote ${rel(table)}, ${rel(todo)} and ${rel(check)}`));
		if (changed.length) print(t(L, `已接进 ${options.config}：${changed.join('、')}`, `Connected in ${options.config}: ${changed.join(', ')}`));
		print(t(L, '查实的名称写进 names.json，status 用 confirmed，写明 evidence，并在 sources 里列出至少两个独立来源（url、name、date）；查过但没有名称的用 checked。重新运行时都会保留。', 'Add names you have confirmed to names.json with status "confirmed", evidence and at least two independent "sources" (url, name, date), and "checked" rows for buildings without a findable name; later runs keep both.'));
	} else print(t(L, '\n加 --write 写出对照表并接进配置。', '\nAdd --write to save the table and connect it to the config.'));
	return EXIT.ok;
}
