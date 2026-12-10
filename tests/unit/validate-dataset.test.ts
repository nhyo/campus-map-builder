// The validator on the data set bundled with the installed umn-campus-map release:
// display and routing files, schemas and validateRouteData.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { TWIN_CITIES_BOUNDS } from 'umn-campus-map/routing/core';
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
