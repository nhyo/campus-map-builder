// GCJ-02 and BD-09 inputs. The reference pairs are the published examples of the
// coordtransform library, so the formulas are not only checked against themselves.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import { haversine, type Position } from '../../src/geo/basic.ts';
import { gcj02ToBd09, geometryToWgs84, toWgs84, wgs84ToGcj02, type SourceCrs } from '../../src/geo/china.ts';
import { profileFile } from '../../src/inspect/profile.ts';
import { buildRoutingData } from '../../src/routing/build.ts';

let dir: string;
let n = 0;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-china-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const close = (a: Position, b: Position, meters: number, note?: string) => assert.ok(haversine(a, b) < meters, `${note ?? ''} ${a} / ${b}: ${haversine(a, b)} m`);
const SHIFT: Record<SourceCrs, (p: Position) => Position> = { 'GCJ-02': wgs84ToGcj02, 'BD-09': (p) => gcj02ToBd09(wgs84ToGcj02(p)) };

const feature = (geometry: object, properties: object) => ({ type: 'Feature', geometry, properties });
async function file(...features: object[]): Promise<string> {
	const path = join(dir, `c${n++}.geojson`);
	await writeFile(path, JSON.stringify({ type: 'FeatureCollection', features }));
	return path;
}

describe('Chinese coordinate systems', () => {
	it('matches published reference values', () => {
		close(wgs84ToGcj02([116.404, 39.915]), [116.41024449916938, 39.91640428150164], 0.001);
		close(gcj02ToBd09([116.404, 39.915]), [116.41036949371029, 39.92133699351021], 0.001);
	});
	it('gets back to WGS 84 within 2 cm all over the country', () => {
		for (const p of [[116.3265, 40.0025], [114.36, 30.54], [120.04, 30.23], [87.6, 43.8], [109.5, 18.25], [126.6, 45.75]]) {
			for (const crs of ['GCJ-02', 'BD-09'] as const) close(toWgs84(SHIFT[crs](p), crs), p, 0.02, crs);
		}
	});
	it('keeps heights, and refuses positions these systems do not cover', () => {
		assert.equal(toWgs84([116.4, 39.9, 52], 'GCJ-02')[2], 52);
		assert.equal(geometryToWgs84({ type: 'Point', coordinates: [-93.23, 44.97] }, 'GCJ-02'), null);
		assert.equal(geometryToWgs84({ type: 'LineString', coordinates: [[116.4, 39.9], [39.9, 116.4]] }, 'BD-09'), null);
	});
});

const at = (x: number, y: number): Position => [116.32 + x * 1e-5, 40 + y * 1e-5];
const square = (map: (p: Position) => Position) => ({ type: 'Polygon', coordinates: [[at(0, 0), at(50, 0), at(50, 50), at(0, 50), at(0, 0)].map(map)] });
const lineOf = (map: (p: Position) => Position, ...points: Position[]) => ({ type: 'LineString', coordinates: points.map(map) });
const same = (p: Position) => p;
const fields = { buildingId: 'B', floor: { const: '1' }, featureId: 'id' };

describe('inputs with crs', () => {
	it('puts files in three systems on top of each other, in display and routing data', async () => {
		const gcj = SHIFT['GCJ-02'];
		const bd = SHIFT['BD-09'];
		const loaded = await resolveConfig(
			{
				network: { name: 'T' },
				inputs: {
					buildings: [{ file: await file(feature(square(bd), { B: 'A' })), crs: 'BD-09' }],
					routes: [{ file: await file(feature(lineOf(gcj, at(10, 10), at(40, 10)), { B: 'A', id: 1 })), crs: 'GCJ-02' }]
				},
				fields,
				routing: {
					sources: {
						// Entrances find their building by its footprint, so both must be converted.
						footprints: { inputs: [{ file: await file(feature(square(bd), { B: 'A' })), crs: 'BD-09' }], fields: { buildingId: 'B' } },
						entrances: { inputs: [{ file: await file(feature({ type: 'Point', coordinates: gcj(at(40, 0)) }, {})), crs: 'GCJ-02' }] }
					},
					outdoor: { source: 'geojson', file: await file(feature(lineOf(bd, at(-20, -5), at(40, -5), at(90, -5)), { highway: 'footway' })), crs: 'BD-09' }
				}
			},
			dir
		);
		const display = await buildDisplayData(loaded);
		const corners = (display.collections.buildings.features[0]!.geometry as any).coordinates[0] as Position[];
		square(same).coordinates[0]!.forEach((p, i) => close(corners[i]!, p, 0.02));
		assert.deepEqual(corners[0], corners.at(-1), 'the ring stays closed');
		close((display.collections.routes.features[0]!.geometry as any).coordinates[0], at(10, 10), 0.02);

		const { files, issues } = await buildRoutingData(loaded, display, '2026-01-01T00:00:00.000Z');
		const nodes = (files as any).nodes.features as any[];
		const near = (p: Position) => nodes.some((f) => haversine(f.geometry.coordinates, p) < 0.02);
		assert.ok(near(at(40, 0)), 'entrance');
		assert.ok(near(at(40, -5)), 'outdoor path');
		const notes = [...display.issues.items, ...issues.items].filter((i) => i.code === 'crs-converted');
		assert.deepEqual(notes.map((i) => [i.layer, i.params!.crs, i.params!.count]).sort(), [['buildings', 'BD-09', 1], ['routes', 'GCJ-02', 1], ['routing.entrances', 'GCJ-02', 1], ['routing.footprints', 'BD-09', 1], ['routing.outdoor', 'BD-09', 1]]);
		assert.equal(display.issues.hasErrors || issues.hasErrors, false);
	});

	it('swaps [lat, lng] before converting', async () => {
		const swapped = lineOf((p) => SHIFT['GCJ-02'](p).toReversed(), at(0, 0), at(10, 0));
		const inputs = { routes: [{ file: await file(feature(swapped, { B: 'A', id: 1 })), crs: 'GCJ-02' }] };
		const result = await buildDisplayData(await resolveConfig({ network: { name: 'T' }, inputs, fields, normalize: { fixAxisOrder: true } }, dir));
		close((result.collections.routes.features[0]!.geometry as any).coordinates[0], at(0, 0), 0.02);
	});

	it('is an error for data outside China, and for an unknown system', async () => {
		const path = await file(feature({ type: 'LineString', coordinates: [[-93.2, 44.9], [-93.21, 44.9]] }, { B: 'A', id: 1 }));
		const config = (crs: string) => ({ network: { name: 'T' }, inputs: { routes: [{ file: path, crs }] }, fields });
		const { issues, stats } = await buildDisplayData(await resolveConfig(config('GCJ-02'), dir));
		assert.equal(issues.items.find((i) => i.code === 'crs-outside-area')!.severity, 'error');
		assert.equal(stats.routes.skipped, 1);
		await assert.rejects(resolveConfig(config('GCJ02'), dir), (error: ConfigError) => /crs: must be one of "GCJ-02", "BD-09"/.test(error.problems.join()));
	});

	it('inspect points it out for files in China that are not from OpenStreetMap', async () => {
		const hints = async (properties: object, p: Position) => (await profileFile(await file(feature({ type: 'Point', coordinates: p }, properties)))).hints.length;
		assert.deepEqual([await hints({ B: 'A' }, at(0, 0)), await hints({ osmId: 'way/1' }, at(0, 0)), await hints({ B: 'A' }, [-93.2, 44.9])], [1, 0, 0]);
	});
});
