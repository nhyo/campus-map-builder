// Display data rules, on a few hand-made features (south of the equator, east of
// Greenwich, so no hemisphere is assumed).
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import type { Issue } from '../../src/report/issues.ts';

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-display-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const X = 115.8;
const Y = -31.0;
const square = (dx = 0, dy = 0, s = 0.0005) => [
	[
		[X + dx, Y + dy],
		[X + dx + s, Y + dy],
		[X + dx + s, Y + dy + s],
		[X + dx, Y + dy + s],
		[X + dx, Y + dy]
	]
];
const feature = (geometry: object, properties: object) => ({ type: 'Feature', geometry, properties });
const line = (props: object, coords = [[X, Y], [X + 0.0003, Y + 0.0002]]) => feature({ type: 'LineString', coordinates: coords }, props);
const fc = (...features: object[]) => ({ type: 'FeatureCollection', features });

let fileCount = 0;
async function file(content: unknown): Promise<string> {
	const path = join(dir, `f${fileCount++}.geojson`);
	await writeFile(path, JSON.stringify(content));
	return path;
}

const fields = {
	buildingId: { field: 'LOC', transform: ['trim', 'upper'], match: '^([A-Z]+)/', value: '$1' },
	floor: { field: 'LOC', transform: ['trim', 'upper'], match: '/([0-9A-Z]+)$', value: '$1' },
	buildingName: { field: 'LOC', transform: ['trim', 'upper'], match: '^([A-Z]+)/', value: '$1', lookup: 'names' },
	featureId: 'uid'
};

async function build(inputs: Record<string, object[]>, extra: Record<string, unknown> = {}) {
	const loaded = await resolveConfig(
		{
			network: { name: 'Test Walk' },
			inputs,
			fields,
			lookups: { names: { values: { LIB: 'Library', SCI: 'Science' } } },
			...extra
		},
		dir
	);
	return buildDisplayData(loaded);
}
const codes = (issues: Issue[]) => issues.map((i) => i.code);
const find = (issues: Issue[], code: string) => issues.find((i) => i.code === code);

describe('mapping into data format 2.x', () => {
	it('fills buildingId, floor, buildingName and featureId, keeps the source fields, passes the schemas', async () => {
		const routes = await file(fc(line({ uid: 'c-1', LOC: ' sci/1 ', extra: 'kept' })));
		const buildings = await file(fc(feature({ type: 'Polygon', coordinates: square() }, { LOC: 'SCI/1', uid: 'b1' })));
		const result = await build({ routes: [{ file: routes }], buildings: [{ file: buildings }] });
		const props = result.collections.routes.features[0]!.properties!;
		assert.deepEqual(Object.keys(props).slice(0, 4), ['buildingId', 'floor', 'buildingName', 'featureId']);
		assert.equal(props.buildingId, 'SCI');
		assert.equal(props.floor, '1');
		assert.equal(props.buildingName, 'Science');
		assert.equal(props.featureId, 'c-1');
		assert.equal(props.extra, 'kept');
		const area = result.collections.buildings.features[0]!.properties!;
		assert.equal(area.featureId, undefined, 'featureId only on lines');
		assert.equal(result.issues.hasErrors, false, JSON.stringify(result.issues.items));
		assert.deepEqual(result.segmentIds, ['routes:c-1']);
		assert.deepEqual(result.collections.hallways, { type: 'FeatureCollection', features: [] });
	});

	it('drops the source fields when keepSourceProperties is false', async () => {
		const routes = await file(fc(line({ uid: 'c-1', LOC: 'SCI/1', extra: 1 })));
		const result = await build({ routes: [{ file: routes }] }, { keepSourceProperties: false });
		assert.deepEqual(Object.keys(result.collections.routes.features[0]!.properties!), ['buildingId', 'floor', 'buildingName', 'featureId']);
	});

	it('filters one file into two layers with where', async () => {
		const shared = await file(
			fc(
				feature({ type: 'Polygon', coordinates: square() }, { LOC: 'LIB/1', KIND: 'floor' }),
				feature({ type: 'Polygon', coordinates: square(0.0001, 0.0001, 0.0001) }, { LOC: 'LIB/1', KIND: 'hall' }),
				feature({ type: 'Polygon', coordinates: square(0.0002, 0.0002, 0.0001) }, { LOC: 'LIB/1', KIND: 'room' })
			)
		);
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' })));
		const result = await build({
			buildings: [{ file: shared, where: { KIND: 'floor' } }],
			hallways: [{ file: shared, where: { KIND: ['hall', 'corridor'] } }],
			routes: [{ file: routes }]
		});
		assert.equal(result.collections.buildings.features.length, 1);
		assert.equal(result.collections.hallways.features.length, 1);
		assert.equal(result.stats.buildings.input, 1);
	});

	it('applies the floor table: per building, per code, then the default name', async () => {
		const routes = await file(
			fc(line({ uid: 1, LOC: 'LIB/B1' }), line({ uid: 2, LOC: 'LIB/M' }), line({ uid: 3, LOC: 'SCI/2' }), line({ uid: 4, LOC: 'SCI/G' }))
		);
		const result = await build(
			{ routes: [{ file: routes }] },
			{
				floors: {
					default: { name: 'Floor {n}', numericOnly: true },
					codes: { B1: { name: 'Basement', order: -1 } },
					byBuilding: { LIB: { M: { name: 'Mezzanine', order: 1.5 } } }
				}
			}
		);
		const byId = new Map(result.collections.routes.features.map((f) => [f.properties!.featureId, f.properties!]));
		assert.deepEqual([byId.get(1)!.floorName, byId.get(1)!.floorOrder], ['Basement', -1]);
		assert.deepEqual([byId.get(2)!.floorName, byId.get(2)!.floorOrder], ['Mezzanine', 1.5]);
		assert.equal(byId.get(3)!.floorName, 'Floor 2');
		assert.equal(byId.get(4)!.floorName, undefined, 'numericOnly: G gets no name');
	});

	it('reports which firstOf rule and which defaults were used', async () => {
		const routes = await file(fc(line({ uid: 1, CODE: 'A-1' }), line({ uid: 2, NAME: 'Hall' })));
		const loaded = await resolveConfig(
			{
				network: { name: 'T' },
				inputs: { routes: [{ file: routes }] },
				fields: {
					buildingId: { firstOf: [{ field: 'CODE', match: '^(\\w+)-' }, { field: 'NAME', prefix: 'name:' }] },
					floor: { field: 'CODE', match: '-(\\w+)$', default: 'unspecified' },
					featureId: 'uid'
				}
			},
			dir
		);
		const { issues, collections } = await buildDisplayData(loaded);
		assert.equal(collections.routes.features[1]!.properties!.buildingId, 'name:Hall');
		const fallback = find(issues.items, 'fallback-rule-used')!;
		assert.deepEqual([fallback.params!.field, fallback.params!.branch, fallback.params!.count], ['buildingId', 2, 1]);
		const defaults = find(issues.items, 'default-used')!;
		assert.deepEqual([defaults.params!.field, defaults.params!.count, defaults.params!.value], ['floor', 1, 'unspecified']);
	});
});

describe('checks', () => {
	it('skips features without buildingId, floor or featureId and shows the source values', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: '???' }), line({ uid: 2, LOC: 'LIB/' }), line({ LOC: 'LIB/1' }), line({ uid: 4, LOC: 'LIB/1' })));
		const result = await build({ routes: [{ file: routes }] });
		assert.equal(result.collections.routes.features.length, 1);
		assert.equal(result.stats.routes.skipped, 3);
		const missing = find(result.issues.items, 'missing-building-id')!;
		assert.equal(missing.severity, 'error');
		assert.deepEqual(missing.features, [{ index: 0 }]);
		assert.deepEqual(missing.params!.samples, [{ LOC: '???' }]);
		assert.ok(codes(result.issues.items).includes('missing-floor'));
		assert.ok(codes(result.issues.items).includes('missing-feature-id'));
		assert.equal(result.issues.hasErrors, true);
	});

	it('finds duplicate featureIds, also across 5 and "5"', async () => {
		const routes = await file(fc(line({ uid: 5, LOC: 'LIB/1' }), line({ uid: '5', LOC: 'LIB/2' }), line({ uid: 6, LOC: 'LIB/1' })));
		const result = await build({ routes: [{ file: routes }] });
		const dup = find(result.issues.items, 'duplicate-feature-id')!;
		assert.equal(dup.params!.segmentId, 'routes:5');
		assert.deepEqual(dup.features!.map((f) => f.index), [0, 1]);
	});

	it('allows the same featureId in routes and differentLevel', async () => {
		const a = await file(fc(line({ uid: 1, LOC: 'LIB/1' })));
		const b = await file(fc(line({ uid: 1, LOC: 'LIB/2' })));
		const result = await build({ routes: [{ file: a }], differentLevel: [{ file: b }] });
		assert.equal(find(result.issues.items, 'duplicate-feature-id'), undefined);
		assert.deepEqual(result.segmentIds, ['differentLevel:1', 'routes:1']);
	});

	it('skips wrong geometry types, missing geometry and invalid coordinates', async () => {
		const routes = await file(
			fc(
				feature({ type: 'Point', coordinates: [X, Y] }, { uid: 1, LOC: 'LIB/1' }),
				{ type: 'Feature', geometry: null, properties: { uid: 2, LOC: 'LIB/1' } },
				line({ uid: 3, LOC: 'LIB/1' }, [[500000, 6570000], [500010, 6570010]]),
				line({ uid: 4, LOC: 'LIB/1' }, [[X, Y], [X, Y]])
			)
		);
		const result = await build({ routes: [{ file: routes }] });
		assert.equal(result.collections.routes.features.length, 0);
		assert.deepEqual(new Set(codes(result.issues.items).filter((c) => c.startsWith('geometry') || c.startsWith('coordinate'))), new Set(['geometry-type', 'geometry-missing', 'coordinate-invalid', 'geometry-degenerate']));
	});

	it('fixes repeated points, open rings and extra dimensions, and says so', async () => {
		const ring = square()[0]!.slice(0, 4);
		const buildings = await file(fc(feature({ type: 'Polygon', coordinates: [ring] }, { LOC: 'LIB/1' })));
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' }, [[X, Y, 0, 9], [X, Y, 0, 9], [X + 0.001, Y]])));
		const result = await build({ buildings: [{ file: buildings }], routes: [{ file: routes }] });
		assert.equal(result.issues.hasErrors, false, JSON.stringify(result.issues.items));
		const fixed = result.issues.items.filter((i) => i.autoFixed).map((i) => i.code).sort();
		assert.deepEqual(fixed, ['duplicate-points', 'extra-dimensions', 'ring-closed']);
		assert.deepEqual(result.collections.routes.features[0]!.geometry, { type: 'LineString', coordinates: [[X, Y, 0], [X + 0.001, Y]] });
		assert.equal((result.collections.buildings.features[0]!.geometry as { coordinates: number[][][] }).coordinates[0]!.length, 5);
	});

	it('can keep repeated points', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' }, [[X, Y], [X, Y], [X + 0.001, Y]])));
		const result = await build({ routes: [{ file: routes }] }, { normalize: { dropDuplicatePoints: false } });
		assert.equal((result.collections.routes.features[0]!.geometry as { coordinates: unknown[] }).coordinates.length, 3);
	});

	it('rejects a layer in another coordinate system', async () => {
		const routes = await file({ ...fc(line({ uid: 1, LOC: 'LIB/1' })), crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::28350' } } });
		const result = await build({ routes: [{ file: routes }] });
		assert.equal(find(result.issues.items, 'crs')!.params!.crs, 'urn:ogc:def:crs:EPSG::28350');
	});

	it('warns when one building has several names, or a floor several orders', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1', N: 'Library' }), line({ uid: 2, LOC: 'LIB/1', N: 'Main Library', O: 2 }), line({ uid: 3, LOC: 'LIB/1', O: 1 })));
		const loaded = await resolveConfig(
			{ network: { name: 'T' }, inputs: { routes: [{ file: routes }] }, fields: { ...fields, buildingName: 'N', floorOrder: 'O' } },
			dir
		);
		const { issues } = await buildDisplayData(loaded);
		assert.match(String(find(issues.items, 'building-name-conflict')!.params!.names), /"Library" ×1, "Main Library" ×1/);
		assert.equal(find(issues.items, 'floor-meta-conflict')!.params!.field, 'floorOrder');
	});

	it('lists floors that have lines but no outline', async () => {
		const buildings = await file(fc(feature({ type: 'Polygon', coordinates: square() }, { LOC: 'LIB/1' })));
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' }), line({ uid: 2, LOC: 'LIB/2' })));
		const result = await build({ buildings: [{ file: buildings }], routes: [{ file: routes }] });
		assert.deepEqual(find(result.issues.items, 'floor-only-lines')!.params!.samples, ['LIB / 2']);
	});

	it('generates ids from the geometry when asked, with a warning', async () => {
		const routes = await file(fc(line({ LOC: 'LIB/1' })));
		const loaded = await resolveConfig({ network: { name: 'T' }, inputs: { routes: [{ file: routes }] }, fields: { ...fields, featureId: { generate: 'geometry-hash' }, buildingName: null } }, dir);
		const { collections, issues } = await buildDisplayData(loaded);
		assert.match(String(collections.routes.features[0]!.properties!.featureId), /^g-/);
		assert.equal(find(issues.items, 'generated-feature-id')!.severity, 'warning');
	});

	it('tells lines of the same shape on different floors apart, but not one line drawn twice', async () => {
		const routes = await file(fc(line({ LOC: 'LIB/1' }), line({ LOC: 'LIB/2' }), line({ LOC: 'LIB/2' })));
		const loaded = await resolveConfig({ network: { name: 'T' }, inputs: { routes: [{ file: routes }] }, fields: { ...fields, featureId: { generate: 'geometry-hash' }, buildingName: null } }, dir);
		const { collections, issues } = await buildDisplayData(loaded);
		const ids = collections.routes.features.map((f) => String(f.properties!.featureId));
		assert.equal(ids[1], `${ids[0]}-LIB-2`);
		assert.deepEqual(find(issues.items, 'duplicate-feature-id')!.features!.map((f) => f.index), [1, 2]);
	});
});

describe('bounds and axis order', () => {
	const bounds = { south: -31.01, west: 115.79, north: -30.99, east: 115.81 };

	it('takes the data extent plus 300 m when bounds is auto', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' })));
		const result = await build({ routes: [{ file: routes }] });
		assert.deepEqual(result.dataBounds, { south: Y, west: X, north: Y + 0.0002, east: X + 0.0003 });
		assert.ok(result.bounds!.south < Y - 0.0025 && result.bounds!.east > X + 0.0033);
	});

	it('reports features outside the configured bounds', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' }), line({ uid: 2, LOC: 'LIB/1' }, [[X + 1, Y], [X + 1.001, Y]])));
		const result = await build({ routes: [{ file: routes }] }, { bounds });
		const issue = find(result.issues.items, 'out-of-bounds')!;
		assert.deepEqual(issue.features, [{ index: 1, featureId: 2 }]);
	});

	it('detects [lat, lng] order and swaps it only when asked', async () => {
		const swapped = await file(fc(line({ uid: 1, LOC: 'LIB/1' }, [[Y, X], [Y + 0.0002, X + 0.0003]])));
		const report = await build({ routes: [{ file: swapped }] }, { bounds });
		assert.equal(find(report.issues.items, 'axis-order')!.severity, 'error');
		assert.equal(find(report.issues.items, 'out-of-bounds'), undefined);
		const fixed = await build({ routes: [{ file: swapped }] }, { bounds, normalize: { fixAxisOrder: true } });
		assert.equal(fixed.issues.hasErrors, false);
		assert.deepEqual((fixed.collections.routes.features[0]!.geometry as { coordinates: number[][] }).coordinates[0], [X, Y]);
	});
});

describe('axis order without configured bounds', () => {
	it('detects latitudes beyond ±90 that are valid longitudes', async () => {
		const swapped = await file(fc(line({ uid: 1, LOC: 'LIB/1' }, [[Y, X], [Y + 0.0002, X + 0.0003]])));
		const result = await build({ routes: [{ file: swapped }] });
		assert.equal(find(result.issues.items, 'axis-order')!.severity, 'error');
		assert.equal(find(result.issues.items, 'coordinate-invalid'), undefined, 'reported once, as axis order');
	});
	it('does not flag ordinary data', async () => {
		const routes = await file(fc(line({ uid: 1, LOC: 'LIB/1' })));
		assert.equal(find((await build({ routes: [{ file: routes }] })).issues.items, 'axis-order'), undefined);
	});
});
