// Buildings without a name: the classes, the table that keeps confirmed names, and the
// connection to the config.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { placesFromOverpass, placesQuery } from '../../src/fetch/osm-places.ts';
import { completeNames, type NameRow, type NamedFeature } from '../../src/names/classify.ts';
import { connectNames } from '../../src/names/config.ts';

const CLI = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));

/** A rectangle; x, y and sizes in units of 0.0001 degrees (about 10 m). */
const box = (osmId: string, x: number, y: number, w: number, h: number, tags: Record<string, string> = {}): NamedFeature & { type: 'Feature' } => {
	const p = (a: number, b: number) => [120 + a / 1e4, 30 + b / 1e4];
	return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h), p(x, y)]] }, properties: { osmId, ...tags } };
};
const spot = (osmId: string, x: number, y: number, tags: Record<string, string>): NamedFeature & { type: 'Feature' } => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [120 + x / 1e4, 30 + y / 1e4] }, properties: { osmId, ...tags } });

const buildings = [
	box('way/1', 0, 0, 10, 10, { name: 'Main Hall' }),
	box('way/2', 2, 2, 4, 4, { building: 'yes' }),
	box('way/3', 20, 0, 4, 4, { building: 'yes', amenity: 'bicycle_parking' }),
	box('way/4', 30, 0, 4, 4, { building: 'yes' }),
	box('way/5', 40, 0, 4, 4, { building: 'yes' }),
	box('way/6', 101, 1, 3, 3, { building: 'yes' }),
	box('way/7', 60, 0, 20, 20, { building: 'yes' }),
	box('way/8', 62, 2, 5, 5, { name: 'Tower' }),
	box('way/10', 106, 1, 3, 3, { name: 'No. 1' }),
	box('way/11', 90, 30, 3, 3, { name: 'No. 1' })
];
const places = [
	spot('node/1', 32, 2, { name: 'Institute', office: 'research' }),
	spot('node/2', 42, 2, { name: 'Corner Cafe', amenity: 'cafe' }),
	box('way/100', 100, 0, 20, 20, { name: 'Garden', leisure: 'garden' }),
	box('way/101', -10, -10, 200, 200, { name: 'Whole Campus', landuse: 'education' }),
	box('way/102', 100, 0, 15, 15, { name: 'Pond', natural: 'water', leisure: 'x' })
];
const run = (previous: NameRow[] = [], lang: 'en' | 'zh-CN' = 'en') => completeNames(buildings, places, previous, lang);
const row = (result: ReturnType<typeof run>, id: string) => result.rows.find((r) => r.osmId === id);

describe('completeNames', () => {
	it('gives every unnamed building one class', () => {
		const result = run();
		assert.deepEqual(result.counts, { buildings: 10, unnamed: 6, confirmed: 0, checked: 0, part: 1, function: 1, address: 0, occupant: 1, area: 1, open: 2, qualified: 1 });
		assert.equal(row(result, 'way/2')!.partOf, 'way/1');
		assert.equal(row(result, 'way/3')!.name, 'Bicycle parking');
		assert.equal(row(result, 'way/4')!.name, 'Institute');
		assert.equal(row(result, 'way/6')!.name, 'Building in Garden (name unknown)');
	});
	it('does not name a building after a shop or a tower inside it', () => {
		const { pending } = run();
		assert.deepEqual(pending.map((p) => p.osmId), ['way/7', 'way/5', 'way/6'], 'largest first');
		assert.deepEqual(pending[0]!.contains, ['Tower']);
		assert.deepEqual(pending[1]!.places, ['Corner Cafe']);
	});
	it('adds the area to a shared name', () => {
		const result = run();
		assert.equal(row(result, 'way/10')!.name, 'Garden No. 1');
		assert.equal(row(result, 'way/11'), undefined);
		assert.deepEqual(result.sameName, []);
		assert.equal(row(run([], 'zh-CN'), 'way/6')!.name, 'Garden内建筑（名称待补）');
	});
	it('keeps confirmed rows, works the others out again and asks for evidence', () => {
		const confirmed = { osmId: 'way/7', status: 'confirmed', name: 'Podium', evidence: 'official map', source: 'https://example.invalid' };
		const again = run([confirmed, { osmId: 'way/5', status: 'area', name: 'old' }, { osmId: 'way/404', status: 'confirmed', name: 'Gone' }]);
		assert.deepEqual(row(again, 'way/7'), confirmed);
		assert.equal(row(again, 'way/5'), undefined);
		assert.equal(again.counts.confirmed, 1);
		assert.deepEqual(again.pending.map((p) => p.osmId), ['way/5', 'way/6']);
		assert.equal(again.warnings.length, 2, 'not in the data, and no evidence');
		assert.deepEqual(run(again.rows).rows, again.rows, 'running it twice changes nothing');
	});
});

describe('addresses, shared names and grandstands', () => {
	const classify = (list: NamedFeature[]) => completeNames(list, places, [], 'en');
	it('names a building by its neighbourhood and block number', () => {
		const result = classify([
			box('way/20', 0, 0, 4, 4, { 'addr:neighbourhood': '东中区', 'addr:unit': '24栋' }),
			box('way/21', 10, 0, 4, 4, { 'addr:neighbourhood': '东中区', 'addr:unit': '24栋' }),
			box('way/22', 20, 0, 4, 4, { 'addr:place': 'North Village', 'addr:housenumber': '7' }),
			box('way/23', 60, 0, 4, 4, { 'addr:housename': 'Lake House' }),
			box('way/24', 70, 0, 4, 4, { 'addr:street': 'Main Street', 'addr:housenumber': '299' }),
			box('way/25', 80, 0, 4, 4, { 'addr:neighbourhood': '东中区' })
		]);
		assert.deepEqual(['way/20', 'way/22', 'way/23', 'way/24', 'way/25'].map((id) => row(result, id)?.name), ['东中区24栋', 'North Village 7', 'Lake House', undefined, undefined]);
		assert.equal(result.counts.address, 4);
		assert.deepEqual(result.pending.map((p) => p.osmId).sort(), ['way/24', 'way/25']);
		assert.deepEqual(result.sameName, [{ name: '东中区24栋', count: 2 }]);
	});
	it('does not add an area that all buildings of a name share', () => {
		const result = classify([box('way/30', 101, 1, 2, 2, { name: 'House 17' }), box('way/31', 105, 1, 2, 2, { name: 'House 17' }), ...buildings.slice(0, 5)]);
		assert.equal(result.counts.qualified, 0);
		assert.deepEqual(result.sameName, [{ name: 'House 17', count: 2 }]);
	});
	it('labels a grandstand', () => {
		const result = classify([box('way/40', 0, 0, 9, 4, { building: 'grandstand' })]);
		assert.deepEqual([row(result, 'way/40')?.name, result.pending], ['Grandstand', []]);
	});
});

describe('checked rows', () => {
	it('leave the pending list and keep their note', () => {
		const checked = [{ osmId: 'way/5', status: 'checked', evidence: 'no label on the official map' }, { osmId: 'way/6', status: 'checked', evidence: 'no label' }];
		const result = run(checked);
		assert.deepEqual(result.pending.map((p) => p.osmId), ['way/7']);
		assert.deepEqual([result.counts.checked, result.counts.confirmed], [2, 0]);
		assert.deepEqual(row(result, 'way/5'), checked[0]);
		assert.deepEqual(row(result, 'way/6'), { ...checked[1], name: 'Building in Garden (name unknown)' });
		assert.deepEqual(run(result.rows).rows, result.rows);
	});
});

describe('places', () => {
	it('keeps points and closed areas, without the campus itself', () => {
		const ring = [[0, 0], [1, 0], [1, 1], [0, 0]].map(([lon, lat]) => ({ lat: lat!, lon: lon! }));
		const { features } = placesFromOverpass(
			{ elements: [{ type: 'node', id: 1, lat: 1, lon: 2, tags: { name: 'A' } }, { type: 'way', id: 2, geometry: ring, tags: { name: 'B' } }, { type: 'way', id: 3, geometry: ring.slice(0, 2), tags: { name: 'Stream' } }, { type: 'way', id: 5, geometry: ring, tags: { name: 'Campus' } }] },
			{},
			{ osm: 'way/5', outline: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] },
			'2026-01-02T00:00:00.000Z'
		);
		assert.deepEqual(features.map((f) => [f.id, f.geometry.type]), [['node/1', 'Point'], ['way/2', 'MultiPolygon']]);
		assert.match(placesQuery(['(1,2,3,4)']), /nwr\["name"\]\[!"building"\]\[!"highway"\]\[!"boundary"\]\(1,2,3,4\);/);
	});
});

describe('connectNames', () => {
	it('puts the table before the mapping that is there', () => {
		const raw = { layers: { buildings: { fields: { buildingId: 'osmId', buildingName: { firstOf: ['name:zh', 'name'] } } } } };
		const { config, changed } = connectNames(raw, raw, 'sources/names.json');
		assert.deepEqual(config.layers.buildings.fields.buildingName, { firstOf: [{ field: 'osmId', lookup: 'names' }, { firstOf: ['name:zh', 'name'] }] });
		assert.equal(changed.length, 4);
		assert.deepEqual(connectNames(config, config, 'sources/names.json').changed, [], 'a second time changes nothing');
	});
	it('leaves other building ids and tables alone', () => {
		const raw = { lookups: { names: { values: {} } }, fields: { buildingId: 'CODE' } };
		const { changed, notes } = connectNames(raw, raw, 'sources/names.json');
		assert.deepEqual([changed, notes.length], [[], 2]);
	});
});

describe('names command', () => {
	let dir: string;
	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-names-'));
		await mkdir(join(dir, 'sources', 'osm'), { recursive: true });
		const collection = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });
		await writeFile(join(dir, 'sources/osm/buildings.geojson'), collection(buildings));
		await writeFile(join(dir, 'sources/osm/places.geojson'), collection(places));
		await writeFile(join(dir, 'campus-map.config.json'), JSON.stringify({ network: { name: 'T' }, inputs: { buildings: [{ file: 'sources/osm/buildings.geojson' }] }, layers: { buildings: { fields: { buildingId: 'osmId', buildingName: 'name', floor: { const: 'unspecified' } } } } }, null, 2));
	});
	after(() => rm(dir, { recursive: true, force: true }));
	const cli = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
		execFile(process.execPath, [CLI, ...args], { cwd: dir }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr }));
	});

	it('writes nothing without --write', async () => {
		const { code, stdout } = await cli('names', '--json');
		assert.equal(code, 0);
		const answer = JSON.parse(stdout);
		assert.deepEqual([answer.pending, answer.written], [3, null]);
		await assert.rejects(readFile(join(dir, 'sources/names.json')));
	});
	it('saves the table, connects it and gives a data set that builds', async () => {
		const { code, stderr } = await cli('names', '--write', '--lang', 'en');
		assert.equal(code, 0, stderr);
		const built = await cli('build');
		assert.equal(built.code, 0, built.stdout + built.stderr);
		const { features } = JSON.parse(await readFile(join(dir, 'out/data/display/buildings.geojson'), 'utf8'));
		const of = (id: string) => features.filter((f: any) => f.properties.buildingId === id).map((f: any) => f.properties.buildingName);
		assert.equal(of('way/1').length, 2, 'the part is merged into its building');
		assert.deepEqual([of('way/8'), of('way/4'), of('way/10')], [['Tower'], ['Institute'], ['Garden No. 1']]);
	});
	it('explains that it needs OpenStreetMap buildings', async () => {
		await writeFile(join(dir, 'other.json'), JSON.stringify({ type: 'FeatureCollection', features: [{ ...buildings[0], properties: { BLDG: 1 } }] }));
		await writeFile(join(dir, 'other.config.json'), JSON.stringify({ network: { name: 'T' }, inputs: { buildings: [{ file: 'other.json' }] } }));
		const { code, stderr } = await cli('names', '--config', 'other.config.json', '--lang', 'en');
		assert.equal(code, 2);
		assert.match(stderr, /osmId/);
	});
});
