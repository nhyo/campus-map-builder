// The validator on the data set bundled with the installed umn-campus-map release:
// display and routing files, schemas and validateRouteData.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { TWIN_CITIES_BOUNDS } from 'umn-campus-map/routing/core';
import { SAMPLE_ROUTES } from '../../src/validate/navigability.ts';
import { locateDataset, validateDataset } from '../../src/validate/dataset.ts';

const displayDir = dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/gopher-way/routes.geojson')));
const routingDir = dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/routing/manifest.json')));

describe('validateDataset on the library data', () => {
	it('passes the schemas and validateRouteData', async () => {
		const result = await validateDataset({ displayDir, routingDir }, { bounds: TWIN_CITIES_BOUNDS });
		const errors = result.issues.items.filter((i) => i.severity === 'error');
		assert.deepEqual(errors, []);
		assert.equal(result.routing.checked, true);
		assert.equal(result.routing.networkName, 'Gopher Way');
		assert.equal(result.segmentIds.length, 121 + 27);
		assert.equal(result.routing.navigability, undefined);
	});
	it('works out the bounds itself, paths beyond the buildings included', async () => {
		const { issues, bounds } = await validateDataset({ displayDir, routingDir });
		assert.deepEqual(issues.items.filter((i) => i.severity === 'error'), []);
		assert.ok(bounds!.west < -93.2508 && bounds!.west > -93.4, JSON.stringify(bounds));
	});
	it('still finds coordinates far from the buildings', async () => {
		const copy = await mkdtemp(join(tmpdir(), 'cmb-far-'));
		try {
			await cp(routingDir, copy, { recursive: true });
			const path = join(copy, 'nodes.geojson');
			const nodes = JSON.parse(await readFile(path, 'utf8'));
			const [swapped, zero] = nodes.features;
			swapped.geometry.coordinates.reverse();
			zero.geometry.coordinates = [0, 0];
			await writeFile(path, JSON.stringify(nodes));
			const { issues } = await validateDataset({ displayDir, routingDir: copy });
			const found = issues.items.find((i) => i.params?.check === 'coordinates');
			assert.deepEqual([found?.severity, found?.params?.ids], ['error', [swapped.properties.id, zero.properties.id]]);
		} finally {
			await rm(copy, { recursive: true, force: true });
		}
	});
	it('plans routes between the buildings when asked', async () => {
		const { routing, issues } = await validateDataset({ displayDir, routingDir }, { bounds: TWIN_CITIES_BOUNDS, navigability: true });
		const nav = routing.navigability!;
		const lost = nav.limited.length + nav.cutOff.length + nav.noPath.length;
		assert.ok(nav.buildings > 250);
		assert.equal(nav.connected + lost + nav.noEntrance.length, nav.buildings);
		// Its own exits lead to a short path: near buildings only, though the graph as a whole connects.
		assert.ok(nav.limited.some(({ id }) => id === '02-371'), JSON.stringify(nav.limited));
		assert.ok(lost < 15, `${lost} cut off`);
		assert.deepEqual([nav.sampled, nav.failed], [SAMPLE_ROUTES, []]);
		assert.equal(issues.items.some((i) => i.code === 'building-cut-off'), lost > 0);
	});
});

describe('validateDataset finds broken data', () => {
	let dir: string;
	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-validate-'));
		await cp(displayDir, join(dir, 'data', 'display'), { recursive: true });
		await cp(routingDir, join(dir, 'data', 'routing'), { recursive: true });
		// Break one line's id and remove a file.
		const routesPath = join(dir, 'data', 'display', 'routes.geojson');
		const routes = JSON.parse(await readFile(routesPath, 'utf8'));
		delete routes.features[0].properties.featureId;
		await writeFile(routesPath, JSON.stringify(routes));
		await rm(join(dir, 'data', 'display', 'hallways.geojson'));
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('reports the schema error, the missing file and the segment mismatch', async () => {
		const location = locateDataset(dir);
		assert.equal(location.displayDir, join(dir, 'data', 'display'));
		assert.equal(location.routingDir, join(dir, 'data', 'routing'));
		const { issues } = await validateDataset(location, { bounds: TWIN_CITIES_BOUNDS });
		const codes = issues.items.filter((i) => i.severity === 'error').map((i) => `${i.code}${i.params?.check ? `:${i.params.check}` : ''}`);
		assert.ok(codes.includes('missing-file'), codes.join(', '));
		assert.ok(codes.includes('schema'), codes.join(', '));
		assert.ok(codes.some((c) => c.startsWith('route-validation:')), codes.join(', '));
	});
});
