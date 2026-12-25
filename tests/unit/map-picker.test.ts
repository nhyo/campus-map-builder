// Which building a click on the map means.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { buildingsAt } from '../../templates/site/src/lib/map-picker.js';

const ring = (x0: number, y0: number, size: number) => [[x0, y0], [x0 + size, y0], [x0 + size, y0 + size], [x0, y0 + size], [x0, y0]];
const feature = (buildingId: string, geometry: object) => ({ type: 'Feature', properties: { buildingId }, geometry });
const data = {
	type: 'FeatureCollection',
	features: [
		feature('big', { type: 'Polygon', coordinates: [ring(0, 0, 10), ring(4, 4, 2)] }),
		feature('small', { type: 'MultiPolygon', coordinates: [[ring(1, 1, 2)], [ring(20, 20, 2)]] }),
		feature('small', { type: 'Polygon', coordinates: [ring(1, 1, 2)] }),
		{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring(0, 0, 10)] } }
	]
};

it('finds the building under a point, smallest first, each once', () => {
	assert.deepEqual(buildingsAt(data, { lng: 8, lat: 8 }), ['big']);
	assert.deepEqual(buildingsAt(data, { lng: 2, lat: 2 }), ['small', 'big']);
	assert.deepEqual(buildingsAt(data, { lng: 21, lat: 21 }), ['small']);
});

it('counts a courtyard as its building, and nothing outside or without data', () => {
	assert.deepEqual(buildingsAt(data, { lng: 5, lat: 5 }), ['big']);
	assert.deepEqual(buildingsAt(data, { lng: 15, lat: 5 }), []);
	assert.deepEqual(buildingsAt(null, { lng: 5, lat: 5 }), []);
});

it('replaces route.js with a stub that has the same functions', () => {
	const names = (text: string) => [...text.matchAll(/^export async function (\w+)/gm)].map((m) => m[1]).sort();
	const template = readFileSync(new URL('../../templates/site/src/lib/route.js', import.meta.url), 'utf8');
	const generator = readFileSync(new URL('../../src/site/generate.ts', import.meta.url), 'utf8');
	const stub = generator.slice(generator.indexOf('const ROUTE_STUB'), generator.indexOf('/** Data files of umn-campus-map'));
	assert.deepEqual(names(stub), names(template));
});
