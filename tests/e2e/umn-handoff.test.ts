// Production handoff: build through the CLI, copy the generated directory, load the
// copied routing files through umn-campus-map/routing/core, and build the generated site.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { loadRouteGraph, planHybridRoute, validatePlannedRoute, type RouteDataSources } from 'umn-campus-map/routing/core';
import { libraryDataInSite } from '../../src/site/generate.ts';
import { runBuild, type BuildInfo } from '../../src/cli/build.ts';
import { runSite } from '../../src/cli/site.ts';
import { runValidate } from '../../src/cli/validate.ts';

interface RouteCase {
	name: string;
	origin: { buildingId: string; floor?: string };
	destination: { buildingId: string; floor?: string };
	preferences?: Record<string, unknown>;
	allowFullExternalFallback?: boolean;
}

const repo = process.env.UMN_CAMPUS_MAP_REPO;
const sources = repo ? join(repo, 'data', 'sources') : '';
const skip = !repo
	? 'UMN_CAMPUS_MAP_REPO is not set (path of the umn-campus-map repository)'
	: !existsSync(join(sources, 'arcgis', 'GW_ROUTE.geojson')) || !existsSync(join(sources, 'osm', 'ways.json'))
		? `no ArcGIS / OSM snapshots under ${sources}`
		: false;

const ROUTES = JSON.parse(await readFile(new URL('./umn-routes.json', import.meta.url), 'utf8')) as RouteCase[];

describe('UMN generated-directory handoff', { skip, timeout: 20 * 60_000 }, () => {
	let dir: string;
	let config: string;
	let output: string;
	let copied: string;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-handoff-'));
		config = join(dir, 'campus-map.config.json');
		await writeFile(
			config,
			JSON.stringify({ preset: 'umn', vars: { UMN_SOURCES: sources }, output: { dir: 'generated' } })
		);
		assert.equal(await runBuild({ config, vars: {}, lang: 'en', json: true }), 0);
		output = join(dir, 'generated');
		copied = join(dir, 'copied');
		await cp(output, copied, { recursive: true });
	});

	after(() => rm(dir, { recursive: true, force: true }));

	it('records portable metadata and validates a copied generated directory', async () => {
		const info = JSON.parse(await readFile(join(output, 'build.json'), 'utf8')) as BuildInfo;
		const metadata = JSON.stringify(info);
		assert.equal(metadata.includes(repo!), false);
		assert.equal(info.format, 'campus-map-builder/build@1');
		assert.equal(info.preset, 'umn');
		assert.ok(info.input.files.some((file) => file.endsWith('GW_ROUTE.geojson')));
		assert.ok(info.input.indexes.some((file) => file.endsWith('arcgis/index.json')));
		assert.ok(info.files.includes('data/display/buildings.geojson'));
		assert.ok(info.files.includes('data/routing/manifest.json'));
		assert.equal(info.validation.displayData, 'passed');
		assert.equal(info.validation.schema, 'passed');
		assert.equal(info.validation.routeData, 'passed');
		assert.equal(await runValidate({ config, vars: {}, lang: 'en', json: true }, { data: copied }), 0);
	});

	it('loads copied routing data through routing/core and plans representative routes', async () => {
		const routingDir = join(copied, 'data', 'routing');
		const manifest = JSON.parse(await readFile(join(routingDir, 'manifest.json'), 'utf8')) as { files: Record<string, string> };
		const sourcesByKey: Record<string, string> = { manifest: pathToFileURL(join(routingDir, 'manifest.json')).href };
		for (const [key, file] of Object.entries(manifest.files)) sourcesByKey[key] = pathToFileURL(join(routingDir, file)).href;
		const localFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			return new Response(await readFile(fileURLToPath(url)), { status: 200, headers: { 'content-type': 'application/json' } });
		};
		const graph = await loadRouteGraph({ sources: sourcesByKey as unknown as RouteDataSources, fetch: localFetch });
		const results = new Map<string, Awaited<ReturnType<typeof planHybridRoute>>>();
		for (const testCase of ROUTES) {
			const route = await planHybridRoute({
				graph,
				origin: testCase.origin,
				destination: testCase.destination,
				preferences: testCase.preferences as never,
				allowFullExternalFallback: testCase.allowFullExternalFallback
			});
			results.set(testCase.name, route);
			if (route.status === 'success') assert.equal(validatePlannedRoute(graph, route).ok, true, testCase.name);
		}
		assert.equal(results.get('Keller Hall 04 → 02')?.status, 'success');
		assert.equal(results.get('The Barn → Centennial Hall')?.status, 'success');
		assert.equal(results.get('Coffey Hall (St. Paul) → Keller Hall, default')?.status, 'no-route');
		assert.equal(results.get('Coffey Hall (St. Paul) → Keller Hall, full outdoor allowed')?.status, 'success');
		assert.equal(results.get('Keller Hall 04 → Walter Library, step-free')?.status, 'success');
	});

	it('builds a site that uses the generated data directory', async () => {
		assert.equal(await runSite({ config, vars: {}, lang: 'en', json: true }, { build: true }), 0);
		const built = join(output, 'site', 'build');
		assert.ok(existsSync(join(built, 'data', 'display', 'buildings.geojson')));
		assert.ok(existsSync(join(built, 'data', 'routing', 'manifest.json')));
		const page = await readFile(join(output, 'site', 'src', 'routes', '+page.svelte'), 'utf8');
		assert.match(page, /CampusMap/);
		assert.match(page, /gopherWaySources=\{sources\}/);
		const routeModule = await readFile(join(output, 'site', 'src', 'lib', 'route.js'), 'utf8');
		assert.match(routeModule, /data\/routing\/manifest\.json/);
		assert.match(routeModule, /loadRouteGraph/);
		assert.deepEqual(await libraryDataInSite(built), []);
	});
});
