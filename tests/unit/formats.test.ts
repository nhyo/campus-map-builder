// Shapefile, KML and CSV as GeoJSON. The Shapefiles in fixtures/formats were written with pyshp,
// their coordinates and .prj files with PROJ (pyproj).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import { parseWkt } from '../../src/formats/csv.ts';
import { readProjection } from '../../src/formats/projection.ts';
import { readDataFile, readMapFile, type MapData } from '../../src/formats/read.ts';
import { JsonFileError } from '../../src/json-file.ts';

const FIXTURES = fileURLToPath(new URL('../fixtures/formats/', import.meta.url));
let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-formats-'));
});
after(() => rm(dir, { recursive: true, force: true }));

async function read(name: string, content: string | Uint8Array): Promise<MapData> {
	await writeFile(join(dir, name), content);
	return (await readMapFile(join(dir, name))) as MapData;
}
const fails = (promise: Promise<unknown>, pattern: RegExp) => assert.rejects(promise, (error) => error instanceof JsonFileError && pattern.test(error.text.en));

describe('Shapefile', () => {
	it('reads projected areas with holes and parts, and GBK attributes', async () => {
		const data = (await readMapFile(join(FIXTURES, 'campus.shp'))) as MapData;
		assert.equal(data.convertedFrom, 'CGCS2000_3_Degree_GK_CM_117E');
		const [library, hall] = data.features;
		assert.deepEqual(library!.properties, { 楼号: '01', 楼名: '图书馆', BuildingNa: 'Library', 层数: 5, 建成: '1998-05-04', 开放: true, row: '1' });
		assert.deepEqual([hall!.properties!.层数, hall!.properties!.建成, hall!.properties!.开放], [null, null, false]);
		// Outer ring counterclockwise, hole clockwise, as GeoJSON has it.
		assert.deepEqual(library!.geometry, {
			type: 'Polygon',
			coordinates: [
				[[116.3, 39.98], [116.302, 39.98], [116.302, 39.982], [116.3, 39.982], [116.3, 39.98]],
				[[116.3005, 39.9805], [116.3005, 39.981], [116.301, 39.981], [116.301, 39.9805], [116.3005, 39.9805]]
			]
		});
		assert.equal(hall!.geometry.type, 'MultiPolygon');
	});

	it('reads points in US feet, and lines in degrees without a .prj', async () => {
		const doors = (await readMapFile(join(FIXTURES, 'doors.shp'))) as MapData;
		assert.deepEqual([doors.features[0]!.properties!.name, doors.features[0]!.geometry], ['Café', { type: 'Point', coordinates: [-73.9626, 40.8075] }]);
		const paths = (await readMapFile(join(FIXTURES, 'paths.shp'))) as MapData;
		assert.deepEqual(paths.features.map((f) => f.geometry?.type), ['LineString', undefined, 'MultiLineString']);
		assert.equal(paths.convertedFrom, undefined);
	});

	it('says which part is missing', async () => {
		await copyFile(join(FIXTURES, 'campus.shp'), join(dir, 'alone.shp'));
		await fails(readMapFile(join(dir, 'alone.shp')), /alone\.dbf is missing/);
		await copyFile(join(FIXTURES, 'campus.dbf'), join(dir, 'alone.DBF'));
		await fails(readMapFile(join(dir, 'alone.shp')), /alone\.prj is missing/);
		await fails(read('cut.shp', (await readFile(join(FIXTURES, 'campus.shp'))).subarray(0, 300)), /cut\.dbf is missing|damaged/);
	});

	it('refuses coordinate systems it would put in the wrong place', () => {
		const prj = (datum: string, projection = 'Gauss_Kruger') =>
			`PROJCS["X",GEOGCS["G",DATUM["${datum}",SPHEROID["S",6378245.0,298.3]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["${projection}"],PARAMETER["Central_Meridian",117.0],PARAMETER["Scale_Factor",1.0],UNIT["Meter",1.0]]`;
		assert.throws(() => readProjection(prj('D_Beijing_1954')), /D_Beijing_1954/);
		assert.throws(() => readProjection(prj('D_WGS_1984', 'Transverse_Mercator_South_Orientated')), /south/);
		assert.throws(() => readProjection('LOCAL_CS["plan"]'), /not recognised/);
		assert.ok(readProjection(prj('D_WGS_1984')).toWgs84);
		assert.equal(readProjection('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]').toWgs84, null);
	});
});

const placemark = (name: string, geometry: string, more = '') => `<Placemark id="p1"><name>${name}</name>${more}${geometry}</Placemark>`;
const ring = (x: number) => `<LinearRing><coordinates>\n${x},45,0 ${x + 0.001},45,0\n${x + 0.001},45.001,0 ${x},45.001,0 </coordinates></LinearRing>`;
const KML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- drawn --><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Map</name>
<Folder><name>North campus</name>
${placemark('A &amp; B', `<Polygon><outerBoundaryIs>${ring(10)}</outerBoundaryIs></Polygon>`, '<ExtendedData><Data name="code"><value>07</value></Data><SchemaData schemaUrl="#s"><SimpleData name="use">lab</SimpleData></SchemaData></ExtendedData>')}
${placemark('<![CDATA[Hall <1>]]>', `<MultiGeometry><Polygon><outerBoundaryIs>${ring(10.01)}</outerBoundaryIs></Polygon><Polygon><outerBoundaryIs>${ring(10.012)}</outerBoundaryIs></Polygon><Point><coordinates>10.01,45</coordinates></Point></MultiGeometry>`)}
</Folder><Folder><name>Paths</name>${placemark('Main', '<LineString><coordinates>9.999,44.9995 10.0005,44.9995 10.0105,44.9995</coordinates></LineString>')}</Folder></Document></kml>`;

function kmz(name: string, text: string): Buffer {
	return zip({ [name]: text });
}

function zip(files: Record<string, string | Uint8Array>, flags = 0): Buffer {
	const [bodies, directory]: Buffer[][] = [[], []];
	let at = 0;
	for (const [name, content] of Object.entries(files)) {
		const raw = Buffer.from(content);
		const packed = deflateRawSync(raw);
		const head = Buffer.alloc(30);
		head.writeUInt32LE(0x04034b50, 0);
		head.writeUInt16LE(8, 8);
		head.writeUInt16LE(name.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(flags, 8);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(crc32(raw), 16);
		central.writeUInt32LE(packed.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(at, 42);
		bodies!.push(head, Buffer.from(name), packed);
		directory!.push(central, Buffer.from(name));
		at += 30 + name.length + packed.length;
	}
	const listed = Buffer.concat(directory!);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(Object.keys(files).length, 10);
	end.writeUInt32LE(listed.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...bodies!, listed, end]);
}

const shapefile = async (prefix = '') => Object.fromEntries(await Promise.all(['shp', 'dbf', 'prj'].map(async (type) => [`${prefix}campus.${type}`, await readFile(join(FIXTURES, `campus.${type}`))] as const)));

describe('zip', () => {
	it('reads the one map file in it, whatever the folder and what a Mac adds', async () => {
		const plain = (await readMapFile(join(FIXTURES, 'campus.shp'))) as MapData;
		const data = await read('download.zip', zip({ ...(await shapefile('data/')), '__MACOSX/data/._campus.shp': 'x', 'data/readme.txt': 'hello' }));
		assert.deepEqual(data.features, plain.features);
		assert.equal(data.convertedFrom, plain.convertedFrom);
		assert.match(data.unpackedFrom!, /campus\.shp$/);
		assert.equal((await read('kml.zip', zip({ 'map.kml': KML }))).features.length, 4);
	});
	it('says why an archive is of no use', async () => {
		await fails(read('two.zip', zip({ 'a.kml': KML, 'b.kml': KML })), /2 map files \(a\.kml, b\.kml\); unpack it first/);
		await fails(read('none.zip', zip({ 'readme.txt': 'hello' })), /no map file/);
		await fails(read('locked.zip', zip({ 'a.kml': KML }, 1)), /password/);
		await fails(read('page.zip', '<html>Sign in</html>'), /not a zip/);
		const { 'campus.dbf': _, ...rest } = await shapefile();
		await fails(read('part.zip', zip(rest)), /campus\.dbf is missing/);
	});
});

describe('KML', () => {
	it('reads placemarks with their folder and extended data', async () => {
		const { features } = await read('map.kml', KML);
		assert.deepEqual(features[0]!.properties, { name: 'A & B', folder: 'North campus', code: '07', use: 'lab', id: 'p1', row: '1' });
		// The ring was not closed.
		assert.deepEqual(features[0]!.geometry, { type: 'Polygon', coordinates: [[[10, 45], [10.001, 45], [10.001, 45.001], [10, 45.001], [10, 45]]] });
		assert.deepEqual(features.map((f) => [f.properties!.name, f.geometry.type]), [['A & B', 'Polygon'], ['Hall <1>', 'MultiPolygon'], ['Hall <1>', 'Point'], ['Main', 'LineString']]);
	});

	it('reads KMZ, and other encodings and prefixes', async () => {
		assert.deepEqual((await read('map.kmz', kmz('doc.kml', KML))).features, (await read('map.kml', KML)).features);
		const gb = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="GB2312"?><k:kml xmlns:k="x"><k:Placemark><k:name>'), Buffer.from([0xc2, 0xa5]), Buffer.from('</k:name></k:Placemark></k:kml>')]);
		assert.equal((await read('gb.kml', gb)).features[0]!.properties!.name, '楼');
	});

	it('keeps the whole chain of folders when there is more than one', async () => {
		const nested = (KML.replace('<Folder><name>North campus</name>', '<Folder><name>Areas</name><Folder><name>North campus</name>')).replace('</Folder><Folder><name>Paths', '</Folder></Folder><Folder><name>Paths');
		const { features } = await read('nested.kml', nested);
		assert.deepEqual([features[0]!.properties!.folder, features[0]!.properties!.folderPath], ['North campus', 'Areas / North campus']);
		assert.equal(features.at(-1)!.properties!.folderPath, undefined);
	});

	it('explains files without data', async () => {
		await fails(read('link.kml', '<kml><Document><NetworkLink><Link><href>https://example.org</href></Link></NetworkLink></Document></kml>'), /only links/);
		await fails(read('cut.kml', KML.slice(0, 700)), /damaged/);
		await fails(read('page.kml', '<html><body>Sign in</body></html>'), /not a KML file/);
		await fails(read('no.kmz', 'nothing'), /not a zip/);
	});
});

describe('CSV', () => {
	it('makes points of the coordinate columns and keeps values as text', async () => {
		const { features } = await read('doors.csv', '\ufeffname,Lat,Lng,no\r\n"Main, ""old"" door",45.1,10.5,007\r\n\r\nSide,,,8\r\n');
		assert.deepEqual(features, [
			{ type: 'Feature', properties: { name: 'Main, "old" door', Lat: '45.1', Lng: '10.5', no: '007', row: '1' }, geometry: { type: 'Point', coordinates: [10.5, 45.1] } },
			{ type: 'Feature', properties: { name: 'Side', Lat: '', Lng: '', no: '8', row: '2' }, geometry: null }
		]);
	});

	it('reads semicolons with decimal commas, tabs, and the GBK that Excel writes', async () => {
		assert.deepEqual((await read('a.csv', 'x;y\n10,5;45,25\n')).features[0]!.geometry, { type: 'Point', coordinates: [10.5, 45.25] });
		const header = Buffer.from([0xc3, 0xfb, 0xb3, 0xc6, 0x09, 0xbe, 0xad, 0xb6, 0xc8, 0x09, 0xce, 0xb3, 0xb6, 0xc8, 0x0a]); // 名称 经度 纬度
		const [door] = (await read('b.tsv', Buffer.concat([header, Buffer.from('E\t116.3\t39.9')]))).features;
		assert.deepEqual([door!.properties!.名称, door!.geometry], ['E', { type: 'Point', coordinates: [116.3, 39.9] }]);
	});

	it('reads WKT', async () => {
		const { features } = await read('w.csv', 'WKT,name\n"POLYGON ((10 45, 10.001 45, 10.001 45.001, 10 45))",A\n');
		assert.deepEqual(features[0], { type: 'Feature', properties: { name: 'A', row: '1' }, geometry: { type: 'Polygon', coordinates: [[[10, 45], [10.001, 45], [10.001, 45.001], [10, 45]]] } });
		assert.deepEqual(parseWkt('SRID=4326;LINESTRING Z (1 2 3, -4.5 .5 6)'), { type: 'LineString', coordinates: [[1, 2], [-4.5, 0.5]] });
		assert.deepEqual(parseWkt('MULTIPOINT ((1 2), (3 4))'), { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] });
		assert.deepEqual(parseWkt('MultiPolygon(((0 0,1 0,1 1,0 0)))'), { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] });
		for (const text of ['POINT EMPTY', 'POINT (1)', 'hello', 'POLYGON ((1 2, 3 4)']) assert.equal(parseWkt(text), null, text);
	});

	it('takes a table without coordinates for a lookup only', async () => {
		await writeFile(join(dir, 'names.csv'), 'code,title\n01,Library\n');
		await fails(readMapFile(join(dir, 'names.csv')), /no coordinates/);
		assert.deepEqual(((await readDataFile(join(dir, 'names.csv'))) as MapData).features[0]!.properties, { code: '01', title: 'Library', row: '1' });
	});
});

describe('create from other formats', () => {
	const create = (folder: string) =>
		new Promise<{ code: number; stdout: string }>((done) => {
			execFile(process.execPath, [fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url)), 'create', folder, '--no-build', '--lang', 'en'], { cwd: dir }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout: stdout + stderr }));
		});
	const config = async (folder: string) => JSON.parse(await readFile(join(dir, folder, 'campus-map.config.json'), 'utf8'));

	it('plans routes from one KML with a folder per kind', async () => {
		await mkdir(join(dir, 'kml'));
		await writeFile(join(dir, 'kml/campus.kml'), KML.replace('<Point><coordinates>10.01,45</coordinates></Point>', ''));
		const { code, stdout } = await create('kml');
		assert.equal(code, 0, stdout);
		assert.match(stdout, /Navigation: 2 of 2 buildings connect/);
		const { inputs, routing } = await config('kml');
		assert.deepEqual(inputs.buildings, [{ file: 'campus.kml', where: { folder: 'North campus' } }]);
		assert.deepEqual(routing.outdoor, { source: 'geojson', file: 'campus.kml', where: { folder: 'Paths' } });
	});

	it('takes an archive as it is, and not twice when it is also unpacked', async () => {
		const files = await shapefile();
		await mkdir(join(dir, 'zip'));
		await writeFile(join(dir, 'zip/download.zip'), zip(files));
		const first = await create('zip');
		assert.equal(first.code, 0, first.stdout);
		assert.deepEqual((await config('zip')).inputs.buildings, [{ file: 'download.zip' }]);
		// The one in the config stays in use.
		for (const [name, content] of Object.entries(files)) await writeFile(join(dir, 'zip', name), content);
		const second = await create('zip');
		assert.equal(second.code, 0, second.stdout);
		assert.match(second.stdout, /- campus\.shp: not used \(the same data as download\.zip\)/);
		await rm(join(dir, 'zip/campus-map.config.json'));
		const fresh = await create('zip');
		assert.match(fresh.stdout, /- download\.zip: not used \(the same data as campus\.shp\)/);
		assert.deepEqual((await config('zip')).inputs.buildings, [{ file: 'campus.shp' }]);
	});

	it('puts a Shapefile on the map and skips what it cannot use', async () => {
		await mkdir(join(dir, 'shp'));
		for (const type of ['shp', 'dbf', 'prj']) await copyFile(join(FIXTURES, `campus.${type}`), join(dir, 'shp', `campus.${type}`));
		await writeFile(join(dir, 'shp/rooms.csv'), 'room,seats\n1,20\n');
		await writeFile(join(dir, 'shp/list.xlsx'), '');
		const { code, stdout } = await create('shp');
		assert.equal(code, 0, stdout);
		assert.match(stdout, /\+ campus\.shp: buildings, 2 features/);
		assert.match(stdout, /- rooms\.csv: not used \(the table has no coordinates/);
		assert.match(stdout, /- list\.xlsx: not used \(an Excel table; save it as CSV/);
		const { features } = JSON.parse(await readFile(join(dir, 'shp/out/data/display/buildings.geojson'), 'utf8'));
		assert.deepEqual([features[0].properties.buildingId, features[0].properties.buildingName], ['01', 'Library']);
	});
});
