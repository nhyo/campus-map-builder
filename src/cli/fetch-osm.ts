import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { loadConfig } from '../config/load.ts';
import type { Bounds } from '../config/types.ts';
import { OVERPASS_ENDPOINT, bboxOf, overpassQuery, snapshotFromOverpass } from '../routing/osm.ts';
import { BUILD_INFO_FILE, type BuildInfo } from './build.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

/**
 * Downloads the walking network and building entrances for a box from the Overpass API
 * and writes an OSM snapshot (use it with routing.outdoor = { source: "osm-snapshot" }).
 * Box: --bounds, else the config's bounds, else the last build's data box.
 */
export async function runFetchOsm(options: CommonOptions, extra: { bounds?: string; out?: string; endpoint?: string }): Promise<number> {
	const L = options.lang;
	let bounds: Bounds | null = null;
	let baseDir = process.cwd();
	if (extra.bounds) {
		const parts = extra.bounds.split(',').map((v) => Number(v.trim()));
		if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) throw new UsageError('--bounds needs south,west,north,east');
		const [south, west, north, east] = parts as [number, number, number, number];
		bounds = { south, west, north, east };
	}
	if (existsSync(options.config)) {
		const loaded = await loadConfig(options.config, { vars: options.vars });
		baseDir = loaded.baseDir;
		if (!bounds && typeof loaded.config.bounds === 'object') bounds = loaded.config.bounds;
		const infoPath = join(loaded.outputDir, BUILD_INFO_FILE);
		if (!bounds && existsSync(infoPath)) {
			const info = JSON.parse(await readFile(infoPath, 'utf8')) as BuildInfo;
			bounds = info.bounds;
		}
	}
	if (!bounds) throw new UsageError(t(L, '没有范围：用 --bounds 南,西,北,东 指定，或先运行 build。', 'No box: pass --bounds south,west,north,east, or run build first.'));
	const area = (bounds.north - bounds.south) * (bounds.east - bounds.west);
	if (area > 0.25) throw new UsageError(t(L, '范围太大（超过 0.25 平方度），请缩小到校园附近。', 'The box is too large (over 0.25 square degrees); keep it near the campus.'));

	const endpoint = extra.endpoint ?? OVERPASS_ENDPOINT;
	const out = resolve(baseDir, extra.out ?? join('osm', 'ways.json'));
	const bbox = bboxOf(bounds);
	print(t(L, `正在从 ${endpoint} 下载 ${bbox.join(', ')} 范围内的道路和入口……`, `Downloading ways and entrances in ${bbox.join(', ')} from ${endpoint}…`));
	const response = await fetch(endpoint, {
		method: 'POST',
		headers: { 'User-Agent': 'campus-map-builder' },
		body: new URLSearchParams({ data: overpassQuery(bbox) })
	});
	if (!response.ok) {
		process.stderr.write(t(L, `Overpass 返回 HTTP ${response.status}，请稍后重试。\n`, `Overpass answered HTTP ${response.status}; try again later.\n`));
		return EXIT.dataErrors;
	}
	const snapshot = snapshotFromOverpass((await response.json()) as Parameters<typeof snapshotFromOverpass>[0], bbox, endpoint, new Date().toISOString());
	await mkdir(dirname(out), { recursive: true });
	await writeFile(out, `${JSON.stringify(snapshot)}\n`);
	print(
		t(
			L,
			`已写入 ${relative(process.cwd(), out)}：${snapshot.ways.length} 条道路，${Object.keys(snapshot.nodes).length} 个节点，${snapshot.entrances.length} 个入口（数据 © OpenStreetMap 贡献者，ODbL）。`,
			`Wrote ${relative(process.cwd(), out)}: ${snapshot.ways.length} ways, ${Object.keys(snapshot.nodes).length} nodes, ${snapshot.entrances.length} entrances (data © OpenStreetMap contributors, ODbL).`
		)
	);
	print(t(L, `在配置里使用：routing.outdoor = { "source": "osm-snapshot", "file": "${relative(baseDir, out).replaceAll('\\', '/')}" }`, `Use it in the config: routing.outdoor = { "source": "osm-snapshot", "file": "${relative(baseDir, out).replaceAll('\\', '/')}" }`));
	return EXIT.ok;
}
