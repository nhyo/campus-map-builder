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
	it('is version 0.15.3 and reads data format 2.0.0', async () => {
		const pkg = JSON.parse(await readFile(new URL('../node_modules/umn-campus-map/package.json', import.meta.url), 'utf8'));
		assert.equal(pkg.version, '0.15.3');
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

describe('install commands', () => {
	it('name the current version, in the guides and in the prompt', async () => {
		const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
		const { version } = JSON.parse(await read('package.json'));
		for (const file of ['README.md', 'README.en.md', 'docs/en-US/quick-start.md', 'docs/zh-CN/quick-start.md', 'FIND_MAP_DATA_PROMPT.md']) {
			const found = [...(await read(file)).matchAll(/campus-map-builder\/releases\/download\/v([\d.]+)\/campus-map-builder-([\d.]+)\.tgz/g)];
			assert.ok(found.length, file);
			for (const [, tag, name] of found) assert.deepEqual([tag, name], [version, version], file);
		}
	});
	it('the prompt links only to its own sections and to full addresses', async () => {
		const prompt = await readFile(new URL('../FIND_MAP_DATA_PROMPT.md', import.meta.url), 'utf8');
		const headings = new Set([...prompt.matchAll(/^#+ (.+)$/gm)].map(([, title]) => `#${title!.trim().toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').replaceAll(' ', '-')}`));
		for (const [, target] of prompt.matchAll(/\]\(([^)]+)\)/g)) assert.ok(/^https?:/.test(target!) || headings.has(target!), target);
	});
});
