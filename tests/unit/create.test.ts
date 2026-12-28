// `create`: from a folder of files to the data set and the site project, with one command.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

const CLI = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));
let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-create-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const create = (...args: string[]) =>
	new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
		execFile(process.execPath, [CLI, 'create', ...args, '--no-build', '--lang', 'en'], { cwd: dir }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr }));
	});
const fc = (features: object[], more = {}) => JSON.stringify({ type: 'FeatureCollection', ...more, features });
const square = (x: number, properties: object) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [[[x, 45], [x + 0.001, 45], [x + 0.001, 45.001], [x, 45]]] } });
const path = { type: 'Feature', properties: { highway: 'footway' }, geometry: { type: 'LineString', coordinates: [[9.999, 44.9995], [10.0005, 44.9995], [10.0105, 44.9995]] } };
const point = (properties: object) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [10, 45] } });
const BUILDINGS = fc([square(10, { BLDG: 'A', NAME: 'Alpha' }), square(10.01, { BLDG: 'B', NAME: 'Beta' })]);
async function folder(name: string, files: Record<string, string>): Promise<string> {
	for (const [file, content] of Object.entries(files)) {
		await mkdir(join(dir, name, file, '..'), { recursive: true });
		await writeFile(join(dir, name, file), content);
	}
	return join(dir, name);
}
const json = async (...parts: string[]) => JSON.parse(await readFile(join(dir, ...parts), 'utf8'));

describe('create', () => {
	it('makes the config, the data with routes and the site project from a folder', async () => {
		await folder('campus', {
			'raw/outlines.geojson': BUILDINGS,
			'raw/paths.geojson': fc([path]),
			'raw/trees.geojson': fc([point({ kind: 'oak' })]),
			'raw/empty.geojson': fc([]),
			'raw/plan.kml': '<kml/>',
			'notes.json': '{"a":1}',
			'node_modules/x/other.geojson': BUILDINGS
		});
		const { code, stdout, stderr } = await create('campus', '--name', 'Test Campus');
		assert.equal(code, 0, stdout + stderr);
		assert.match(stdout, /\+ raw\/outlines\.geojson: buildings, 2 features/);
		assert.match(stdout, /\+ raw\/paths\.geojson: outdoor/);
		for (const unused of ['trees.geojson', 'empty.geojson', 'plan.kml']) assert.match(stdout, new RegExp(`- raw/${unused}: not used`));
		assert.doesNotMatch(stdout, /notes\.json|node_modules\/x/);
		assert.match(stdout, /Navigation: 2 of 2 buildings connect/);
		const config = await json('campus', 'campus-map.config.json');
		assert.deepEqual([config.network.name, config.site.title], ['Test Campus', 'Test Campus']);
		assert.equal((await json('campus', 'out/build.json')).navigability.connected, 2);
		assert.ok(existsSync(join(dir, 'campus/out/site/static/data/routing/manifest.json')));
	});

	it('runs again without changing the config, and takes in a new file', async () => {
		const file = join(dir, 'campus', 'campus-map.config.json');
		const before = await readFile(file, 'utf8');
		const again = await create('campus');
		assert.equal(again.code, 0, again.stdout + again.stderr);
		assert.equal(await readFile(file, 'utf8'), before);
		assert.match(again.stdout, /outlines\.geojson: already in the config/);
		await folder('campus', { 'raw/entrances.geojson': fc([point({ id: 1 })]) });
		const { code, stdout } = await create('campus', '--json');
		assert.equal(code, 0);
		const result = JSON.parse(stdout);
		assert.deepEqual([result.ok, result.build.ok, result.site.ok], [true, true, true]);
		assert.equal((await json('campus', 'campus-map.config.json')).routing.sources.entrances.inputs[0].file, 'raw/entrances.geojson');
	});

	it('plans indoor routes from lines and points drawn in one file', async () => {
		const at = (x: number, y: number) => [10 + x / 78_850, 45 + y / 111_195];
		const box = (id: string, x: number) => ({ type: 'Feature', properties: { osmId: id }, geometry: { type: 'Polygon', coordinates: [[at(x, 0), at(x + 40, 0), at(x + 40, 20), at(x, 20), at(x, 0)]] } });
		const hall = (building: string, floor: string, from: number[], to: number[]) => ({ type: 'Feature', properties: { kind: 'hallway', building, floor }, geometry: { type: 'LineString', coordinates: [from, to] } });
		const lift = (floor: string) => ({ type: 'Feature', properties: { kind: 'elevator', building: 'way/1', floor }, geometry: { type: 'Point', coordinates: at(5, 10) } });
		await folder('indoor', {
			'raw/outlines.geojson': fc([box('way/1', 0), box('way/2', 50)]),
			'raw/indoor.geojson': fc([hall('way/1', '1', at(5, 10), at(20, 10)), hall('way/1', '2', at(5, 10), at(38, 10)), hall('way/2', '2', at(38, 10), at(80, 10)), lift('1'), lift('2')])
		});
		const { code, stdout } = await create('indoor');
		assert.equal(code, 0, stdout);
		assert.match(stdout, /kind = hallway → routes, 3 features/);
		assert.match(stdout, /kind = elevator → elevators, 2 features/);
		assert.match(stdout, /2 of 2 buildings connect; 2 of 2 sampled/);
		const manifest = await json('indoor', 'out/data/routing/manifest.json');
		assert.equal(manifest.counts.verticalConnectorsByType.elevator, 1);
	});

	it('sorts out the names of OpenStreetMap outlines', async () => {
		await folder('osm', { 'sources/osm/buildings.geojson': fc([square(10, { osmId: 'way/1', name: 'Alpha' }), square(10.01, { osmId: 'way/2' })]) });
		const { code, stdout } = await create('osm');
		assert.equal(code, 0, stdout);
		assert.match(stdout, /Names: 1 outlines without a name/);
		assert.ok(existsSync(join(dir, 'osm/sources/names.json')));
	});

	it('stops before building when a file is broken or the mapping is incomplete', async () => {
		await folder('broken', { 'b.geojson': BUILDINGS, 'metres.geojson': fc([{ ...path, geometry: { type: 'LineString', coordinates: [[500000, 4000000], [500010, 4000000]] } }]), 'cut.geojson': '{"type":' });
		const broken = await create('broken');
		assert.equal(broken.code, 1);
		assert.match(broken.stdout, /✗ metres\.geojson/);
		assert.match(broken.stdout, /✗ cut\.geojson/);
		assert.equal(existsSync(join(dir, 'broken/campus-map.config.json')), false);

		await folder('open', { 'shapes.geojson': fc([square(10, { colour: 'red' }), square(10.01, { colour: 'red' })]) });
		const open = await create('open');
		assert.equal(open.code, 1, open.stdout);
		assert.match(open.stdout, /run the same command again/);
		assert.equal(existsSync(join(dir, 'open/out')), false);
	});

	it('leaves out buildings without a place on the map, and opens where most of them are', async () => {
		const far = square(12, { BLDG: 'FAR', NAME: 'Field station' });
		await folder('wide', { 'b.geojson': fc([far, square(10, { BLDG: 'A', NAME: 'Alpha' }), square(10.002, { BLDG: '', NAME: 'Beta' }), square(10.004, { BLDG: 'C', NAME: 'Gamma' }), { ...far, properties: { BLDG: '', NAME: 'Alpha' }, geometry: null }]) });
		const { code, stdout } = await create('wide');
		assert.equal(code, 0, stdout);
		assert.match(stdout, /spread over about 157 km/);
		const { features } = await json('wide', 'out/data/display/buildings.geojson');
		assert.deepEqual(features.map((f: any) => f.properties.buildingId), ['FAR', 'A', 'Beta', 'C']);
		assert.deepEqual((await json('wide', 'out/report.json')).issues.filter((i: any) => i.code === 'geometry-missing').map((i: any) => i.severity), ['warning']);
		const { startAt } = await json('wide', 'out/build.json');
		assert.ok(startAt[1] >= 10 && startAt[1] < 10.01, String(startAt));
		assert.equal((await json('campus', 'out/build.json')).startAt, null);
	});

	it('explains wrong use', async () => {
		await folder('nothing', { 'a.txt': '' });
		assert.deepEqual([(await create()).code, (await create('missing')).code, (await create('nothing')).code], [2, 2, 2]);
		assert.equal((await create('campus', '--config', 'x.json')).code, 2);
	});
});
