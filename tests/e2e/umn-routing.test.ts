// UMN routing data, built with the umn preset from the official snapshots and compared
// record by record with the routing data bundled in the installed umn-campus-map, then
// routes planned on both (DESIGN.md §9 decision 2, stage B4).
//
// Offline: umn-campus-map's data/sources (UMN_CAMPUS_MAP_REPO). Its building layer was
// fetched without BLDG_TYPE (the library reads building types from its building-info
// table instead), so the test adds each building's type to a temporary copy of that
// layer from umn-campus-map/building-info, the library's published table.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { buildingInfo } from 'umn-campus-map/building-info';
import { compareRoutes, compareRouting, graphOf, readRoutingFiles, sampleRouteCases, type RouteCase, type RouteComparison, type RoutingComparison } from '../../src/compare/compare.ts';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import { writeDisplayData } from '../../src/display/write.ts';
import { clearIndexCache } from '../../src/fetch/source-index.ts';
import { BoundsBuilder, expandBounds } from '../../src/geo/basic.ts';
import { buildRoutingData, writeRoutingData } from '../../src/routing/build.ts';
import { validateDataset } from '../../src/validate/dataset.ts';

const repo = process.env.UMN_CAMPUS_MAP_REPO;
const sources = repo ? join(repo, 'data', 'sources') : '';
const skip = !repo
	? 'UMN_CAMPUS_MAP_REPO is not set (path of the umn-campus-map repository)'
	: !existsSync(join(sources, 'arcgis', 'GW_ROUTE.geojson')) || !existsSync(join(sources, 'osm', 'ways.json'))
		? `no ArcGIS / OSM snapshots under ${sources}`
		: false;

const libDir = dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/routing/manifest.json')));
const ROUTES = JSON.parse(readFileSync(new URL('./umn-routes.json', import.meta.url), 'utf8')) as RouteCase[];

describe('UMN routing data from the official snapshots', { skip }, () => {
	let dir: string;
	let comparison: RoutingComparison;
	let routes: RouteComparison[];
	let check: Awaited<ReturnType<typeof validateDataset>>;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-routing-'));
		// Building layer with BLDG_TYPE, next to a copy of the index (for provenance).
		const footprints = join(dir, 'arcgis');
		await mkdir(footprints);
		const layer = JSON.parse(readFileSync(join(sources, 'arcgis', 'EGISADMIN_BUILDING_POLYGON_HOSTED.geojson'), 'utf8'));
		const types = new Map(buildingInfo.map((b) => [b.id, b.buildingType]));
		for (const f of layer.features) if (types.get(f.properties.SITE_BUILDING)) f.properties.BLDG_TYPE = types.get(f.properties.SITE_BUILDING);
		await writeFile(join(footprints, 'EGISADMIN_BUILDING_POLYGON_HOSTED.geojson'), JSON.stringify(layer));
		await copyFile(join(sources, 'arcgis', 'index.json'), join(footprints, 'index.json'));
		clearIndexCache();

		const footprintInput = { file: join(footprints, 'EGISADMIN_BUILDING_POLYGON_HOSTED.geojson'), layer: 'EGISADMIN_BUILDING_POLYGON_HOSTED', sourceName: 'UMN ArcGIS EGISADMIN_BUILDING_POLYGON_HOSTED' };
		const loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: sources }, routing: { sources: { footprints: { inputs: [footprintInput] } } } }, dir);
		const display = await buildDisplayData(loaded);
		const result = await buildRoutingData(loaded, display);
		await writeDisplayData(join(dir, 'display'), display.collections);
		await writeRoutingData(join(dir, 'routing'), result.files);
		const [ours, lib] = [readRoutingFiles(join(dir, 'routing')), readRoutingFiles(libDir)];
		comparison = compareRouting(ours, lib);
		const [ga, gb] = [graphOf(ours), graphOf(lib)];
		routes = await compareRoutes(ga, gb, [...ROUTES, ...sampleRouteCases(ga, gb, 50, 1)]);
		const box = new BoundsBuilder();
		for (const b of [display.dataBounds, result.extent]) if (b) (box.add([b.west, b.south]), box.add([b.east, b.north]));
		check = await validateDataset({ displayDir: join(dir, 'display'), routingDir: join(dir, 'routing') }, { bounds: expandBounds(box.toBounds()!, 300) });
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('passes every schema and validateRouteData, with the same warning as the library data', () => {
		assert.equal(check.routing.checked, true);
		assert.deepEqual(check.issues.items.filter((i) => i.severity === 'error'), []);
		assert.deepEqual(check.issues.items.map((i) => `${i.code}:${i.params?.check}:${i.params?.count}`), ['route-validation:needs-manual-review:8']);
	});

	it('has the same counts by type and mode as the library data', () => {
		assert.deepEqual(comparison.counts.filter((c) => c.a !== c.b), []);
	});

	it('has every record of every file equal to the library data (generation times aside)', () => {
		for (const file of comparison.files) {
			assert.deepEqual({ file: file.file, changed: file.changed, onlyA: file.onlyA, onlyB: file.onlyB, fields: file.fields }, { file: file.file, changed: 0, onlyA: [], onlyB: [], fields: [] });
		}
	});

	it('differs in the manifest only in snapshotCheck.bundledSnapshot (where the display files live)', () => {
		assert.deepEqual(comparison.manifest.map((d) => d.field), ['snapshotCheck']);
		const ours = JSON.parse(readFileSync(join(dir, 'routing', 'manifest.json'), 'utf8')).snapshotCheck;
		assert.equal(ours.matchesOfficial, true);
		assert.deepEqual(ours.differences, []);
	});

	it('plans the fixed routes and 50 random building pairs exactly like the library data', () => {
		assert.equal(routes.length, ROUTES.length + 50);
		assert.deepEqual(routes.filter((r) => !r.same).map((r) => `${r.case.name}: ${r.differences.join(', ')}`), []);
		const byName = new Map(routes.map((r) => [r.case.name, r.a]));
		assert.equal(byName.get('Keller Hall 04 → 02')!.strategy, 'gopher-way-only');
		assert.deepEqual(byName.get('Coffey Hall (St. Paul) → Keller Hall, default')!.why, ['full-fallback-not-allowed']);
		assert.equal(byName.get('Coffey Hall (St. Paul) → Keller Hall, full outdoor allowed')!.strategy, 'full-external-fallback');
		assert.ok(routes.every((r) => r.a.valid), 'every route passes validatePlannedRoute');
	});
});
