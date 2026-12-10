// compare: matching keys, field differences, generation times, the sample's seed.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { compareDisplay, compareRouting, sampleRouteCases } from '../../src/compare/compare.ts';
import { differenceCounts, renderComparison } from '../../src/compare/report.ts';

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-compare-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const line = (id: number, floor: string, coords: number[][]) => ({
	type: 'Feature',
	geometry: { type: 'LineString', coordinates: coords },
	properties: { buildingId: 'A', floor, featureId: id, OBJECTID: id, EXTRA: Math.random() }
});
async function dataset(name: string, routes: object[]) {
	const d = join(dir, name);
	await mkdir(d, { recursive: true });
	await writeFile(join(d, 'routes.geojson'), JSON.stringify({ type: 'FeatureCollection', features: routes }));
	return { displayDir: d, routingDir: null };
}

describe('compareDisplay', () => {
	it('matches lines by featureId and reports neutral fields and geometry only', async () => {
		const a = await dataset('a', [line(1, '01', [[0, 0], [1, 1]]), line(2, '01', [[1, 1], [2, 2]]), line(3, '02', [[0, 0], [0, 1]])]);
		const b = await dataset('b', [line(2, '02', [[1, 1], [2, 2]]), line(1, '01', [[0, 0], [1, 1.5]]), line(4, '01', [[5, 5], [6, 6]])]);
		const routes = compareDisplay(a, b).find((l) => l.layer === 'routes')!;
		assert.equal(routes.key, 'featureId');
		assert.deepEqual([routes.identical, routes.changed, routes.onlyA, routes.onlyB], [0, 2, ['3'], ['4']]);
		assert.deepEqual(routes.fields.map((f) => [f.field, f.count]).sort(), [['floor', 1], ['geometry', 1]]);
	});
});

describe('compareRouting', () => {
	const raw = (generatedAt: string, mode: string, extra: Record<string, unknown> = {}) => ({
		manifest: { version: '2.0.0', generatedAt, counts: { edgesByMode: { [mode]: 1 } }, ...extra },
		edges: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: { id: 'e1', mode, convertedAt: generatedAt } }] },
		routeStatus: [{ targetType: 'segment', targetId: 's1', status: 'open', updatedAt: generatedAt }]
	});

	it('ignores generation times and finds real differences', () => {
		const same = compareRouting(raw('2026-01-01T00:00:00Z', 'network'), raw('2025-01-01T00:00:00Z', 'network'));
		assert.equal(same.files.find((f) => f.file === 'edges')!.changed, 0);
		assert.equal(same.files.find((f) => f.file === 'routeStatus')!.changed, 0, 'status dated with the generation time');
		assert.deepEqual(same.manifest, []);
		const other = compareRouting(raw('2026-01-01T00:00:00Z', 'hallway', { staleNote: 'x' }), raw('2025-01-01T00:00:00Z', 'network'));
		assert.deepEqual(other.files.find((f) => f.file === 'edges')!.fields.map((f) => f.field), ['mode']);
		assert.deepEqual(other.manifest.map((f) => f.field), ['staleNote']);
		assert.deepEqual(other.counts.filter((c) => c.a !== c.b).map((c) => c.kind), ['network', 'hallway']);
	});
});

describe('route sample and report', () => {
	it('draws the same pairs for the same seed', () => {
		const graph = { buildings: ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id })) } as never;
		assert.deepEqual(sampleRouteCases(graph, graph, 5, 7), sampleRouteCases(graph, graph, 5, 7));
		assert.notDeepEqual(sampleRouteCases(graph, graph, 5, 7), sampleRouteCases(graph, graph, 5, 8));
		assert.ok(sampleRouteCases(graph, graph, 20, 1).every((c) => c.origin.buildingId !== c.destination.buildingId));
	});

	it('counts and renders the differences in both languages', async () => {
		const a = await dataset('ra', [line(1, '01', [[0, 0], [1, 1]])]);
		const b = await dataset('rb', [line(1, '02', [[0, 0], [1, 1]])]);
		const result = { a: 'A', b: 'B', generatedAt: 'now', display: compareDisplay(a, b), routing: null, validation: null, routes: [] };
		assert.equal(differenceCounts(result).display, 1);
		assert.match(renderComparison(result, 'zh-CN'), /显示数据差异 1 处/);
		assert.match(renderComparison(result, 'en'), /1 display differences/);
	});
});
