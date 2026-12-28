import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Feature } from 'geojson';
import { starterConfig } from '../../src/cli/init.ts';
import { resolveConfig } from '../../src/config/load.ts';
import { profileFile } from '../../src/inspect/profile.ts';
import { checkSharedIds, campusOutlines, guessLayer, suggestFields } from '../../src/inspect/suggest.ts';
import { guessRole, suggestRouting } from '../../src/inspect/routing.ts';
import { mixedHint, splitKinds } from '../../src/inspect/split.ts';
import { formatLike, planUpdate } from '../../src/inspect/update.ts';
import { evaluate, checkExpression } from '../../src/mapping/expression.ts';
import { closest } from '../../src/text.ts';

const CLI = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));
let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-inspect-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const square = (x: number) => ({ type: 'Polygon' as const, coordinates: [[[x, 30], [x + 0.001, 30], [x + 0.001, 30.001], [x, 30]]] });
const line = (x: number) => ({ type: 'LineString' as const, coordinates: [[x, 30], [x + 0.001, 30.001]] });
const features = (geometry: (x: number) => Feature['geometry'], rows: Record<string, unknown>[]): Feature[] =>
	rows.map((properties, i) => ({ type: 'Feature', geometry: geometry(120 + i / 100), properties }));

async function file(name: string, content: Feature[] | string): Promise<string> {
	const path = join(dir, name);
	await writeFile(path, typeof content === 'string' ? content : JSON.stringify({ type: 'FeatureCollection', features: content }));
	return path;
}
const draft = async (name: string, content: Feature[]) => {
	const profile = await profileFile(await file(name, content));
	const guess = guessLayer(profile);
	assert.ok(guess.layer, guess.reason.en);
	return suggestFields(guess.layer, [profile]);
};
const expressionOf = (s: ReturnType<typeof suggestFields>, target: string) => s.fields.find((f) => f.target === target)?.expression;

function cli(args: string[], cwd = dir): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((done) => {
		execFile(process.execPath, [CLI, ...args], { cwd }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr }));
	});
}

describe('guessLayer', () => {
	it('uses the geometry, then the file name', async () => {
		const layer = async (name: string, content: Feature[]) => guessLayer(await profileFile(await file(name, content))).layer;
		assert.equal(await layer('outlines.geojson', features(square, [{}])), 'buildings');
		assert.equal(await layer('corridors.geojson', features(square, [{}])), 'hallways');
		assert.equal(await layer('lines.geojson', features(line, [{}])), 'routes');
		assert.equal(await layer('stairs.geojson', features(line, [{}])), 'differentLevel');
	});
	it('does not take the campus boundary for a building', async () => {
		const named = async (name: string) => guessLayer(await profileFile(await file(name, features(square, [{}])))).layer;
		for (const name of ['campus-boundary.geojson', 'Boundaries.geojson', '校园边界.geojson', 'campus_area.geojson']) assert.equal(await named(name), null, name);
		for (const name of ['building_boundaries.geojson', '建筑边界.geojson', 'campus.geojson']) assert.equal(await named(name), 'buildings', name);

		const buildings = await profileFile(await file('blocks.geojson', features(square, [{}, {}, {}, {}, {}, {}])));
		const ring = (x0: number, x1: number): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[x0, 29], [x1, 29], [x1, 31], [x0, 31], [x0, 29]]] } });
		const campus = await profileFile(await file('area51.geojson', [ring(119, 121)]));
		const wing = await profileFile(await file('wing.geojson', [ring(120, 120.015)]));
		assert.deepEqual(campusOutlines([buildings, campus, wing]).map((p) => p.file), [campus.file]);
		assert.deepEqual(campusOutlines([campus]), []);
		assert.match((await cli(['inspect', buildings.file, campus.file, '--lang', 'en'])).stdout, /area51\.geojson[^]*looks like the campus boundary/);
		assert.match((await cli(['inspect', campus.file, '--layer', 'buildings', '--lang', 'en'])).stdout, /Layer: buildings/);

		// A config that has it already is left alone, with a warning.
		const old = join(dir, 'with-boundary');
		await mkdir(old);
		await writeFile(join(old, 'boundary.geojson'), JSON.stringify({ type: 'FeatureCollection', features: features(square, [{}]) }));
		await cli(['init', '--name', 'T'], old);
		await cli(['inspect', 'boundary.geojson', '--layer', 'buildings', '--write'], old);
		const before = await readFile(join(old, 'campus-map.config.json'), 'utf8');
		assert.match(before, /boundary\.geojson/);
		assert.match((await cli(['inspect', 'boundary.geojson', '--write', '--lang', 'en'], old)).stdout, /! boundary\.geojson in inputs\.buildings looks like the campus boundary/);
		assert.equal(await readFile(join(old, 'campus-map.config.json'), 'utf8'), before);
	});
	it('keeps points and OpenStreetMap ways out of the display layers', async () => {
		const points = await profileFile(await file('doors.geojson', features((x) => ({ type: 'Point', coordinates: [x, 30] }), [{}])));
		assert.equal(guessLayer(points).layer, null);
		const ways = await profileFile(await file('ways.geojson', features(line, [{ highway: 'footway' }])));
		assert.equal(guessLayer(ways).layer, null);
	});
});

describe('suggestFields', () => {
	it('finds fields by name', async () => {
		const s = await draft('a.geojson', features(line, [{ BLDG_CODE: 'A', Level: 1, OBJECTID: 7 }, { BLDG_CODE: 'B', Level: 2, OBJECTID: 8 }]));
		assert.equal(expressionOf(s, 'buildingId'), 'BLDG_CODE');
		assert.equal(expressionOf(s, 'floor'), 'Level');
		assert.equal(expressionOf(s, 'featureId'), 'OBJECTID');
	});
	it('lets the name stand in for a missing code', async () => {
		const s = await draft('b.geojson', features(square, [{ buildnum: '7', buildname: 'Hall' }, { buildnum: '', buildname: 'Annex' }]));
		assert.deepEqual([expressionOf(s, 'buildingId'), expressionOf(s, 'buildingName')], [{ firstOf: ['buildnum', 'buildname'] }, 'buildname']);
	});
	it('does not take the OpenStreetMap building type for a building id', async () => {
		const s = await draft('osm.geojson', features(square, [
			{ building: 'yes', osmId: 'way/1', name: 'Library' },
			{ building: 'university', osmId: 'way/2', name: 'Gym' },
			{ building: 'university', osmId: 'way/3', 'name:en': 'Hall' }
		]));
		assert.equal(expressionOf(s, 'buildingId'), 'osmId');
		assert.deepEqual(expressionOf(s, 'floor'), { const: 'unspecified' });
		assert.deepEqual(expressionOf(s, 'buildingName'), { firstOf: ['name', 'name:en'] });
	});
	it('splits a full code, also when its parts have their own fields', async () => {
		const rows = [['01-165-04', '165', '04'], ['01-165-0B', '165', '0B'], ['02-322-10', '322', '10']];
		const s = await draft('b.geojson', features(square, rows.map(([code, BUILDING, FLOOR]) => ({ SITE_BUILDING_FLOOR: code, BUILDING, FLOOR }))));
		const values = (target: string) => rows.map(([code]) => evaluate(checkExpression(expressionOf(s, target), target), { properties: { SITE_BUILDING_FLOOR: code } }).value);
		assert.deepEqual(values('buildingId'), ['01-165', '01-165', '02-322']);
		assert.deepEqual(values('floor'), ['4', '0B', '10']);
	});
	it('does not read a room code or a date as building and floor', async () => {
		const s = await draft('c.geojson', features(line, [{ FLOOR_ROOM: '1-2-3', DATE: '2024-01-05' }, { FLOOR_ROOM: '1-2-4', DATE: '2024-01-06' }]));
		assert.equal(expressionOf(s, 'buildingId'), undefined);
		assert.deepEqual(s.open.map((o) => o.target), ['buildingId', 'floor']);
	});
	it('generates line ids when no field is unique', async () => {
		const s = await draft('d.geojson', features(line, [{ id: 1 }, { id: 1 }]));
		assert.deepEqual(expressionOf(s, 'featureId'), { generate: 'geometry-hash' });
	});
	it('does not use a row id as the building when there are floors', async () => {
		const s = await draft('e.geojson', features(square, [{ OBJECTID: 1, FLOOR: 1 }, { OBJECTID: 2, FLOOR: 2 }]));
		assert.equal(expressionOf(s, 'buildingId'), undefined);
	});
	it('warns when two layers do not share building ids', async () => {
		const areas = features(square, [{ BLDG: '212', FLOOR: 1 }]);
		const lines = features(line, [{ BLDG: '01-212', FLOOR: 1 }]);
		const pair = [{ suggestion: await draft('f.geojson', areas), features: areas }, { suggestion: await draft('g.geojson', lines), features: lines }];
		assert.equal(checkSharedIds(pair).length, 1);
		assert.equal(checkSharedIds([pair[0]!, pair[0]!]).length, 0);
	});
});

describe('profileFile', () => {
	it('reports projected and swapped coordinates, and other coordinate systems', async () => {
		const at = (coordinates: number[]) => features(() => ({ type: 'Point', coordinates }), [{}]);
		assert.match((await profileFile(await file('m.geojson', at([500000, 3300000])))).problems[0]!.en, /not degrees/);
		assert.match((await profileFile(await file('s.geojson', at([30, 120])))).problems[0]!.en, /\[lat, lng\]/);
		const crs = JSON.stringify({ type: 'FeatureCollection', crs: { properties: { name: 'EPSG:3857' } }, features: at([1, 1]) });
		assert.match((await profileFile(await file('crs.geojson', crs))).problems[0]!.en, /EPSG:3857/);
	});
	it('ignores a byte order mark', async () => {
		const path = await file('bom.geojson', `\ufeff${JSON.stringify({ type: 'FeatureCollection', features: features(square, [{}]) })}`);
		assert.equal((await profileFile(path)).features.length, 1);
	});
});

describe('planUpdate', () => {
	const suggestion = async () => draft('h.geojson', features(square, [{ BLDG: 'A', FLOOR: 1, NAME: 'Hall' }]));
	it('adds the file and only the mappings that are missing', async () => {
		const raw = { network: { name: 'X' }, fields: { floor: 'OWN' } };
		const update = planUpdate(raw, raw, dir, [await suggestion()]);
		assert.deepEqual(update.config.inputs, { buildings: [{ file: 'h.geojson' }] });
		assert.deepEqual(update.config.layers.buildings.fields, { buildingId: 'BLDG', buildingName: 'NAME' });
		assert.deepEqual(update.config.fields, { floor: 'OWN' });
		assert.deepEqual(raw, { network: { name: 'X' }, fields: { floor: 'OWN' } });
		assert.equal(planUpdate(update.config, update.config, dir, [await suggestion()]).added.length, 0);
	});
	it('does not replace inputs that come from a preset', async () => {
		const update = planUpdate({ preset: 'p' }, { inputs: { buildings: [{ file: 'other.geojson' }] } }, dir, [await suggestion()]);
		assert.equal(update.added.length, 0);
		assert.equal(update.kept.length, 1);
	});
	it('keeps the indentation and line ends of the file', () => {
		assert.equal(formatLike('{\r\n\t"a": 1\r\n}\r\n', { a: 2 }), '{\r\n\t"a": 2\r\n}\r\n');
	});
});

describe('routing data', () => {
	const point = (x: number) => ({ type: 'Point' as const, coordinates: [x, 30] });
	const inspect = async (name: string, content: Feature[] | string) => {
		const profile = await profileFile(await file(name, content));
		const guess = guessRole(profile);
		return guess && suggestRouting(guess.role, profile);
	};
	const snapshot = JSON.stringify({ nodes: { 1: [120, 30], 2: [120.02, 30] }, ways: [{ id: 5, nodes: [1, 2], tags: { highway: 'footway' } }], entrances: [] });

	it('recognises each kind by file name or OpenStreetMap fields', async () => {
		const role = async (name: string, content: Feature[] | string) => (await inspect(name, content))?.role ?? null;
		assert.equal(await role('ways.json', snapshot), 'outdoor');
		assert.equal(await role('w1.geojson', features(line, [{ highway: 'footway' }])), 'outdoor');
		assert.equal(await role('campus_paths.geojson', features(line, [{ id: 1 }])), 'outdoor');
		assert.equal(await role('校园步道.geojson', features(line, [{ id: 1 }])), 'outdoor');
		assert.equal(await role('Building_Entrances.geojson', features(point, [{}])), 'entrances');
		assert.equal(await role('p1.geojson', features(point, [{ entrance: 'main' }])), 'entrances');
		assert.equal(await role('电梯.geojson', features(point, [{}])), 'elevators');
		assert.equal(await role('stairs.geojson', features(point, [{}])), 'stairs');
	});
	it('leaves indoor lines, areas and unknown points alone', async () => {
		assert.equal(await inspect('indoor_paths.geojson', features(line, [{ BLDG: 'A', FLOOR: 1 }])), null);
		assert.equal(await inspect('stairs.geojson', features(line, [{}])), null);
		assert.equal(await inspect('entrances.geojson', features(square, [{}])), null);
		assert.equal(await inspect('trees.geojson', features(point, [{}])), null);
		assert.equal(await inspect('elevator_entrances.geojson', features(point, [{}])), null);
	});
	it('reads accessibility from the values, and leaves the rest unknown', async () => {
		const s = (await inspect('doors.geojson', features(point, [{ id: 1, NAME: 'North', ADA: 'Yes' }, { id: 2, ADA: 'N' }, { id: 3, ADA: 'ask' }])))!;
		assert.deepEqual(s.fields.map((f) => [f.target, f.expression]), [['name', 'NAME'], ['accessible', { field: 'ADA', map: { Yes: true, N: false, '*': 'unknown' } }]]);
		assert.equal(s.objectId, 'id');
		assert.deepEqual((await inspect('doors2.geojson', features(point, [{ ADA: 'ask' }])))!.fields, []);
	});
	it('reads accessibility from the names when there is no field for it', async () => {
		const s = (await inspect('doors.geojson', features(point, [{ name: 'North ADA Entrance' }, { name: 'South Entrance' }, { name: '东门（无障碍）' }, { name: 'Canada House' }, { name: 'West, not accessible' }])))!;
		const { expression, uncovered } = s.fields.find((f) => f.target === 'accessible')!;
		const value = (name: string) => evaluate(checkExpression(expression, 'x'), { properties: { name } }).value;
		assert.deepEqual(['North ADA Entrance', 'South Entrance', '东门（无障碍）', 'Canada House', 'West, not accessible', '非无障碍入口'].map(value), [true, 'unknown', true, 'unknown', 'unknown', 'unknown']);
		assert.equal(uncovered, 3);
		assert.deepEqual((await inspect('doors.geojson', features(point, [{ name: 'South' }])))!.fields.map((f) => f.target), ['name']);
	});
	it('points out paths that do not connect', async () => {
		assert.equal((await inspect('paths.geojson', features(line, [{}, {}, {}])))!.hints.length, 1);
		const joined = [0, 1, 2].map((i): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[120 + i, 30], [121 + i, 30]] } }));
		assert.equal((await inspect('paths.geojson', joined))!.hints.length, 0);
	});

	it('writes only what build can use, says why not, and changes nothing the second time', async () => {
		const buildings = await draft('b.geojson', features(square, [{ BLDG: 'A' }]));
		const lines = await draft('l.geojson', features(line, [{ BLDG: 'A', FLOOR: 1 }]));
		const outdoor = (await inspect('ways.json', snapshot))!;
		const doors = (await inspect('doors.geojson', features(point, [{}])))!;
		const lifts = (await inspect('lifts.geojson', features(point, [{ BLDG: 'A', FLOOR: 1 }])))!;
		const bare = (await inspect('stairs.geojson', features(point, [{}])))!;
		const plan = (raw: object, layers: (typeof buildings)[], routing: (typeof outdoor)[]) => planUpdate(raw, raw, dir, layers, undefined, routing);
		const way = { source: 'osm-snapshot', file: 'ways.json' };

		const out = plan({}, [buildings], [doors, outdoor, lifts]);
		assert.deepEqual(out.config.routing, { outdoor: way, sources: { entrances: { inputs: [{ file: 'doors.geojson' }] } } });
		assert.deepEqual(out.kept.map((k) => /elevators and stairs/.test(k.en)), [true]);

		const all = plan({}, [buildings, lines], [outdoor, lifts, bare]);
		assert.deepEqual(all.config.routing, { outdoor: way, sources: { elevators: { inputs: [{ file: 'lifts.geojson' }], fields: { buildingId: 'BLDG', floor: 'FLOOR' } } } });
		assert.match(all.kept[0]!.en, /no field for buildingId, floor/);
		assert.deepEqual(plan(all.config, [buildings, lines], [outdoor, lifts]).added, []);

		assert.equal(plan({}, [], [outdoor]).config.routing, undefined);
		assert.equal(plan({}, [buildings], [doors]).config.routing, undefined);
		assert.deepEqual(plan({}, [lines], []).config.routing, {});
		const own = { source: 'none' };
		assert.deepEqual(plan({ routing: { outdoor: own } }, [buildings], [outdoor]).config.routing, { outdoor: own });
	});
	it('does not touch the routing section of a preset', async () => {
		const outdoor = (await inspect('ways.json', snapshot))!;
		const update = planUpdate({ preset: 'p' }, { inputs: { buildings: [{ file: 'x' }] }, routing: { outdoor: { source: 'osm-snapshot', file: 'other.json' } } }, dir, [], undefined, [outdoor]);
		assert.deepEqual([update.added.length, update.kept.length], [0, 1]);
	});
});

describe('files with several kinds', () => {
	const point = (x: number) => ({ type: 'Point' as const, coordinates: [x, 30] });
	const at = (n: number, geometry: (x: number) => Feature['geometry'], rows: Record<string, unknown>[]) => features(geometry, rows).map((f, i) => ({ ...f, geometry: geometry(120 + (n + i) / 100) }));
	const split = async (content: Feature[]) => splitKinds(await profileFile(await file('mixed.geojson', content)));
	const uses = (s: Awaited<ReturnType<typeof split>>) => s && s.parts.map(({ use, where, profile }) => [Object.values(use)[0], where, profile.features.length]);
	const drawn = [
		...at(0, line, [{ kind: 'hallway', building: 'A', floor: '1' }, { kind: 'Skyway', building: 'A', floor: '2' }]),
		...at(5, point, [{ kind: 'elevator', building: 'A', floor: '1' }, { kind: 'elevator', building: 'A', floor: '2' }, { kind: 'stairs', building: 'A', floor: '1' }])
	];

	it('splits lines and points by their kind', async () => {
		assert.deepEqual(uses(await split(drawn)), [
			['routes', { kind: ['hallway', 'Skyway'] }, 2],
			['elevators', { kind: 'elevator' }, 2],
			['stairs', { kind: 'stairs' }, 1]
		]);
		assert.deepEqual(uses(await split([...at(0, line, [{ 类型: '走廊' }]), ...at(5, point, [{ 类型: '电梯' }])])), [['routes', { 类型: '走廊' }, 1], ['elevators', { 类型: '电梯' }, 1]]);
		assert.deepEqual(uses(await split(features(line, [{ kind: 'hallway' }]))), [['routes', { kind: 'hallway' }, 1]]);
	});
	it('names the features it cannot place', async () => {
		const s = (await split([...drawn, ...at(10, line, [{ kind: 'path' }, { kind: 'pipe' }, {}]), ...at(20, point, [{ kind: 'hallway' }])]))!;
		assert.deepEqual(s.left.map((l) => l.en.match(/^\d+ features (with kind = \w+ are|have no kind)/)?.[0]), [
			'2 features with kind = hallway are',
			'1 features with kind = pipe are',
			'1 features have no kind'
		]);
		assert.equal(uses(s)![0]![0], 'routes');
		assert.deepEqual(s.parts.find(({ use }) => 'role' in use && use.role === 'outdoor')!.where, { kind: 'path' });
	});
	it('looks at the folders around a folder, and leaves parking lots out', async () => {
		const place = (...path: string[]) => ({ folder: path.at(-1), ...(path.length > 1 && { folderPath: path.join(' / ') }) });
		const s = (await split([
			...at(0, square, [place('Map', 'Halls', 'North'), place('Map', 'Parking', 'P25'), place('Map', 'Lawns'), place('Map', 'Parking Garage')]),
			...at(5, point, [place('Map', 'Entrances', 'East side')])
		]))!;
		assert.deepEqual(uses(s), [['buildings', { folder: ['North', 'Parking Garage'] }, 2], ['entrances', { folder: 'East side' }, 1]]);
		assert.deepEqual(s.left.map((l) => l.en.match(/folder = \w+/)?.[0]), ['folder = P25', 'folder = Lawns']);
	});
	it('says that buildings drawn as points need outlines, and sums up many unused kinds', async () => {
		const rows = Array.from({ length: 15 }, (_, i) => ({ folder: `Thing ${i}` }));
		const s = (await split([...at(0, line, [{ folder: 'Paths' }]), ...at(5, point, [{ folder: 'Buildings' }, { folder: 'Buildings' }, ...rows])]))!;
		assert.match(s.left[0]!.en, /^the 2 buildings with folder = Buildings are points without an outline/);
		assert.equal(s.left.length, 12);
		assert.match(s.left.at(-1)!.en, /^5 more features with 5 other values of folder/);
	});
	it('leaves files of one kind whole', async () => {
		assert.equal(await split(features(square, [{ type: 'Residence Hall' }, { type: 'Building' }])), null);
		assert.equal(await split(features(point, [{ type: 'freight elevator' }, { type: 'passenger elevator' }])), null);
		assert.equal(await split(features(line, [{ type: 'hallway' }])), null);
		assert.equal(await split(features(line, [{ kind: 'oak' }])), null);
		// Outdoor stairs belong to the paths around them.
		assert.equal(await split(features(line, [{ type: 'sidewalk' }, { type: 'stairs' }])), null);
		const bare = await profileFile(await file('bare.geojson', [...at(0, line, [{}]), ...at(5, point, [{}])]));
		assert.equal(splitKinds(bare), null);
		assert.match(mixedHint(bare)!.en, /add a kind field/);
		// What fetch saves for names: mostly areas on some campuses, and still no buildings.
		const places = await profileFile(await file('places.geojson', [...at(0, square, [{ osmId: 'way/1', name: 'East Garden' }, { osmId: 'way/2' }]), ...at(5, point, [{ osmId: 'node/3', name: 'Shop' }])]));
		assert.deepEqual([guessLayer(places).layer, splitKinds(places), mixedHint(places)], [null, null, null]);
	});

	it('writes one input per kind, once, and says when an older filter leaves something out', async () => {
		const campus = join(dir, 'mixed');
		await mkdir(campus);
		const write = (list: Feature[]) => writeFile(join(campus, 'indoor.geojson'), JSON.stringify({ type: 'FeatureCollection', features: list }));
		const config = async () => JSON.parse(await readFile(join(campus, 'campus-map.config.json'), 'utf8'));
		await cli(['init', '--name', 'T'], campus);
		await write(drawn.filter((f) => f.properties!.kind !== 'Skyway'));
		const run = () => cli(['inspect', 'indoor.geojson', '--write', '--lang', 'en'], campus);
		const first = await run();
		assert.equal(first.code, 0, first.stderr);
		assert.match(first.stdout, /kind = stairs → stairs \(1 features\)/);
		const written = await config();
		assert.deepEqual(written.inputs.routes, [{ file: 'indoor.geojson', where: { kind: 'hallway' } }]);
		assert.deepEqual(written.routing.sources.elevators, { inputs: [{ file: 'indoor.geojson', where: { kind: 'elevator' } }], fields: { buildingId: 'building', floor: 'floor' } });
		assert.deepEqual(written.routing.sources.stairs.inputs, [{ file: 'indoor.geojson', where: { kind: 'stairs' } }]);
		assert.doesNotMatch((await run()).stdout, /its where does not/);
		assert.deepEqual(await config(), written);

		await write(drawn);
		assert.match((await run()).stdout, /inputs\.routes already has indoor\.geojson, but its where .*\["hallway","Skyway"\]/);
		assert.deepEqual(await config(), written);
	});
});

describe('init', () => {
	it('writes only the difference to a preset, with its path variables', async () => {
		const config = await starterConfig('x', { preset: 'umn' });
		assert.deepEqual(config.vars, { UMN_SOURCES: 'sources' });
		assert.equal('network' in config, false);
		const loaded = await resolveConfig(config, dir);
		assert.equal(loaded.config.network.name, 'Gopher Way');
	});
});

describe('command line', () => {
	it('goes from an empty folder to a valid data set, and never overwrites a config', async () => {
		const campus = join(dir, 'campus');
		assert.equal((await cli(['init', 'campus', '--name', 'Test'])).code, 0);
		await mkdir(join(campus, 'raw'));
		await writeFile(join(campus, 'raw', 'outlines.geojson'), JSON.stringify({ type: 'FeatureCollection', features: features(square, [{ BLDG: 'A', FLOOR: 1 }]) }));
		assert.equal((await cli(['inspect', 'raw/outlines.geojson', '--write'], campus)).code, 0);
		const before = await readFile(join(campus, 'campus-map.config.json'), 'utf8');
		assert.equal((await cli(['init', 'campus'])).code, 2);
		assert.equal(await readFile(join(campus, 'campus-map.config.json'), 'utf8'), before);
		assert.equal((await cli(['build'], campus)).code, 0);
		assert.equal((await cli(['validate'], campus)).code, 0);
	});
	it('goes from building outlines and paths to routing data', async () => {
		const campus = join(dir, 'outdoor');
		await mkdir(campus);
		const collection = (list: Feature[]) => JSON.stringify({ type: 'FeatureCollection', features: list });
		await writeFile(join(campus, 'outlines.geojson'), collection(features(square, [{ BLDG: 'A' }, { BLDG: 'B' }])));
		await writeFile(join(campus, 'paths.geojson'), collection([{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[119.999, 29.9995], [120.0005, 29.9995], [120.0105, 29.9995]] } }]));
		assert.equal((await cli(['init', '--name', 'T'], campus)).code, 0);
		assert.equal((await cli(['inspect', 'outlines.geojson', 'paths.geojson', '--write'], campus)).code, 0);
		assert.match((await cli(['build', '--lang', 'en'], campus)).stdout, /Navigation: 2 of 2 buildings connect; 2 of 2 sampled/);
		assert.match(await readFile(join(campus, 'out/report.md'), 'utf8'), /## Navigation check/);
		const info = JSON.parse(await readFile(join(campus, 'out/build.json'), 'utf8'));
		assert.deepEqual([info.navigability.connected, info.navigability.sampled], [2, 2]);
		assert.match((await cli(['validate', '--lang', 'en'], campus)).stdout, /## Navigation check/);
		const routable = JSON.parse(await readFile(join(campus, 'out/data/routing/buildings.json'), 'utf8'));
		assert.deepEqual(routable.map((b: { id: string }) => b.id), ['A', 'B']);
		assert.match((await cli(['inspect', 'paths.geojson', '--layer', 'nope', '--lang', 'en'], campus)).stderr, /outdoor, entrances/);
	});
	it('prints its version', async () => {
		const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
		for (const flag of ['--version', '-v']) assert.equal((await cli([flag])).stdout.trim(), version);
	});

	it('explains usage and config errors in the chosen language, and as JSON', async () => {
		const [typo, english, missing, json] = await Promise.all([
			cli(['biuld']),
			cli(['biuld', '--lang', 'en']),
			cli(['build', '--config', 'none.json']),
			cli(['build', '--config', 'none.json', '--json'])
		]);
		assert.equal(typo.code, 2);
		assert.match(typo.stderr, /是不是 build/);
		assert.match(english.stderr, /did you mean build/);
		assert.match(missing.stderr, /文件不存在/);
		const result = JSON.parse(json.stdout);
		assert.equal(json.code, 2);
		assert.equal(result.ok, false);
		assert.equal(result.error.kind, 'config');
	});
	it('names a misspelt source field in the build output', async () => {
		const path = await file('typo.json', JSON.stringify({ network: { name: 'T' }, inputs: { buildings: [{ file: 'typo.geojson' }] }, fields: { buildingId: 'BLDG_ID', floor: { const: '1' } }, output: { dir: 'typo-out' } }));
		await file('typo.geojson', features(square, [{ BLDGID: 'A' }]));
		assert.equal((await cli(['build', '--config', path])).code, 1);
		const report = JSON.parse(await readFile(resolve(dir, 'typo-out/report.json'), 'utf8'));
		assert.match(report.issues.find((i: { code: string }) => i.code === 'field-not-found').message, /did you mean "BLDGID"/);
	});
});

describe('closest', () => {
	it('finds near misses and nothing else', () => {
		assert.equal(closest('buildingID', ['floor', 'buildingId']), 'buildingId');
		assert.equal(closest('colour', ['floor', 'buildingId']), null);
	});
});
