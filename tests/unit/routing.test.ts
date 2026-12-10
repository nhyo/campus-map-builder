// Routing rules on the smallest hand-made data: a few lines and points, placed south of
// the equator and east of Greenwich (and at 60° N for the thresholds). Each rule is
// checked with its switch on and off.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData } from '../../src/display/build.ts';
import { buildRoutingData, writeRoutingData } from '../../src/routing/build.ts';
import { PROJECT_RULES, PROJECT_RULE_NAMES } from '../../src/routing/settings.ts';
import { validateDataset } from '../../src/validate/dataset.ts';
import { writeDisplayData } from '../../src/display/write.ts';

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-routing-'));
});
after(() => rm(dir, { recursive: true, force: true }));

/** A local metre grid around an origin: at(x east, y north). */
function grid(lng0: number, lat0: number) {
	const kLat = 111_195;
	const kLng = 111_195 * Math.cos((lat0 * Math.PI) / 180);
	return (x: number, y: number): [number, number] => [lng0 + x / kLng, lat0 + y / kLat];
}
const SOUTH = grid(151.2, -33.9);

type Pos = [number, number];
const line = (id: string, building: string, floor: string, coords: Pos[]) => ({
	type: 'Feature',
	geometry: { type: 'LineString', coordinates: coords },
	properties: { id, B: building, F: floor }
});
const point = (properties: Record<string, unknown>, p: Pos) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties });
const square = (properties: Record<string, unknown>, [x0, y0]: Pos, size: number, at = SOUTH) => ({
	type: 'Feature',
	geometry: { type: 'Polygon', coordinates: [[at(x0, y0), at(x0 + size, y0), at(x0 + size, y0 + size), at(x0, y0 + size), at(x0, y0)]] },
	properties
});
const fc = (features: object[]) => ({ type: 'FeatureCollection', features });

let n = 0;
async function file(content: object): Promise<string> {
	const path = join(dir, `r${n++}.geojson`);
	await writeFile(path, JSON.stringify(content));
	return path;
}

interface Fixture {
	lines: object[];
	routing?: Record<string, unknown>;
	sources?: Record<string, object[]>;
	outdoor?: object[];
}

const FIELDS: Record<string, Record<string, unknown>> = {
	elevators: { buildingId: 'B', floor: 'F' },
	stairs: { buildingId: 'B', floor: 'F' },
	floorNameChanges: { name: 'name' },
	entrances: { accessible: { const: true }, interiorConnection: { field: 'interior', map: { yes: true, '*': false } } },
	footprints: { buildingId: 'B', buildingName: 'name' },
	notAccessible: {}
};

async function build(fixture: Fixture) {
	const sources: Record<string, unknown> = {};
	for (const [kind, features] of Object.entries(fixture.sources ?? {})) {
		sources[kind] = { inputs: [{ file: await file(fc(features)) }], fields: FIELDS[kind] };
	}
	const routing: Record<string, unknown> = {
		sources,
		outdoor: fixture.outdoor ? { source: 'geojson', file: await file(fc(fixture.outdoor)), name: 'test paths' } : { source: 'none' },
		...fixture.routing
	};
	const loaded = await resolveConfig(
		{
			network: { name: 'Test Tunnels' },
			inputs: { routes: [{ file: await file(fc(fixture.lines)) }] },
			fields: { buildingId: 'B', floor: 'F', featureId: 'id', buildingName: null },
			routing
		},
		dir
	);
	const display = await buildDisplayData(loaded);
	const result = await buildRoutingData(loaded, display, '2026-01-01T00:00:00.000Z');
	const files = result.files as Record<string, any>;
	const edges = files.edges.features.map((f: any) => f.properties) as Record<string, any>[];
	const nodes = files.nodes.features.map((f: any) => f.properties) as Record<string, any>[];
	return { result, files, edges, nodes, display, loaded, modes: (mode: string) => edges.filter((e) => e.mode === mode) };
}

describe('segments and shared line ends', () => {
	it('joins two buildings at a shared line end on the same floor', async () => {
		const { modes, nodes } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'B', '1', [SOUTH(20, 0), SOUTH(40, 0)])]
		});
		assert.equal(modes('network').length, 2);
		assert.equal(modes('building-connection').length, 1);
		assert.equal(nodes.filter((n) => n.type === 'endpoint').length, 2);
	});

	it('never joins lines that only cross', async () => {
		const { edges } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'B', '1', [SOUTH(10, -10), SOUTH(10, 10)])]
		});
		assert.deepEqual(edges.map((e) => e.mode), ['network', 'network']);
	});

	it('cuts a line where another line ends on one of its vertices', async () => {
		const { modes } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(10, 0), SOUTH(20, 0)]), line('b', 'A', '1', [SOUTH(10, 0), SOUTH(10, 15)])]
		});
		assert.equal(modes('network').length, 3);
	});

	it('walks a floor-code change through a placeholder (walkFloorCodeChanges), or only lists it', async () => {
		const lines = [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'B', '2', [SOUTH(20, 0), SOUTH(40, 0)])];
		const on = await build({ lines });
		assert.equal(on.modes('floor-transition').length, 2);
		assert.ok(on.nodes.some((node) => node.transitionKind === 'unknown' && node.needsManualReview));
		const off = await build({ lines, routing: { projectRules: { walkFloorCodeChanges: false } } });
		assert.equal(off.modes('floor-transition').length, 0);
		assert.ok(off.files.manifest.needsManualReview.some((r: any) => r.kind === 'floor-transition'));
		assert.ok(!off.files.manifest.projectRules.includes(PROJECT_RULES.walkFloorCodeChanges));
	});

	it('uses a floor-name-change point within 5 m instead of a placeholder', async () => {
		const { modes, nodes } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'B', '2', [SOUTH(20, 0), SOUTH(40, 0)])],
			sources: { floorNameChanges: [point({ OBJECTID: 7, name: 'Bridge' }, SOUTH(23, 0))] }
		});
		const via = modes('floor-transition');
		assert.equal(via.length, 2);
		assert.ok(via.every((e) => e.transition.type === 'floor-name-change' && e.to === 'floorNameChange:7'));
		assert.ok(!nodes.some((node) => node.transitionKind === 'unknown'));
	});
});

describe('elevators and stairs', () => {
	it('cuts a line at an elevator 2 m away and attaches it', async () => {
		const { modes } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(30, 0)])],
			sources: { elevators: [point({ OBJECTID: 1, B: 'A', F: '1' }, SOUTH(15, 2))] }
		});
		assert.equal(modes('network').length, 2);
		assert.equal(modes('elevator').length, 1);
	});

	it('joins an elevator to every floor of its building (verticalAllFloors), or only where it is drawn', async () => {
		const fixture: Fixture = {
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(30, 0)]), line('b', 'A', '2', [SOUTH(0, 40), SOUTH(30, 40)])],
			sources: { elevators: [point({ OBJECTID: 1, B: 'A', F: '1' }, SOUTH(30, 1))] },
			routing: { sameBuildingConnected: false }
		};
		const on = await build(fixture);
		assert.equal(on.modes('elevator').length, 2);
		assert.ok(on.modes('elevator').some((e) => e.schematicGeometry && e.connectionMethod.startsWith(PROJECT_RULES.verticalAllFloors)));
		const off = await build({ ...fixture, routing: { sameBuildingConnected: false, projectRules: { verticalAllFloors: false } } });
		assert.equal(off.modes('elevator').length, 1);
	});

	it('keeps stairs near the network and drops stairs far from it', async () => {
		const stairs = (id: number, x: number, y: number) => ({
			type: 'Feature',
			geometry: { type: 'LineString', coordinates: [SOUTH(x, y), SOUTH(x + 2, y)] },
			properties: { OBJECTID: id, B: 'A', F: '1' }
		});
		const { files } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(30, 0)]), line('b', 'A', '2', [SOUTH(0, 40), SOUTH(30, 40)])],
			sources: { stairs: [stairs(1, 10, 3), stairs(2, 10, 200)] }
		});
		const types = files.verticalConnectors.features.map((f: any) => f.properties.type);
		assert.deepEqual(types, ['stairs']);
		assert.equal(files.manifest.counts.stairClustersAwayFromRoutes, 1);
	});
});

describe('same building, gaps', () => {
	const twoFloors = [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(30, 0)]), line('b', 'A', '2', [SOUTH(0, 40), SOUTH(30, 40)])];

	it('joins disconnected floors of one building (sameBuildingConnected), not written to the manifest', async () => {
		const on = await build({ lines: twoFloors });
		assert.ok(on.nodes.some((node) => node.transitionKind === 'same-building'));
		assert.equal(on.modes('floor-transition').length, 2);
		assert.deepEqual(on.files.manifest.projectRules, PROJECT_RULE_NAMES.map((name) => PROJECT_RULES[name]));
		const off = await build({ lines: twoFloors, routing: { sameBuildingConnected: false } });
		assert.equal(off.modes('floor-transition').length, 0);
		assert.deepEqual(off.files.manifest.projectRules, on.files.manifest.projectRules);
	});

	it('joins line ends of different buildings 4 m apart (joinGaps), or only lists them', async () => {
		const lines = [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'B', '1', [SOUTH(24, 0), SOUTH(40, 0)])];
		const on = await build({ lines });
		assert.equal(on.modes('building-connection').length, 1);
		assert.equal(on.files.manifest.counts.joinedGaps, 1);
		const off = await build({ lines, routing: { projectRules: { joinGaps: false } } });
		assert.equal(off.modes('building-connection').length, 0);
		assert.ok(off.files.manifest.needsManualReview.some((r: any) => r.kind === 'connection-candidate'));
	});

	for (const [name, lat] of [
		['the equator', 0],
		['60° N', 60],
		['45° S', -45]
	] as const) {
		it(`measures the 5 m gap threshold in metres at ${name}`, async () => {
			const at = grid(10, lat);
			const pair = (gap: number) => [line('a', 'A', '1', [at(0, 0), at(20, 0)]), line('b', 'B', '1', [at(20 + gap, 0), at(40, 0)])];
			assert.equal((await build({ lines: pair(4.5) })).modes('building-connection').length, 1);
			assert.equal((await build({ lines: pair(5.5) })).modes('building-connection').length, 0);
		});
	}

	it('joins near line ends only when snapEndpointsMeters is set', async () => {
		const lines = [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'A', '1', [SOUTH(20.5, 0), SOUTH(40, 0)])];
		const off = await build({ lines, routing: { sameBuildingConnected: false, projectRules: { joinGaps: false } } });
		assert.equal(off.edges.length, 2);
		const on = await build({ lines, routing: { sameBuildingConnected: false, projectRules: { joinGaps: false }, snapEndpointsMeters: 1 } });
		const snap = on.edges.find((e) => e.connectionMethod?.includes('snapEndpointsMeters'));
		assert.ok(snap);
		assert.equal(snap.connectionConfidence, 'inferred');
		assert.equal(on.files.manifest.counts.snappedEndpoints, 1);
	});
});

describe('entrances and outdoor paths', () => {
	const lines = [line('a', 'A', '1', [SOUTH(5, 5), SOUTH(15, 5)]), line('b', 'A', '2', [SOUTH(5, 15), SOUTH(15, 15)])];
	const footprints = [square({ B: 'A', name: 'Alpha Hall' }, [0, 0], 20), square({ B: 'C', name: 'Cedar Hall' }, [60, 0], 20)];
	const outdoor = [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [SOUTH(-10, -10), SOUTH(100, -10)] }, properties: { highway: 'footway' } }];
	const entrance = point({ OBJECTID: 3 }, SOUTH(10, 0));

	it('joins an entrance to the nearest outdoor path and to every floor (entranceAllFloors)', async () => {
		const { modes, nodes, files } = await build({ lines, outdoor, sources: { footprints, entrances: [entrance] }, routing: { sameBuildingConnected: false } });
		assert.ok(nodes.some((node) => node.id === 'entrance:official:3' && node.buildingId === 'A'));
		assert.equal(modes('outdoor-connection').filter((e) => e.from === 'entrance:official:3').length, 1);
		assert.equal(modes('entrance-connection').length, 2);
		assert.ok(modes('outdoor').length > 0, 'GeoJSON paths go into edges.geojson');
		assert.equal(files.outdoorNetwork, undefined);
		assert.equal(files.manifest.files.outdoorNetwork, undefined);
	});

	it('joins an entrance to its nearest floor only when entranceAllFloors is off', async () => {
		const { modes } = await build({
			lines,
			outdoor,
			sources: { footprints, entrances: [entrance] },
			routing: { sameBuildingConnected: false, projectRules: { entranceAllFloors: false } }
		});
		const links = modes('entrance-connection');
		assert.equal(links.length, 1);
		assert.equal(links[0]!.needsManualReview, true);
	});

	it('enters a building without a mapped entrance at its outline (syntheticEntrances), or not', async () => {
		const on = await build({ lines, outdoor, sources: { footprints }, routing: { sameBuildingConnected: false } });
		const synthetic = on.nodes.filter((node) => node.synthetic);
		assert.deepEqual(synthetic.map((node) => node.buildingId).sort(), ['A', 'C']);
		assert.deepEqual(on.files.buildings.map((b: any) => b.id), ['A', 'C']);
		const off = await build({ lines, outdoor, sources: { footprints }, routing: { sameBuildingConnected: false, projectRules: { syntheticEntrances: false } } });
		assert.equal(off.nodes.filter((node) => node.synthetic).length, 0);
		assert.deepEqual(off.files.buildings.map((b: any) => b.id), ['A']);
	});

	it('leaves outdoor paths unknown when outdoorUnrestricted is off', async () => {
		const { modes, files } = await build({ lines, outdoor, sources: { footprints }, routing: { projectRules: { outdoorUnrestricted: false } } });
		assert.ok(modes('outdoor').every((e) => e.status === 'unknown' && e.direction === 'unknown'));
		assert.ok(!files.manifest.projectRules.includes(PROJECT_RULES.outdoorUnrestricted));
	});
});

describe('status, attributes and the written data set', () => {
	it('marks every connection open (openBothWays), or leaves the status unknown', async () => {
		const lines = [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)])];
		const on = await build({ lines });
		assert.ok(on.files.segmentAttributes.every((s: any) => s.status === 'open' && s.direction === 'both'));
		const off = await build({ lines, routing: { projectRules: { openBothWays: false } } });
		assert.ok(off.files.segmentAttributes.every((s: any) => s.status === 'unknown' && s.direction === 'unknown'));
		assert.ok(off.edges.every((e) => e.status === 'unknown'));
	});

	it('marks a segment not accessible near a not-accessible point', async () => {
		const { files } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)]), line('b', 'A', '1', [SOUTH(0, 10), SOUTH(20, 10)])],
			sources: { notAccessible: [point({ OBJECTID: 1 }, SOUTH(10, 1))] }
		});
		const accessible = Object.fromEntries(files.segmentAttributes.map((s: any) => [s.segmentId, s.accessible]));
		assert.deepEqual(accessible, { 'routes:a': false, 'routes:b': 'unknown' });
	});

	it('writes only the rules that are on, in the library order, with the network name', async () => {
		const { files } = await build({
			lines: [line('a', 'A', '1', [SOUTH(0, 0), SOUTH(20, 0)])],
			routing: { projectRules: { joinGaps: false, unknownAccessibilityAllowed: false } }
		});
		assert.deepEqual(
			files.manifest.projectRules,
			PROJECT_RULE_NAMES.filter((name) => name !== 'joinGaps' && name !== 'unknownAccessibilityAllowed').map((name) => PROJECT_RULES[name])
		);
		assert.equal(files.manifest.network.name, 'Test Tunnels');
		assert.equal(files.manifest.version, '2.0.0');
	});

	it('writes a data set that passes the schemas and validateRouteData', async () => {
		const lines = [
			line('a', 'A', '1', [SOUTH(5, 5), SOUTH(15, 5)]),
			line('b', 'A', '2', [SOUTH(5, 15), SOUTH(15, 15)]),
			line('c', 'B', '1', [SOUTH(15, 5), SOUTH(40, 5)])
		];
		const built = await build({
			lines,
			outdoor: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [SOUTH(-10, -10), SOUTH(100, -10)] }, properties: { highway: 'footway' } }],
			sources: {
				footprints: [square({ B: 'A', name: 'Alpha Hall' }, [0, 0], 20)],
				entrances: [point({ OBJECTID: 3 }, SOUTH(10, 0))],
				elevators: [point({ OBJECTID: 1, B: 'A', F: '1' }, SOUTH(5, 6))]
			}
		});
		const out = join(dir, `set${n++}`);
		await writeDisplayData(join(out, 'display'), built.display.collections);
		await writeRoutingData(join(out, 'routing'), built.result.files);
		const manifest = JSON.parse(readFileSync(join(out, 'routing', 'manifest.json'), 'utf8'));
		assert.equal(manifest.counts.networkComponents, 1);
		const check = await validateDataset(
			{ displayDir: join(out, 'display'), routingDir: join(out, 'routing') },
			{ bounds: { south: -34, west: 151, north: -33.8, east: 151.4 } }
		);
		assert.deepEqual(check.issues.items.filter((i) => i.severity === 'error'), []);
	});
});

describe('OpenStreetMap snapshot', () => {
	it('turns an Overpass answer into the snapshot format the build reads', async () => {
		const { snapshotFromOverpass, overpassQuery } = await import('../../src/routing/osm.ts');
		const bbox: [number, number, number, number] = [-33.91, 151.19, -33.89, 151.21];
		const query = overpassQuery(bbox);
		assert.match(query, /way\["highway"\]\["highway"!~"\^\(motorway\|/);
		assert.match(query, /\(-33\.91,151\.19,-33\.89,151\.21\)/);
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
			bbox,
			'https://example.invalid/api',
			'2026-01-02T00:00:00.000Z'
		);
		assert.deepEqual(snapshot.ways, [{ id: 10, nodes: [1, 2], tags: { highway: 'footway', name: 'Main Walk' } }]);
		assert.deepEqual(snapshot.entrances, [{ id: 3, entrance: 'main', wheelchair: 'yes' }]);
		assert.deepEqual(Object.keys(snapshot.nodes), ['1', '2', '3'], 'unused nodes are dropped');
		assert.equal(snapshot.osmBase, '2026-01-01T00:00:00Z');
		assert.match(snapshot.license, /ODbL/);
	});

	it('builds the outdoor network and OSM entrances from a snapshot', async () => {
		const at = SOUTH;
		const [a, b, c, d] = [at(-10, -10), at(50, -10), at(10, 0), at(10, -10)];
		const osmFile = join(dir, `osm${n++}.json`);
		await writeFile(
			osmFile,
			JSON.stringify({
				source: 'OpenStreetMap (Overpass API)',
				license: 'ODbL 1.0, © OpenStreetMap contributors',
				bbox: [-34, 151, -33.8, 151.4],
				osmBase: '2026-01-01T00:00:00Z',
				nodes: { '1': a, '2': b, '3': c, '4': d },
				ways: [{ id: 10, nodes: [1, 4, 2], tags: { highway: 'footway' } }],
				entrances: [{ id: 3, entrance: 'main', wheelchair: 'yes' }]
			})
		);
		const { files, nodes } = await build({
			lines: [line('a', 'A', '1', [SOUTH(5, 5), SOUTH(15, 5)])],
			sources: { footprints: [square({ B: 'A', name: 'Alpha Hall' }, [0, 0], 20)] },
			routing: { outdoor: { source: 'osm-snapshot', file: osmFile } }
		});
		assert.ok(nodes.some((node) => node.id === 'entrance:osm:3' && node.accessible === true));
		assert.equal(files.manifest.files.outdoorNetwork, 'outdoor-network.json');
		assert.equal(files.outdoorNetwork.edges.length, 2, 'the way is cut at the vertex the entrance joins');
		assert.match(files.manifest.outdoorSource.license, /ODbL/);
	});
});
