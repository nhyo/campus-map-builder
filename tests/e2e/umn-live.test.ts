// UMN from the live services: fetch every source of the umn preset (official ArcGIS
// layers, the closure sketches, OpenStreetMap) into a temporary folder, build, and
// compare with the data bundled in the installed umn-campus-map.
//
// Runs only with CMB_LIVE_FETCH=1 (network, a few minutes; Overpass may be busy). The
// fetched data is never kept: it has its own terms of use. Set CMB_LIVE_REPORT=<dir> to
// keep the comparison report.
//
// Live data changes, so only what should not change is asserted: the display layers
// equal the bundled ones, the routing data passes validation with the same counts of
// indoor records, and the fixed indoor routes plan the same. The full comparison goes
// to the report (docs/*/umn-diff.md explains the differences of the last run).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { compareDisplay, compareRoutes, compareRouting, graphOf, readRoutingFiles, type DisplayLayerComparison, type RouteCase, type RouteComparison, type RoutingComparison } from '../../src/compare/compare.ts';
import { renderComparison } from '../../src/compare/report.ts';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import { writeDisplayData } from '../../src/display/write.ts';
import { runFetch } from '../../src/fetch/run.ts';
import { buildRoutingData, writeRoutingData } from '../../src/routing/build.ts';

const skip = process.env.CMB_LIVE_FETCH === '1' ? false : 'set CMB_LIVE_FETCH=1 to fetch the UMN sources from the live services';
const libData = dirname(dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/routing/manifest.json'))));
const ROUTES = JSON.parse(readFileSync(new URL('./umn-routes.json', import.meta.url), 'utf8')) as RouteCase[];
const INDOOR = new Set(['Keller Hall 04 → 02', 'Keller Hall 04 → Walter Library, step-free', 'Keller Hall 04 → Walter Library, step-free, known accessible only']);

describe('UMN from the live services', { skip, timeout: 20 * 60_000 }, () => {
	let dir: string;
	let failed: { name: string; error: string }[];
	let display: DisplayLayerComparison[];
	let routing: RoutingComparison;
	let routes: RouteComparison[];

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-live-'));
		const sources = join(dir, 'sources');
		const preset = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: sources } }, dir);
		failed = (await runFetch(preset.config.fetch!, sources)).failed;
		if (failed.length) return;
		const loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: sources } }, dir);
		const built = await buildDisplayData(loaded);
		const result = await buildRoutingData(loaded, built);
		await writeDisplayData(join(dir, 'out', 'data', 'display'), built.collections);
		await writeRoutingData(join(dir, 'out', 'data', 'routing'), result.files);
		display = compareDisplay({ displayDir: join(dir, 'out', 'data', 'display'), routingDir: null }, { displayDir: join(libData, 'gopher-way'), routingDir: null });
		const [ours, lib] = [readRoutingFiles(join(dir, 'out', 'data', 'routing')), readRoutingFiles(join(libData, 'routing'))];
		routing = compareRouting(ours, lib);
		routes = await compareRoutes(graphOf(ours), graphOf(lib), ROUTES);
		if (process.env.CMB_LIVE_REPORT) {
			await mkdir(process.env.CMB_LIVE_REPORT, { recursive: true });
			const report = { a: 'live fetch', b: libData, generatedAt: new Date().toISOString(), display, routing, validation: null, routes };
			await writeFile(join(process.env.CMB_LIVE_REPORT, 'comparison.md'), renderComparison(report, 'zh-CN'));
		}
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('fetches every source', () => {
		assert.deepEqual(failed, []);
	});

	it('builds display layers equal to the bundled ones, feature by feature', () => {
		for (const layer of display) assert.deepEqual([layer.layer, layer.changed, layer.onlyA, layer.onlyB], [layer.layer, 0, [], []]);
	});

	it('builds the same indoor records (nodes, segments, connectors) as the bundled data', () => {
		for (const name of ['segmentAttributes', 'verticalConnectors', 'accessPoints']) {
			const file = routing.files.find((f) => f.file === name)!;
			assert.deepEqual([name, file.onlyA, file.onlyB], [name, [], []]);
		}
		const counts = routing.counts.filter((c) => c.group === 'nodesByType' && c.kind !== 'entrance');
		assert.deepEqual(counts.filter((c) => c.a !== c.b), []);
	});

	it('plans the indoor routes like the bundled data', () => {
		const indoor = routes.filter((r) => INDOOR.has(r.case.name));
		assert.equal(indoor.length, INDOOR.size);
		assert.deepEqual(indoor.filter((r) => !r.same).map((r) => r.case.name), []);
	});
});
