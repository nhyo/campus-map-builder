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
import { areaFilter, overpassQuery, snapshotFromOverpass } from '../../src/fetch/overpass.ts';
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
		const queries = calls.filter((c) => c.url.endsWith('/query')).map((c) => new URLSearchParams(c.body));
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
});

describe('HTTP', () => {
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
	it('writes the area as a box or a polygon', () => {
		assert.equal(areaFilter({ bbox: [-33.91, 151.19, -33.89, 151.21] }), '(-33.91,151.19,-33.89,151.21)');
		assert.equal(areaFilter({ polygon: [[-33.9, 151.2], [-33.91, 151.21], [-33.89, 151.22]] }), '(poly:"-33.9 151.2 -33.91 151.21 -33.89 151.22")');
		const query = overpassQuery({ area: { bbox: [1, 2, 3, 4] }, excludeHighway: ['motorway'], nodes: ['entrance', 'door'] });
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

describe('fetch into a folder', () => {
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

	it('refuses names the config does not list', async () => {
		await mkdir(join(dir, 'x'), { recursive: true });
		await writeFile(join(dir, 'x', 'keep'), '');
		await assert.rejects(runFetch({ arcgis: { baseUrl: base, layers: [{ name: 'A', service: 'A', layer: 0 }] } }, join(dir, 'x'), { only: ['Z'] }), /unknown source\(s\) Z/);
	});
});
