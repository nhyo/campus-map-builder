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
import { compareLists, locateList, readNameLists, type NameList } from '../../src/names/lists.ts';
import { wgs84ToGcj02 } from '../../src/geo/china.ts';
import { nameKey, reviewName, siteOf } from '../../src/names/sources.ts';

const DAY = '2026-01-02';
/** Two sources that do not depend on each other. */
const twoSources = (name: string) => [{ url: 'https://map.example.edu/a', name, date: DAY }, { url: 'https://news.example.org/b', name, date: DAY }];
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
const run = (previous: NameRow[] = [], lang: 'en' | 'zh-CN' = 'en') => completeNames(buildings, places, previous, lang, DAY);
const row = (result: ReturnType<typeof run>, id: string) => result.rows.find((r) => r.osmId === id);

describe('completeNames', () => {
	it('gives every unnamed building one class', () => {
		const result = run();
		assert.deepEqual(result.counts, { buildings: 10, unnamed: 6, confirmed: 0, unproven: 0, checked: 0, alias: 0, part: 1, function: 1, address: 0, occupant: 1, area: 1, open: 2, qualified: 1 });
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
		const confirmed = { osmId: 'way/7', status: 'confirmed', name: 'Podium', evidence: 'official map', sources: twoSources('Podium') };
		const again = run([confirmed, { osmId: 'way/5', status: 'area', name: 'old' }, { osmId: 'way/404', status: 'confirmed', name: 'Gone' }]);
		assert.deepEqual(row(again, 'way/7'), confirmed);
		assert.equal(row(again, 'way/5'), undefined);
		assert.equal(again.counts.confirmed, 1);
		assert.deepEqual(again.pending.map((p) => p.osmId), ['way/5', 'way/6']);
		assert.equal(again.warnings.length, 1, 'not in the data');
		assert.deepEqual(again.unproven.map((u) => u.osmId), ['way/404']);
		assert.deepEqual(run(again.rows).rows, again.rows, 'running it twice changes nothing');
	});
});

describe('addresses, shared names and grandstands', () => {
	const classify = (list: NamedFeature[]) => completeNames(list, places, [], 'en', DAY);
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

describe('sources of a name', () => {
	const review = (sources: unknown, more = {}) => reviewName({ name: '科学楼', evidence: 'on the map', sources, ...more });
	const source = (url: string, name = '科学楼', more = {}) => ({ url, name, date: DAY, ...more });
	const [school, city] = [source('https://www.example.edu.cn/map'), source('https://city.example.gov.cn/x')];

	it('needs two independent sources and evidence', () => {
		assert.equal(review([school, city]).ok, true);
		assert.equal(review([school, city], { evidence: '' }).ok, false);
		assert.equal(review([school]).ok, false);
		assert.equal(review(undefined, { source: 'https://www.example.edu.cn/map' }).ok, false);
	});
	it('counts one site, one publisher and an archived copy once', () => {
		for (const second of [source('https://lib.example.edu.cn/news'), source('https://web.archive.org/web/2020/https://www.example.edu.cn/old')]) assert.equal(review([school, second]).publishers, 1);
		const by = (s: object) => ({ ...s, publisher: 'Example University' });
		assert.equal(review([by(school), by(city)]).publishers, 1);
		assert.equal(siteOf('https://a.b.example.org/x'), 'example.org');
		assert.equal(siteOf('file:///c:/x'), null);
	});
	it('does not count a source without url, name or a real date', () => {
		for (const bad of [{ url: 'a book' }, { name: '' }, { date: '2026-02-31' }, { date: undefined }]) assert.equal(review([school, { ...city, ...bad }]).ok, false, JSON.stringify(bad));
	});
	it('lets one contradiction stop a name until it is explained', () => {
		const other = source('https://other.example.net', '理科楼');
		const stopped = review([school, city, other]);
		assert.deepEqual([stopped.ok, stopped.conflicts], [false, [{ url: other.url, name: '理科楼' }]]);
		assert.equal(review([school, city, { ...other, same: 'renamed in 2020' }]).ok, true);
	});
	it('ignores spaces and brackets but not digits', () => {
		assert.equal(nameKey('图书馆（老馆）'), nameKey('图书馆 老馆'));
		assert.notEqual(nameKey('1-2号楼'), nameKey('12号楼'));
	});
	it('leaves an unproven name pending, with the reasons', () => {
		const result = run([{ osmId: 'way/7', status: 'confirmed', name: 'Podium', evidence: 'x', sources: twoSources('Podium').slice(0, 1) }]);
		assert.deepEqual([result.counts.unproven, result.counts.confirmed], [1, 0]);
		assert.equal(result.pending.find((p) => p.osmId === 'way/7')!.candidate, 'Podium');
		assert.match(result.unproven[0]!.problems[0]!, /1 independent source, 2 needed/);
	});
	it('does not accept a name in a checked row', () => {
		assert.equal(row(run([{ osmId: 'way/5', status: 'checked', name: 'Library', evidence: 'x' }]), 'way/5')!.name, undefined);
	});
});

describe('what OpenStreetMap says', () => {
	const one = twoSources('Institute').slice(0, 1);
	it('counts as a source when a place inside has the name', () => {
		const result = run([{ osmId: 'way/4', status: 'confirmed', name: 'Institute', evidence: 'x', sources: one }]);
		assert.deepEqual(result.unproven, []);
		assert.deepEqual(row(result, 'way/4')!.sources![1], { url: 'https://www.openstreetmap.org/node/1', name: 'Institute', date: DAY });
		assert.deepEqual(run(result.rows).rows, result.rows);
	});
	it('contradicts another name for a named building, until explained', () => {
		const result = run([{ osmId: 'way/8', status: 'confirmed', name: 'North Tower', evidence: 'x', sources: twoSources('North Tower') }]);
		assert.deepEqual(result.unproven[0]!.conflicts, [{ url: 'https://www.openstreetmap.org/way/8', name: 'Tower' }]);
		assert.equal(result.unproven[0]!.shown, 'Tower');
		const entry = row(result, 'way/8')!;
		entry.sources![2]!.same = 'short form';
		assert.deepEqual(run([entry]).unproven, []);
	});
	it('drops an entry for the building that the data does not support', () => {
		const made = { url: 'https://www.openstreetmap.org/way/5', name: 'Invented', date: DAY };
		const result = run([{ osmId: 'way/5', status: 'confirmed', name: 'Invented', evidence: 'x', sources: [{ ...one[0]!, name: 'Invented' }, made] }]);
		assert.equal(result.counts.unproven, 1);
		assert.equal(row(result, 'way/5')!.sources!.length, 1);
	});
	it('names a building by another name tag, but not by a former name', () => {
		const list = [box('way/50', 0, 0, 4, 4, { 'name:zh': '物理楼', 'name:en': 'Physics' }), box('way/51', 10, 0, 4, 4, { old_name: 'Old Hall' })];
		const result = completeNames(list, [], [], 'zh-CN', DAY);
		assert.equal(row(result, 'way/50')!.name, '物理楼');
		assert.deepEqual(result.pending.map((p) => [p.osmId, p.oldNames]), [['way/51', ['Old Hall']]]);
	});
});

describe('lists of buildings', () => {
	it('finds missing buildings and names that nobody else gives', () => {
		const lists = readNameLists([{ url: 'https://example.edu/list', date: DAY, names: ['Main Hall', 'No. 1', 'Observatory', 'Garden'] }]);
		const result = compareLists(lists as NameList[], run().named, ['Garden']);
		assert.deepEqual([result.listed, result.found, result.agreed], [4, 3, 1]);
		assert.deepEqual(result.missing.map((m) => m.name), ['Observatory']);
		assert.deepEqual(result.unlisted.map((u) => [u.osmId, u.shared]).sort(), [['way/10', 2], ['way/11', 2], ['way/8', undefined]]);
	});
	it('counts a confirmed building under the name its sources use', () => {
		const sources = twoSources('Podium');
		sources[0] = { ...sources[0]!, name: 'West Campus Podium', same: 'with the campus' } as never;
		const { named } = run([{ osmId: 'way/7', status: 'confirmed', name: 'Podium', evidence: 'x', sources }]);
		const result = compareLists([{ url: 'https://example.edu', date: DAY, names: ['West Campus Podium'] }], named, []);
		assert.deepEqual([result.missing, result.agreed], [[], 1]);
		assert.ok(!result.unlisted.some((u) => u.osmId === 'way/7'));
	});
	it('rejects a list without a date, and one from the map itself', () => {
		assert.throws(() => readNameLists([{ url: 'https://example.edu', names: [] }]), /entry 1/);
		assert.throws(() => readNameLists([{ url: 'https://www.openstreetmap.org', date: DAY, names: [] }]), /OpenStreetMap/);
		for (const bad of [{}, { names: [], file: 'x' }, { file: 'x', crs: 'EPSG:3857' }]) assert.throws(() => readNameLists([{ url: 'https://example.edu', date: DAY, ...bad }]), /entry 1/);
	});
});

describe('lists with positions', () => {
	const onMap = [
		box('way/60', 0, 0, 4, 4, { name: 'Alpha' }),
		box('way/61', 20, 0, 4, 4, { name: 'Beta' }),
		box('way/62', 40, 0, 4, 4, { name: 'Gamma' }),
		box('way/63', 60, 0, 4, 4, { name: 'E3' }),
		box('way/64', 80, 0, 4, 4, { building: 'yes' }),
		box('way/65', 100, 0, 4, 4, { name: 'Delta' }),
		box('way/66', 120, 0, 4, 4, { name: 'Wing B' })
	];
	// Everything is 3 units (about 30 m) too far east on this list.
	const listed = [
		box('', 3, 0, 4, 4, { name: 'Alpha' }),
		box('', 23, 0, 4, 4, { name: 'Beta' }),
		box('', 43, 0, 4, 4, { name: 'Gamma' }),
		box('', 63, 0, 4, 4, { name: 'East House 3' }),
		box('', 83, 0, 4, 4, { name: 'Library' }),
		box('', 103, 20, 4, 4, { name: 'Delta' }),
		box('', 121, 0, 8, 4, { name: 'Wings' }),
		spot('', 125, 2, { name: 'Wing B' }),
		box('', 63, 20, 4, 4, { name: 'Observatory' }),
		box('', 9000, 0, 4, 4, { name: 'Other Campus Hall' })
	];
	const spec = { url: 'https://example.edu/map', date: DAY, file: 'x.geojson' };
	const compare = (features: NamedFeature[], more = {}) => {
		const { named, pending } = completeNames(onMap, [], [], 'en', DAY);
		return compareLists([locateList({ ...spec, ...more }, features, onMap)], named, [], onMap, pending.map((p) => p.osmId));
	};
	const { positions, unlisted } = compare(listed);
	const at = positions[0]!;

	it('corrects the common shift and leaves out another campus', () => {
		assert.deepEqual([at.shift.pairs, at.outside], [5, 1]);
		assert.ok(Math.abs(at.shift.east - 29) <= 1 && at.shift.north === 0, JSON.stringify(at.shift));
	});
	it('finds a name for an unnamed building and another name for a named one', () => {
		assert.deepEqual(at.suggested.map((s) => [s.osmId, s.source]), [['way/64', { url: spec.url, name: 'Library', date: DAY }]]);
		assert.deepEqual(at.differs.map((d) => [d.osmId, d.source.name]), [['way/63', 'East House 3']]);
	});
	it('does not accept the right name in the wrong place', () => {
		assert.deepEqual(at.moved.map((m) => m.osmId), ['way/65']);
		assert.ok(unlisted.some((u) => u.osmId === 'way/65'));
		assert.deepEqual(at.notDrawn.map((n) => n.name).sort(), ['Delta', 'Observatory']);
	});
	it('prefers the entry of a wing to that of the whole complex', () => {
		assert.equal(at.agreed, 4);
	});
	it('reads GCJ-02 lists', () => {
		const shifted = listed.slice(0, 3).map((f) => ({ ...f, geometry: { type: 'Polygon', coordinates: [(f.geometry!.coordinates as [number, number][][])[0]!.map((p) => wgs84ToGcj02(p))] } }));
		assert.equal(compare(shifted, { crs: 'GCJ-02' }).positions[0]!.agreed, 3);
		assert.ok(Math.abs(compare(shifted, { crs: 'GCJ-02' }).positions[0]!.shift.east - 29) <= 1);
	});
	it('explains a file it cannot use', () => {
		assert.throws(() => compare(listed, { field: 'title' }), /field "title"/);
		assert.throws(() => compare([{ geometry: { type: 'LineString', coordinates: [[120, 30], [120, 31]] }, properties: { name: 'x' } }]), /LineString/);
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
	it('keeps a name without two sources out of the map, even when names was not run again', async () => {
		const table = join(dir, 'sources/names.json');
		const rows = JSON.parse(await readFile(table, 'utf8')) as NameRow[];
		const save = (sources: unknown) => writeFile(table, JSON.stringify([...rows, { osmId: 'way/7', status: 'confirmed', name: 'Podium', evidence: 'x', sources }]));
		const shown = async () => JSON.parse(await readFile(join(dir, 'out/data/display/buildings.geojson'), 'utf8')).features.find((f: any) => f.properties.buildingId === 'way/7').properties.buildingName;
		await save([]);
		const held = await cli('build', '--json');
		assert.equal(held.code, 0, held.stderr);
		assert.match(await readFile(join(dir, 'out/report.json'), 'utf8'), /name-not-confirmed/);
		assert.notEqual(await shown(), 'Podium');
		await save(twoSources('Podium'));
		await cli('build');
		assert.equal(await shown(), 'Podium');
	});
	it('compares with sources/name-lists.json', async () => {
		await writeFile(join(dir, 'sources/name-lists.json'), JSON.stringify([{ url: 'https://example.edu/list', date: DAY, names: ['Main Hall', 'Observatory'] }]));
		const { code, stdout } = await cli('names', '--write', '--lang', 'en');
		assert.equal(code, 0);
		assert.match(stdout, /1 found on the map, 1 missing/);
		const check = JSON.parse(await readFile(join(dir, 'sources/names-check.json'), 'utf8'));
		assert.deepEqual(check.lists.missing.map((m: any) => m.name), ['Observatory']);
		await writeFile(join(dir, 'sources/school.geojson'), JSON.stringify({ type: 'FeatureCollection', features: [box('', 60, 0, 20, 20, { title: 'Podium Building' })] }));
		await writeFile(join(dir, 'sources/name-lists.json'), JSON.stringify([{ url: 'https://example.edu/map', date: DAY, file: 'school.geojson', field: 'title' }]));
		const located = await cli('names', '--lang', 'en');
		assert.match(located.stdout, /By position, https:\/\/example.edu\/map/);
		await writeFile(join(dir, 'sources/name-lists.json'), '[{}]');
		assert.equal((await cli('names')).code, 2);
	});
	it('explains that it needs OpenStreetMap buildings', async () => {
		await writeFile(join(dir, 'other.json'), JSON.stringify({ type: 'FeatureCollection', features: [{ ...buildings[0], properties: { BLDG: 1 } }] }));
		await writeFile(join(dir, 'other.config.json'), JSON.stringify({ network: { name: 'T' }, inputs: { buildings: [{ file: 'other.json' }] } }));
		const { code, stderr } = await cli('names', '--config', 'other.config.json', '--lang', 'en');
		assert.equal(code, 2);
		assert.match(stderr, /osmId/);
	});
});
