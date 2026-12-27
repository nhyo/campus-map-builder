// The fetch adapters against a local HTTP server that plays ArcGIS, ArcGIS Online and
// Overpass: paging, error answers, retries, the snapshot formats and index.json.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fetchArcgisLayer } from '../../src/fetch/arcgis.ts';
import { requestJson } from '../../src/fetch/http.ts';
import { ConfigError, loadConfig, loadConfigStructure } from '../../src/config/load.ts';
import { buildingsFromOverpass, buildingsQuery } from '../../src/fetch/osm-buildings.ts';
import { polygonsOf } from '../../src/fetch/osm-geometry.ts';
import { areaFilters, overpassQuery, requestOverpass, snapshotFromOverpass } from '../../src/fetch/overpass.ts';
import { runFetch } from '../../src/fetch/run.ts';
import { sketchFeatures, webMercatorToWgs84 } from '../../src/fetch/webmap.ts';

type Handler = (req: IncomingMessage, body: string) => { status?: number; json?: unknown; text?: string };
let server: Server;
let base: string;
let handler: Handler = () => ({ status: 404 });
const calls: { url: string; body: string }[] = [];
let dir: string;

before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-fetch-'));
	server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			calls.push({ url: req.url!, body });
			const answer = handler(req, body);
			res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
			res.end(answer.text ?? JSON.stringify(answer.json ?? {}));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address() as { port: number };
	base = `http://127.0.0.1:${address.port}`;
});
after(async () => {
	await new Promise((resolve) => server.close(resolve));
	await rm(dir, { recursive: true, force: true });
});

const fast = { backoffMs: 1, timeoutMs: 5000 };
const point = (id: number, x: number, y: number, props: Record<string, unknown> = {}) => ({
	type: 'Feature',
	id,
	geometry: { type: 'Point', coordinates: [x, y] },
	properties: { OBJECTID: id, ...props }
});

/** An ArcGIS layer with `total` features served `pageSize` at a time. */
function arcgisLayer(total: number, pageSize: number, extraMeta: Record<string, unknown> = {}): Handler {
	return (req, body) => {
		if (req.url!.endsWith('?f=json')) {
			return {
				json: {
					name: 'Test Points',
					geometryType: 'esriGeometryPoint',
					maxRecordCount: pageSize,
					editingInfo: { dataLastEditDate: Date.UTC(2026, 0, 2), schemaLastEditDate: Date.UTC(2025, 5, 1) },
					fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID' }, { name: 'KIND', type: 'esriFieldTypeString', domain: { codedValues: [{ name: 'A' }, { name: 'B' }] } }],
					...extraMeta
				}
			};
		}
		const params = new URLSearchParams(body);
		if (params.get('returnCountOnly')) return { json: { count: total } };
		const offset = Number(params.get('resultOffset'));
		const features = Array.from({ length: Math.max(0, Math.min(pageSize, total - offset)) }, (_, i) => point(offset + i + 1, 151.2 + i * 1e-4, -33.9));
		return { json: { type: 'FeatureCollection', features, ...(offset + pageSize < total ? { exceededTransferLimit: true } : {}) } };
	};
}

describe('ArcGIS FeatureServer', () => {
	it('reads every page in WGS 84, ordered by OBJECTID, with the layer description', async () => {
		handler = arcgisLayer(5, 2);
		calls.length = 0;
		const { meta, collection } = await fetchArcgisLayer(`${base}/rest/services`, { name: 'POINTS', service: 'Points', layer: 3, where: "KIND = 'A'", outFields: 'OBJECTID,KIND' }, fast);
		assert.deepEqual(collection.features.map((f) => f.properties!.OBJECTID), [1, 2, 3, 4, 5]);
		const queries = calls.filter((c) => c.url.endsWith('/query')).map((c) => new URLSearchParams(c.body)).filter((q) => !q.has('returnCountOnly'));
		assert.deepEqual(queries.map((q) => q.get('resultOffset')), ['0', '2', '4']);
		assert.ok(queries.every((q) => q.get('outSR') === '4326' && q.get('orderByFields') === 'OBJECTID' && q.get('f') === 'geojson'));
		assert.equal(queries[0]!.get('where'), "KIND = 'A'");
		assert.equal(queries[0]!.get('outFields'), 'OBJECTID,KIND');
		assert.equal(calls[0]!.url, '/rest/services/Points/FeatureServer/3?f=json');
		assert.deepEqual(
			{ ...meta, fields: undefined },
			{
				name: 'POINTS',
				title: 'Test Points',
				url: `${base}/rest/services/Points/FeatureServer/3`,
				geometryType: 'esriGeometryPoint',
				where: "KIND = 'A'",
				outFields: 'OBJECTID,KIND',
				featureCount: 5,
				dataLastEditDate: '2026-01-02T00:00:00.000Z',
				schemaLastEditDate: '2025-06-01T00:00:00.000Z',
				fields: undefined
			}
		);
		assert.deepEqual(meta.fields[1], { name: 'KIND', type: 'esriFieldTypeString', codedValues: ['A', 'B'] });
	});

	it('reports an error the service puts in an HTTP 200 answer, without retrying', async () => {
		calls.length = 0;
		handler = () => ({ json: { error: { code: 400, message: 'Invalid query', details: ["'KIND' not found"] } } });
		await assert.rejects(fetchArcgisLayer(`${base}/rest/services`, { name: 'BAD', service: 'Bad', layer: 0 }, fast), /BAD: .*reported an error: 400 Invalid query \('KIND' not found\)/);
		assert.equal(calls.length, 1);
	});

	it('retries a temporary error in an HTTP 200 answer', async () => {
		let n = 0;
		const layer = arcgisLayer(1, 10);
		handler = (req, body) => (++n === 1 ? { json: { error: { code: 503, message: 'Service busy' } } } : layer(req, body));
		assert.equal((await fetchArcgisLayer(base, { name: 'BUSY', service: 'Busy', layer: 0 }, fast)).meta.featureCount, 1);
	});

	it('orders by the id field of the layer', async () => {
		for (const meta of [{ objectIdField: 'FID' }, { fields: [{ name: 'FID', type: 'esriFieldTypeOID' }] }]) {
			handler = arcgisLayer(3, 2, meta);
			calls.length = 0;
			await fetchArcgisLayer(base, { name: 'FID', service: 'Fid', layer: 0 }, fast);
			assert.deepEqual(calls.map((c) => new URLSearchParams(c.body).get('orderByFields')).filter(Boolean), ['FID', 'FID']);
		}
	});

	it('reads on after short pages and pages without the "more" flag', async () => {
		handler = (req, body) => {
			const params = new URLSearchParams(body);
			if (!params.has('resultOffset')) return arcgisLayer(5, 4)(req, body);
			const offset = Number(params.get('resultOffset'));
			return { json: { features: [1, 2].map((i) => point(offset + i, 0, 0)).filter((f) => f.id <= 5) } };
		};
		const { collection } = await fetchArcgisLayer(base, { name: 'SHORT', service: 'Short', layer: 0 }, fast);
		assert.deepEqual(collection.features.map((f) => f.id), [1, 2, 3, 4, 5]);
	});

	it('refuses an incomplete download and repeated pages', async () => {
		const answer = (features: (offset: number) => unknown[]): Handler => (req, body) => {
			const params = new URLSearchParams(body);
			return params.has('resultOffset') ? { json: { features: features(Number(params.get('resultOffset'))) } } : arcgisLayer(4, 2)(req, body);
		};
		handler = answer((offset) => (offset ? [] : [point(1, 0, 0), point(2, 0, 0)]));
		await assert.rejects(fetchArcgisLayer(base, { name: 'CUT', service: 'Cut', layer: 0 }, fast), /has 4 features but 2 arrived/);
		handler = answer(() => [point(1, 0, 0), point(2, 0, 0)]);
		await assert.rejects(fetchArcgisLayer(base, { name: 'SAME', service: 'Same', layer: 0 }, fast), /4 arrived, 2 of them repeated/);
	});
});

describe('HTTP', () => {
	it('retries an answer that breaks off, and names the source when it gives up', async () => {
		let n = 0;
		let broken = 1;
		const cut = createServer((_req, res) => {
			if (++n > broken) return void res.end('{"ok":true}');
			res.writeHead(200, { 'content-length': '1000' });
			res.write('{"ok":', () => res.destroy());
		});
		await new Promise<void>((resolve) => cut.listen(0, '127.0.0.1', resolve));
		const url = `http://127.0.0.1:${(cut.address() as { port: number }).port}/`;
		assert.deepEqual(await requestJson(url, { label: 'CUT', method: 'GET' }, fast), { ok: true });
		broken = Infinity;
		await assert.rejects(requestJson(url, { label: 'CUT', method: 'GET' }, { ...fast, retries: 1 }), /CUT: .*failed .*gave up after 2 tries/);
		cut.closeAllConnections();
		await new Promise((resolve) => cut.close(resolve));
	});

	it('retries HTTP 503 and network-level failures, then succeeds', async () => {
		let n = 0;
		handler = () => (++n < 3 ? { status: 503 } : { json: { ok: true } });
		const retries: string[] = [];
		const json = await requestJson(`${base}/x`, { label: 'X', method: 'GET' }, { ...fast, onRetry: (info) => retries.push(`${info.attempt}:${info.waitMs}`) });
		assert.deepEqual(json, { ok: true });
		assert.deepEqual(retries, ['1:1', '2:2']);
	});

	it('gives up after the last try and says how often it tried', async () => {
		handler = () => ({ status: 502 });
		await assert.rejects(requestJson(`${base}/y`, { label: 'Y', method: 'GET' }, { ...fast, retries: 2 }), /Y: .*answered HTTP 502 \(gave up after 3 tries\)/);
	});

	it('does not retry HTTP 404 or an answer that is not JSON', async () => {
		calls.length = 0;
		handler = () => ({ status: 404 });
		await assert.rejects(requestJson(`${base}/z`, { label: 'Z', method: 'GET' }, fast), /answered HTTP 404$/);
		handler = () => ({ text: '<html>maintenance</html>' });
		await assert.rejects(requestJson(`${base}/z`, { label: 'Z', method: 'GET' }, fast), /did not answer with JSON/);
		assert.equal(calls.length, 2);
	});

	it('times out a request that does not answer', async () => {
		const slow = createServer(() => undefined); // never answers
		await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
		const port = (slow.address() as { port: number }).port;
		await assert.rejects(requestJson(`http://127.0.0.1:${port}/`, { label: 'SLOW', method: 'GET' }, { retries: 0, timeoutMs: 100 }), /no answer within 0.1 s/);
		slow.closeAllConnections();
		await new Promise((resolve) => slow.close(resolve));
	});
});

describe('web map sketches', () => {
	it('converts Web Mercator to WGS 84', () => {
		assert.deepEqual(webMercatorToWgs84([0, 0]), [0, 0]);
		const [lng, lat] = webMercatorToWgs84([-10_382_000, 5_618_000]);
		assert.deepEqual([lng, lat], [-93.263092797, 44.977626983]);
	});

	it('takes the rectangles of matching layers with the text of their labels', () => {
		const features = sketchFeatures(
			{
				operationalLayers: [
					{
						title: 'Morrill Closure',
						featureCollection: {
							layers: [
								{ featureSet: { features: [{ attributes: { title: 'Morrill Rectangle' }, geometry: { rings: [[[0, 0], [10, 0], [10, 10], [0, 0]]] } }] } },
								{ featureSet: { features: [{ attributes: { title: 'Morrill Text' }, symbol: { text: 'Closed  for\nrepairs' } }] } }
							]
						}
					},
					{ title: 'Old closure', visibility: false, featureCollection: { layers: [] } },
					{ title: 'Basemap labels', featureCollection: { layers: [] } }
				]
			},
			'closure'
		);
		assert.equal(features.length, 1);
		assert.deepEqual(features[0]!.properties, { webMapLayer: 'Morrill Closure', title: 'Morrill Rectangle', label: 'Morrill', text: 'Closed for repairs' });
	});
});

describe('Overpass', () => {
	it('retries when the server ran out of time, not when the query is wrong', async () => {
		const spec = { endpoint: `${base}/overpass` };
		let n = 0;
		handler = () => ({ json: { elements: [], ...(++n === 1 ? { remark: 'runtime error: Query timed out in "query" at line 3 after 181 seconds.' } : {}) } });
		assert.deepEqual((await requestOverpass(spec, 'q', fast)).elements, []);
		n = 0;
		handler = () => (n++, { json: { elements: [], remark: 'runtime error: Query run out of memory' } });
		await assert.rejects(requestOverpass(spec, 'q', fast), /out of memory/);
		assert.equal(n, 1);
	});

	it('writes the area as a box or a polygon', () => {
		assert.equal(areaFilters({ bbox: [-33.91, 151.19, -33.89, 151.21] })[0], '(-33.91,151.19,-33.89,151.21)');
		assert.equal(areaFilters({ polygon: [[-33.9, 151.2], [-33.91, 151.21], [-33.89, 151.22]] })[0], '(poly:"-33.9 151.2 -33.91 151.21 -33.89 151.22")');
		const query = overpassQuery({ area: { bbox: [1, 2, 3, 4] }, excludeHighway: ['motorway'], nodes: ['entrance', 'door'] }, areaFilters({ bbox: [1, 2, 3, 4] }));
		assert.match(query, /way\["highway"\]\["highway"!~"\^\(motorway\)\$"\]\(1,2,3,4\);/);
		assert.match(query, /node\["entrance"\]\(1,2,3,4\);\n {2}node\["door"\]\(1,2,3,4\);/);
	});

	it('keeps only the listed tags and the nodes that are used', () => {
		const snapshot = snapshotFromOverpass(
			{
				osm3s: { timestamp_osm_base: '2026-01-01T00:00:00Z' },
				elements: [
					{ type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'footway', surface: 'paved', name: 'Main Walk' } },
					{ type: 'node', id: 1, lat: -33.9, lon: 151.2 },
					{ type: 'node', id: 2, lat: -33.9001, lon: 151.2001 },
					{ type: 'node', id: 3, lat: -33.9002, lon: 151.2002, tags: { entrance: 'main', wheelchair: 'yes', colour: 'red' } },
					{ type: 'node', id: 4, lat: -33.95, lon: 151.25 }
				]
			},
			{ area: { bbox: [-33.91, 151.19, -33.89, 151.21] } },
			{ bbox: [-33.91, 151.19, -33.89, 151.21] },
			'2026-01-02T00:00:00.000Z'
		);
		assert.deepEqual(snapshot.ways, [{ id: 10, nodes: [1, 2], tags: { highway: 'footway', name: 'Main Walk' } }]);
		assert.deepEqual(snapshot.entrances, [{ id: 3, entrance: 'main', wheelchair: 'yes' }]);
		assert.deepEqual(Object.keys(snapshot.nodes), ['1', '2', '3']);
		assert.deepEqual(snapshot.bbox, [-33.91, 151.19, -33.89, 151.21]);
		assert.equal(snapshot.osmBase, '2026-01-01T00:00:00Z');
		assert.match(snapshot.license, /ODbL/);
	});
});

describe('Overpass building outlines', () => {
	/** Points of a square with its lower left corner at x, y. */
	const square = (x: number, y: number, size: number) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]].map(([lon, lat]) => ({ lat: lat!, lon: lon! }));
	const area = { bbox: [0, 0, 10, 10] as [number, number, number, number] };
	const build = (elements: any[]) => buildingsFromOverpass({ elements }, {}, area, '2026-01-02T00:00:00.000Z');
	const way = (id: number, geometry: unknown, tags: Record<string, string> = { building: 'yes' }) => ({ type: 'way', id, geometry, tags });

	it('asks for ways and relations in every part of the area', () => {
		const query = buildingsQuery(['(1,2,3,4)', '(5,6,7,8)']);
		assert.equal(query.match(/way\["building"\]/g)!.length, 2);
		assert.match(query, /relation\["building"\]\["building"!="no"\]\(5,6,7,8\);/);
		assert.match(query, /out body geom;$/);
	});

	it('keeps all tags, adds osmId and keeps buildings that are mostly inside', () => {
		const { features, source } = build([way(1, square(1, 1, 2), { building: 'school', name: 'A' }), way(2, square(9, 4, 4)), way(3, [...square(8, 4, 1).slice(0, 4), { lat: 5, lon: 12 }, { lat: 4, lon: 8 }])]);
		assert.deepEqual(features.map((f) => f.id), ['way/1', 'way/3'], 'way/2 only touches the area');
		assert.deepEqual(features[0]!.properties, { building: 'school', name: 'A', osmId: 'way/1' });
		assert.match(source.license, /ODbL/);
	});

	it('joins split rings, puts holes in their polygon and does not repeat the outline way', () => {
		const ring = square(1, 1, 6);
		const { features } = build([
			{ type: 'relation', id: 9, tags: { type: 'multipolygon', building: 'yes' }, members: [
				{ type: 'way', ref: 1, role: 'outer', geometry: ring.slice(0, 3) },
				{ type: 'way', ref: 2, role: 'outer', geometry: ring.slice(2).reverse() },
				{ type: 'way', ref: 3, role: 'inner', geometry: square(3, 3, 1) }
			] },
			way(1, ring.slice(0, 3)),
			way(3, square(3, 3, 1))
		]);
		assert.deepEqual(features.map((f) => [f.id, f.geometry.type, f.geometry.coordinates.length]), [['relation/9', 'Polygon', 2], ['way/3', 'Polygon', 1]]);
		const outer = (f: (typeof features)[number]) => f.geometry.coordinates[0] as [number, number][];
		assert.deepEqual(outer(features[0]!)[0], outer(features[0]!).at(-1));
		assert.equal(outer(features[0]!).length, 5);
	});

	it('writes separate outer rings as a MultiPolygon', () => {
		const { features } = build([{ type: 'relation', id: 9, tags: { type: 'multipolygon', building: 'yes' }, members: [{ type: 'way', ref: 1, role: 'outer', geometry: square(1, 1, 1) }, { type: 'way', ref: 2, role: 'outer', geometry: square(5, 5, 1) }] }]);
		assert.equal(features[0]!.geometry.type, 'MultiPolygon');
	});

	it('reports outlines that are not closed instead of repairing them', () => {
		const { features, source } = build([way(1, square(1, 1, 2).slice(0, 4))]);
		assert.deepEqual([features.length, source.skipped], [0, ['way/1']]);
	});

	it('uses the outline of an OSM element as the area, one filter per part', () => {
		const outline = polygonsOf({ type: 'relation', id: 5, members: [{ type: 'way', ref: 1, role: 'outer', geometry: square(0, 0, 1) }, { type: 'way', ref: 2, role: 'outer', geometry: square(4, 4, 1) }] })!;
		const filters = areaFilters({ osm: 'relation/5', outline });
		assert.equal(filters.length, 2);
		assert.match(filters[0]!, /^\(poly:"0 1 1 1 1 0 0 0"\)$/);
	});
});

describe('fetch into a folder', () => {
	it('accepts a config that has no data files yet', async () => {
		const path = join(dir, 'new.config.json');
		await writeFile(path, JSON.stringify({ network: { name: 'New' }, inputs: {}, fetch: { overpass: { area: { osm: 'way/1' }, buildings: true } } }));
		assert.equal((await loadConfigStructure(path)).config.fetch?.overpass?.buildings, true);
		await assert.rejects(loadConfig(path), ConfigError);
		await writeFile(path, JSON.stringify({ network: { name: 'New' }, inputs: {}, fetch: { overpass: { area: { osm: 'node/1' } } } }));
		await assert.rejects(loadConfigStructure(path), ConfigError, 'the structure is still checked');
	});
	it('downloads the campus outline once, then ways and buildings', async () => {
		const corner = (lat: number, lon: number) => ({ lat, lon });
		const campus = [corner(0, 0), corner(0, 1), corner(1, 1), corner(1, 0), corner(0, 0)];
		const house = [corner(0.4, 0.4), corner(0.4, 0.5), corner(0.5, 0.5), corner(0.4, 0.4)];
		handler = (_req, body) => {
			const query = new URLSearchParams(body).get('data')!;
			if (query.includes('relation(5)')) return { json: { elements: [{ type: 'relation', id: 5, members: [{ type: 'way', ref: 1, role: 'outer', geometry: campus }] }] } };
			if (query.includes('"building"')) return { json: { elements: [{ type: 'way', id: 7, geometry: house, tags: { building: 'yes' } }] } };
			return { json: { elements: [] } };
		};
		const out = join(dir, 'campus');
		const config = { overpass: { endpoint: `${base}/overpass`, area: { osm: 'relation/5' }, buildings: true } };
		calls.length = 0;
		const result = await runFetch(config, out, { http: fast });
		assert.deepEqual([result.failed, result.fetched.map((f) => [f.name, f.count]), calls.length], [[], [['osm', 0], ['osm-buildings', 1]], 3]);
		const snapshot = JSON.parse(await readFile(join(out, 'osm', 'ways.json'), 'utf8'));
		assert.deepEqual([snapshot.area, snapshot.bbox], ['relation/5', [0, 0, 1, 1]]);
		const buildings = JSON.parse(await readFile(join(out, 'osm', 'buildings.geojson'), 'utf8'));
		assert.equal(buildings.features[0].properties.osmId, 'way/7');

		const missing = await runFetch({ overpass: { ...config.overpass, area: { osm: 'way/404' } } }, out, { only: ['osm-buildings'], http: fast });
		assert.match(missing.failed[0]!.error, /has no way\/404/);
	});

	it('writes raw snapshots and index.json in the layout of umn-campus-map data/sources', async () => {
		handler = (req, body) => {
			if (req.url!.startsWith('/rest/')) return arcgisLayer(3, 2)(req, body);
			if (req.url!.endsWith('/data?f=json')) return { json: { operationalLayers: [] } };
			if (req.url!.includes('/items/')) return { json: { title: 'Test Web Map', modified: Date.UTC(2026, 1, 3) } };
			if (req.url === '/overpass') return { json: { elements: [{ type: 'way', id: 1, nodes: [1, 2], tags: { highway: 'path' } }, { type: 'node', id: 1, lat: 1, lon: 2 }, { type: 'node', id: 2, lat: 1.001, lon: 2 }] } };
			return { status: 404 };
		};
		const out = join(dir, 'sources');
		const config = {
			arcgis: { baseUrl: `${base}/rest/services`, layers: [{ name: 'A', service: 'A', layer: 0 }, { name: 'B', service: 'B', layer: 1, where: 'X = 1' }], index: { webMap: 'https://example.invalid/map' } },
			webMapSketches: [{ name: 'CLOSURES', item: 'abc', titleMatches: 'closure', portal: base }],
			overpass: { endpoint: `${base}/overpass`, area: { bbox: [0, 1, 2, 3] as [number, number, number, number] } }
		};
		const result = await runFetch(config, out, { now: '2026-03-01T00:00:00.000Z', http: fast });
		assert.deepEqual(result.failed, []);
		assert.deepEqual(result.fetched.map((f) => [f.name, f.count]), [['A', 3], ['B', 3], ['CLOSURES', 0], ['osm', 1]]);
		const index = JSON.parse(await readFile(join(out, 'arcgis', 'index.json'), 'utf8'));
		assert.equal(index.retrievedAt, '2026-03-01T00:00:00.000Z');
		assert.equal(index.webMap, 'https://example.invalid/map');
		assert.deepEqual(index.layers.map((l: any) => [l.name, l.featureCount, l.where]), [['A', 3, '1=1'], ['B', 3, 'X = 1'], ['CLOSURES', 0, undefined]]);
		assert.equal(index.layers[2].webMapModified, '2026-02-03T00:00:00.000Z');
		const a = JSON.parse(await readFile(join(out, 'arcgis', 'A.geojson'), 'utf8'));
		assert.equal(a.features.length, 3);
		const osm = JSON.parse(await readFile(join(out, 'osm', 'ways.json'), 'utf8'));
		assert.equal(osm.ways.length, 1);

		// --only: B again (now failing), A refetched; index keeps B's old entry, A gets retrievedAt.
		handler = (req, body) => (req.url!.includes('/B/') ? { status: 500 } : arcgisLayer(4, 10)(req, body));
		const again = await runFetch(config, out, { only: ['A', 'B'], now: '2026-04-01T00:00:00.000Z', http: { ...fast, retries: 1 } });
		assert.deepEqual(again.fetched.map((f) => [f.name, f.count]), [['A', 4]]);
		assert.equal(again.failed.length, 1);
		assert.match(again.failed[0]!.error, /B: .*HTTP 500 \(gave up after 2 tries\)/);
		const merged = JSON.parse(await readFile(join(out, 'arcgis', 'index.json'), 'utf8'));
		assert.equal(merged.retrievedAt, '2026-03-01T00:00:00.000Z');
		assert.deepEqual(merged.layers.map((l: any) => [l.name, l.featureCount, l.retrievedAt]), [['A', 4, '2026-04-01T00:00:00.000Z'], ['B', 3, undefined], ['CLOSURES', 0, undefined]]);
		const b = JSON.parse(await readFile(join(out, 'arcgis', 'B.geojson'), 'utf8'));
		assert.equal(b.features.length, 3, 'a failed download leaves the old file');
	});

	it('keeps the old file and index entry of a source that fails or comes back empty', async () => {
		const out = join(dir, 'kept');
		const layers = ['A', 'B', 'C'].map((name) => ({ name, service: name, layer: 0 }));
		const config = { arcgis: { baseUrl: base, layers }, overpass: { endpoint: `${base}/overpass`, area: { bbox: [0, 1, 2, 3] as [number, number, number, number] } } };
		const ways = [{ type: 'way', id: 1, nodes: [], tags: { highway: 'path' } }];
		handler = (req, body) => (req.url === '/overpass' ? { json: { elements: ways } } : arcgisLayer(3, 10)(req, body));
		await runFetch(config, out, { now: '2026-03-01T00:00:00.000Z', http: fast });
		handler = (req, body) => {
			if (req.url === '/overpass') return { json: { elements: [] } };
			if (req.url!.startsWith('/B/')) return { status: 404 };
			return arcgisLayer(req.url!.startsWith('/C/') ? 0 : 4, 10)(req, body);
		};
		const again = await runFetch(config, out, { now: '2026-04-01T00:00:00.000Z', http: fast });
		assert.deepEqual([again.fetched.map((f) => f.name), again.failed.map((f) => f.name)], [['A'], ['B', 'C', 'osm']]);
		assert.match(again.failed[1]!.error, /no features, but the snapshot has 3; the snapshot was kept/);
		const read = async (...path: string[]) => JSON.parse(await readFile(join(out, ...path), 'utf8'));
		assert.deepEqual([(await read('arcgis', 'B.geojson')).features.length, (await read('arcgis', 'C.geojson')).features.length, (await read('osm', 'ways.json')).ways.length], [3, 3, 1]);
		const index = await read('arcgis', 'index.json');
		assert.equal(index.retrievedAt, '2026-04-01T00:00:00.000Z');
		const march = '2026-03-01T00:00:00.000Z';
		assert.deepEqual(index.layers.map((l: any) => [l.name, l.featureCount, l.retrievedAt]), [['A', 4, undefined], ['B', 3, march], ['C', 3, march]]);

		await writeFile(join(out, 'arcgis', 'index.json'), '{');
		await assert.rejects(runFetch(config, out, { only: ['A'], http: fast }), /index\.json cannot be read .*without --only/);
	});

	it('lets web map sketches become empty', async () => {
		const out = join(dir, 'sketches');
		const config = { webMapSketches: [{ name: 'CLOSURES', item: 'abc', titleMatches: 'closure', portal: base }] };
		const sketch = { title: 'Closure', featureCollection: { layers: [{ featureSet: { features: [{ geometry: { rings: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] } }] } };
		const counts: number[] = [];
		for (const operationalLayers of [[sketch], []]) {
			handler = () => ({ json: { operationalLayers } });
			counts.push((await runFetch(config, out, { http: fast })).fetched[0]!.count);
		}
		assert.deepEqual(counts, [1, 0]);
	});

	it('refuses names the config does not list', async () => {
		await mkdir(join(dir, 'x'), { recursive: true });
		await writeFile(join(dir, 'x', 'keep'), '');
		await assert.rejects(runFetch({ arcgis: { baseUrl: base, layers: [{ name: 'A', service: 'A', layer: 0 }] } }, join(dir, 'x'), { only: ['Z'] }), /unknown source\(s\) Z/);
	});
});
