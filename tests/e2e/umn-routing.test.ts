// UMN routing data, built with the umn preset from the ArcGIS snapshots and the OSM
// snapshot, against the routing data bundled with the installed umn-campus-map release
// (DESIGN.md §9, decision 2). Needs UMN_CAMPUS_MAP_REPO; skipped otherwise.
//
// The buildings / hallways display layers are not needed here: the routing data is
// built from the network lines (routes, different-level) and the routing sources.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { buildRouteGraph, parseRouteData, planHybridRoute, validatePlannedRoute, type RouteGraph } from 'umn-campus-map/routing/core';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import { BoundsBuilder, expandBounds } from '../../src/geo/basic.ts';
import { buildRoutingData, writeRoutingData, type RoutingBuildResult } from '../../src/routing/build.ts';
import { validateDataset } from '../../src/validate/dataset.ts';
import { writeDisplayData } from '../../src/display/write.ts';

const repo = process.env.UMN_CAMPUS_MAP_REPO;
const arcgis = repo ? join(repo, 'data', 'sources', 'arcgis') : '';
const skip = !repo
	? 'UMN_CAMPUS_MAP_REPO is not set (path of the umn-campus-map repository)'
	: !existsSync(join(arcgis, 'GW_ROUTE.geojson')) || !existsSync(join(repo, 'data', 'sources', 'osm', 'ways.json'))
		? `no ArcGIS / OSM snapshots under ${repo}/data/sources`
		: false;

const libDir = dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/routing/manifest.json')));
const readDir = (dir: string) => {
	const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
	const raw: Record<string, unknown> = { manifest };
	for (const [key, name] of Object.entries(manifest.files as Record<string, string>)) raw[key] = JSON.parse(readFileSync(join(dir, name), 'utf8'));
	return raw as Record<string, any>;
};
const graphOf = (raw: Record<string, unknown>): RouteGraph => buildRouteGraph(parseRouteData(raw as never));
const within5 = (ours: number, lib: number) => Math.abs(ours - lib) <= Math.max(1, lib * 0.05);

describe('UMN routing data', { skip }, () => {
	let dir: string;
	let result: RoutingBuildResult;
	let ours: Record<string, any>;
	let lib: Record<string, any>;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-routing-'));
		const loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: join(repo!, 'data', 'sources') } }, dir);
		const display = await buildDisplayData(loaded);
		result = await buildRoutingData(loaded, display);
		await writeDisplayData(join(dir, 'display'), display.collections);
		await writeRoutingData(join(dir, 'routing'), result.files);
		ours = readDir(join(dir, 'routing'));
		lib = readDir(libDir);
		// The data set's own bounds: display and routing data, plus the usual margin.
		const box = new BoundsBuilder();
		for (const b of [display.dataBounds, result.extent]) if (b) (box.add([b.west, b.south]), box.add([b.east, b.north]));
		const bounds = expandBounds(box.toBounds()!, 300);
		const check = await validateDataset({ displayDir: join(dir, 'display'), routingDir: join(dir, 'routing') }, { bounds });
		(result as unknown as { check: typeof check }).check = check;
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('passes every schema and validateRouteData (own bounds, own segment ids)', () => {
		const { check } = result as unknown as { check: Awaited<ReturnType<typeof validateDataset>> };
		assert.equal(check.routing.checked, true);
		assert.deepEqual(check.issues.items.filter((i) => i.severity === 'error'), []);
		assert.deepEqual(result.issues.items.filter((i) => i.severity === 'error'), []);
	});

	it('has the same segments as the library data', () => {
		const ids = (list: { segmentId: string }[]) => list.map((s) => s.segmentId).sort();
		assert.deepEqual(ids(ours.segmentAttributes), ids(lib.segmentAttributes));
	});

	it('has the same building ids in buildings.json', () => {
		const ids = (list: { id: string }[]) => list.map((b) => b.id).sort();
		assert.deepEqual(ids(ours.buildings), ids(lib.buildings));
	});

	it('has node counts by type and edge counts by mode within ±5 % of the library data', () => {
		for (const key of ['nodesByType', 'edgesByMode'] as const) {
			const a = ours.manifest.counts[key] as Record<string, number>;
			const b = lib.manifest.counts[key] as Record<string, number>;
			assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), key);
			for (const type of Object.keys(b)) assert.ok(within5(a[type]!, b[type]!), `${key}.${type}: ${a[type]} vs ${b[type]}`);
		}
	});

	it('writes the same projectRules as the library data, word for word', () => {
		assert.deepEqual(ours.manifest.projectRules, lib.manifest.projectRules);
	});

	it('plans Keller Hall (01-165) floor 04 → 02 like the library data', async () => {
		const request = { origin: { buildingId: '01-165', floor: '04' }, destination: { buildingId: '01-165', floor: '02' } };
		const [a, b] = [graphOf(ours), graphOf(lib)];
		const route = await planHybridRoute({ graph: a, ...request });
		const reference = await planHybridRoute({ graph: b, ...request });
		assert.equal(route.status, 'success');
		assert.equal(validatePlannedRoute(a, route).ok, true);
		assert.equal(route.routeStrategy, reference.routeStrategy);
		assert.ok(within5(route.distanceMeters, reference.distanceMeters), `${route.distanceMeters} vs ${reference.distanceMeters}`);
		assert.deepEqual(route.legs.map((l) => l.mode), reference.legs.map((l) => l.mode));
	});

	it('plans 02-322 → 01-165 like the library data, and only as a full outdoor route', async () => {
		const request = { origin: { buildingId: '02-322' }, destination: { buildingId: '01-165' } };
		const [a, b] = [graphOf(ours), graphOf(lib)];
		// Why full-external-fallback: 02-322 is on the St. Paul campus, ~5 km from Keller
		// Hall; no network or short outdoor connector joins them, so the planner refuses
		// unless a full outdoor route is allowed.
		const strict = await planHybridRoute({ graph: a, ...request });
		assert.equal(strict.status, 'no-route');
		assert.ok(strict.reasons?.some((r) => r.includes('allowFullExternalFallback')), JSON.stringify(strict.reasons));
		const route = await planHybridRoute({ graph: a, ...request, allowFullExternalFallback: true });
		const reference = await planHybridRoute({ graph: b, ...request, allowFullExternalFallback: true });
		assert.equal(route.status, 'success');
		assert.equal(route.routeStrategy, 'full-external-fallback');
		assert.equal(reference.routeStrategy, 'full-external-fallback');
		assert.equal(validatePlannedRoute(a, route).ok, true);
		assert.ok(within5(route.distanceMeters, reference.distanceMeters), `${route.distanceMeters} vs ${reference.distanceMeters}`);
	});
});
