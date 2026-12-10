// Phase 0: the library installed from its Release can be used from Node.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import {
	DATA_FORMAT_VERSION,
	convertRouteDataFiles,
	networkNameOf,
	parseRouteData,
	validateRouteData
} from 'umn-campus-map/routing/core';
import { SCHEMA_NAMES, createSchemaValidators } from '../src/validate/schemas.ts';

describe('umn-campus-map from the Release', () => {
	it('is version 0.15.1 and reads data format 2.0.0', async () => {
		const pkg = JSON.parse(await readFile(new URL('../node_modules/umn-campus-map/package.json', import.meta.url), 'utf8'));
		assert.equal(pkg.version, '0.15.1');
		assert.equal(DATA_FORMAT_VERSION, '2.0.0');
		for (const fn of [convertRouteDataFiles, networkNameOf, parseRouteData, validateRouteData]) {
			assert.equal(typeof fn, 'function');
		}
	});

	it('ships twelve schemas that compile in strict mode, with 2.x ids', async () => {
		const { ids, validator } = await createSchemaValidators();
		assert.equal(SCHEMA_NAMES.length, 12);
		for (const name of SCHEMA_NAMES) {
			assert.match(ids[name], /\/schemas\/2\//, `${name}: ${ids[name]}`);
		}
		const lines = validator('display-lines');
		const feature = (properties: object) => ({
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					geometry: { type: 'LineString', coordinates: [[115.0, -31.0], [115.001, -31.001]] },
					properties
				}
			]
		});
		assert.equal(lines(feature({ buildingId: 'A', floor: '1', featureId: 1 })), true);
		assert.equal(lines(feature({ buildingId: 'A', floor: '1' })), false, 'featureId is required on lines');
	});
});
