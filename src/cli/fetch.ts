import { relative, resolve } from 'node:path';
import { loadConfigStructure } from '../config/load.ts';
import { buildingsQuery } from '../fetch/osm-buildings.ts';
import { placesQuery } from '../fetch/osm-places.ts';
import { areaFilters, outlineQuery, overpassQuery } from '../fetch/overpass.ts';
import { osmNames, runFetch, sourceNames } from '../fetch/run.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

/**
 * Downloads the sources of the config's `fetch` section into one folder (raw snapshots
 * and index.json). Network access happens only here, never in `build`.
 */
export async function runFetchCommand(options: CommonOptions, extra: { out?: string; only?: string; dryRun?: boolean }): Promise<number> {
	const L = options.lang;
	const loaded = await loadConfigStructure(options.config, { vars: options.vars });
	const config = loaded.config.fetch;
	if (!config) throw new UsageError(both('配置里没有 fetch 一节（要抓取的数据源）。', 'The config has no fetch section (sources to download).'));
	const outDir = resolve(loaded.baseDir, extra.out ?? 'sources');
	const only = extra.only?.split(',').map((s) => s.trim()).filter(Boolean);
	const names = sourceNames(config);
	const rel = (p: string) => relative(process.cwd(), p) || '.';
	const portable = (p: string) => relative(loaded.baseDir, p).replaceAll('\\', '/') || '.';

	const unknown = (only ?? []).filter((name) => !names.includes(name));
	if (unknown.length) {
		throw new UsageError(both(`--only：没有数据源 ${unknown.join('、')}；配置里有 ${names.join('、')}`, `--only: unknown source(s) ${unknown.join(', ')}; the config lists ${names.join(', ')}`));
	}

	if (extra.dryRun) {
		if (options.json) {
			print(JSON.stringify({ command: 'fetch', ok: true, dryRun: true, preset: loaded.config.preset ?? null, outputDirectory: portable(outDir), sources: names }, null, 2));
			return EXIT.ok;
		}
		print(t(L, `将抓取到 ${rel(outDir)}：`, `Would download into ${rel(outDir)}:`));
		for (const layer of config.arcgis?.layers ?? []) {
			if (only?.length && !only.includes(layer.name)) continue;
			print(`  ${layer.name}  ${config.arcgis!.baseUrl}/${layer.service}/FeatureServer/${layer.layer}  where ${layer.where ?? '1=1'}  fields ${layer.outFields ?? '*'}`);
		}
		for (const sketch of config.webMapSketches ?? []) {
			if (only?.length && !only.includes(sketch.name)) continue;
			print(`  ${sketch.name}  web map ${sketch.item}  /${sketch.titleMatches}/i`);
		}
		if (config.overpass) {
			const { area, endpoint } = config.overpass;
			const { ways, buildings, places } = osmNames(config.overpass);
			// The outline of an OSM area is not known yet: show the query that gets it and a stand-in.
			const filters = 'osm' in area ? [`(poly:"<${area.osm}>")`] : areaFilters(area);
			const show = (name: string, query: string) => {
				if (only?.length && !only.includes(name)) return;
				print(`  ${name}  ${endpoint ?? 'overpass-api.de'}`);
				if ('osm' in area) print(outlineQuery(area.osm).replace(/^/gm, '    '));
				print(query.replace(/^/gm, '    '));
			};
			show(ways, overpassQuery(config.overpass, filters));
			if (buildings) show(buildings, buildingsQuery(filters));
			if (places) show(places, placesQuery(filters));
		}
		return EXIT.ok;
	}

	if (!options.json) print(t(L, `抓取 ${only?.length ? only.join(', ') : `全部 ${names.length} 个数据源`} → ${rel(outDir)}`, `Fetching ${only?.length ? only.join(', ') : `all ${names.length} sources`} → ${rel(outDir)}`));
	const result = await runFetch(config, outDir, {
		only,
		progress: options.json ? undefined : {
			start: (name) => process.stdout.write(`  ${name} … `),
			done: (_name, count) => print(t(L, `${count} 个要素`, `${count} features`)),
			retry: (name, info) => print(t(L, `\n    ${name}：${info.reason}；${info.waitMs / 1000} 秒后第 ${info.attempt} 次重试`, `\n    ${name}: ${info.reason}; retry ${info.attempt} in ${info.waitMs / 1000} s`))
		}
	});
	if (options.json) {
		print(JSON.stringify({
			command: 'fetch',
			ok: result.failed.length === 0,
			preset: loaded.config.preset ?? null,
			outputDirectory: portable(outDir),
			index: result.indexPath ? portable(result.indexPath) : null,
			fetched: result.fetched.map((item) => ({ ...item, file: portable(item.file) })),
			failed: result.failed
		}, null, 2));
		return result.failed.length ? EXIT.dataErrors : EXIT.ok;
	}
	for (const failure of result.failed) print(t(L, `失败\n    ${failure.error}`, `failed\n    ${failure.error}`));
	if (result.indexPath) print(t(L, `索引：${rel(result.indexPath)}`, `Index: ${rel(result.indexPath)}`));
	if (config.overpass) print(t(L, 'OpenStreetMap 数据 © OpenStreetMap 贡献者，ODbL。', 'OpenStreetMap data © OpenStreetMap contributors, ODbL.'));
	print(
		t(
			L,
			`完成：${result.fetched.length} 个成功，${result.failed.length} 个失败。抓下来的数据有各自的使用条款，不要提交进代码仓库。`,
			`Done: ${result.fetched.length} fetched, ${result.failed.length} failed. The data has its own terms of use; do not commit it to a code repository.`
		)
	);
	return result.failed.length ? EXIT.dataErrors : EXIT.ok;
}
