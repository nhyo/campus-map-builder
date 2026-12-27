// Step-by-step directions for outdoor walks, on small made-up networks. Positions are metres east and north.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { outdoorSteps, pointLeg, shortRoute, turnOf } from '../../templates/site/src/lib/directions.js';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { messages } from '../../templates/site/src/lib/i18n.js';

type XY = [number, number];
const at = ([x, y]: XY) => [120 + x / (111_195 * Math.cos((30 * Math.PI) / 180)), 30 + y / 111_195];

/** `walked`: the ways of the route in order; `others`: ways that only meet it. */
function plan(walked: { line: XY[]; name?: string; highway?: string }[], others: XY[][] = []) {
	const names = new Map<string, string>();
	const all = [...walked, ...others.map((line) => ({ line, name: undefined, highway: undefined }))].map(({ line, name, highway = 'footway' }, i) => {
		if (name) names.set(String(i), name);
		return { id: `edge:osm:${i}/0`, from: String(line[0]), to: String(line.at(-1)), mode: 'outdoor', highway, geometry: { type: 'LineString', coordinates: line.map(at) } };
	});
	const adjacency = new Map<string, { edge: unknown }[]>();
	for (const edge of all) for (const node of [edge.from, edge.to]) adjacency.set(node, [...(adjacency.get(node) ?? []), { edge }]);
	const graph = { edgeById: new Map(all.map((edge) => [edge.id, edge])), adjacency, buildings: [{ id: 'a', name: 'A' }] };
	const leg = {
		mode: 'outdoor-walk',
		source: 'local',
		from: { nodeId: '1', buildingId: 'a', label: 'Main entrance, A' },
		to: { nodeId: '2', label: 'B' },
		segments: all.slice(0, walked.length).map((edge) => ({ edgeId: edge.id, geometry: edge.geometry }))
	};
	const say = (locale: 'zh-CN' | 'en') => outdoorSteps(graph, leg, names).map(messages[locale].outdoorStep);
	return { graph, leg, names, say };
}

describe('outdoor directions', () => {
	it('names turns, streets and distances', () => {
		const route = plan(
			[{ line: [[0, 0], [0, 100]], name: '学五路', highway: 'service' }, { line: [[0, 100], [200, 100]] }, { line: [[200, 100], [200, 160]], name: '五四路', highway: 'residential' }],
			[[[0, 100], [0, 200]], [[200, 100], [300, 100]]]
		);
		assert.deepEqual(route.say('zh-CN'), ['从A出发，向北沿学五路走 100 米。', '右转，沿步行道走 200 米。', '左转进入五四路，走 60 米。', '到达B。']);
		assert.deepEqual(route.say('en'), ['From A, walk north along 学五路 for 100 m.', 'Turn right onto the path for 200 m.', 'Turn left onto 五四路 for 60 m.', 'Arrive at B.']);
	});
	it('says nothing where one just follows the way', () => {
		// A bend without another way to go, and a side path on the straight.
		const route = plan([{ line: [[0, 0], [0, 100]] }, { line: [[0, 100], [100, 100]] }, { line: [[100, 100], [200, 100]] }], [[[100, 100], [100, 200]]]);
		assert.deepEqual(route.say('zh-CN'), ['从A出发，向北沿步行道走 300 米。', '到达B。']);
	});
	it('tells which way to take at a fork', () => {
		const slight: XY[] = [[0, 100], [60, 200]];
		assert.equal(plan([{ line: [[0, 0], [0, 100]] }, { line: slight }], [[[0, 100], [0, 200]]]).say('zh-CN')[1], '稍向右转，沿步行道走 120 米。');
		assert.equal(plan([{ line: [[0, 0], [0, 100]] }, { line: slight }], [[[0, 100], [-100, 100]]]).say('zh-CN').length, 2);
	});
	it('takes crossing a road to the path opposite as going on', () => {
		const route = plan(
			[{ line: [[0, 0], [0, 100]] }, { line: [[0, 100], [8, 100]] }, { line: [[8, 100], [8, 200]] }],
			[[[0, 100], [-50, 100]], [[8, 100], [60, 100]]]
		);
		assert.deepEqual(route.say('zh-CN'), ['从A出发，向北沿步行道走 210 米。', '到达B。']);
	});
	it('gives long stairs a step and mentions short ones', () => {
		const stairs = (y: number) => plan([{ line: [[0, 0], [0, 100]] }, { line: [[0, 100], [0, y]], highway: 'steps' }, { line: [[0, y], [0, 200]] }]).say('zh-CN');
		assert.deepEqual(stairs(130), ['从A出发，向北沿步行道走 100 米。', '走台阶，约 30 米。', '直行，沿步行道走 70 米。', '到达B。']);
		assert.deepEqual(stairs(105), ['从A出发，向北沿步行道走 200 米（途中有台阶）。', '到达B。']);
	});
	it('says when the street name changes, with the bend if there is one', () => {
		const on = (to: XY) => plan([{ line: [[0, 0], [0, 100]], name: '甲路' }, { line: [[0, 100], to], name: '乙路' }]).say('zh-CN')[1];
		assert.equal(on([0, 200]), '直行进入乙路，走 100 米。');
		assert.equal(on([-100, 100]), '左转进入乙路，走 100 米。');
	});
	it('works without names, and leaves other legs alone', () => {
		const { graph, leg } = plan([{ line: [[0, 0], [100, 0]] }]);
		assert.deepEqual(outdoorSteps(graph, leg, null, { first: false, arrive: false }).map(messages.en.outdoorStep), ['Walk east along the path for 100 m.']);
		assert.equal(outdoorSteps(graph, { ...leg, source: 'external' }, null), null);
		assert.equal(outdoorSteps(graph, { ...leg, mode: 'indoor-hallway' }, null), null);
		assert.equal(outdoorSteps(graph, { ...leg, segments: [] }, null), null);
	});
	it('does not read out the coordinates of a point on the map', () => {
		const { graph, leg } = plan([{ line: [[0, 0], [100, 0]] }]);
		const point = { label: '30.00000, 120.00000' };
		assert.deepEqual(outdoorSteps(graph, { ...leg, from: point, to: point }, null).map(messages['zh-CN'].outdoorStep), ['向东沿步行道走 100 米。', '到达目的地。']);
	});
	it('puts angles in words', () => {
		assert.deepEqual([0, -30, 90, -90, 140, 175].map(turnOf), ['straight', 'slight-left', 'right', 'left', 'sharp-right', 'back']);
	});
});

describe('routes without a length', () => {
	const leg = (kind: string, from: string, to: string, distanceMeters = 0) => ({
		distanceMeters,
		from: { buildingId: from, floor: '2' },
		to: { buildingId: to, floor: '2' },
		directions: [{ kind }]
	});
	const route = (legs: unknown[], from: string, to: string, distanceMeters = 0, kind = 'building') => ({
		distanceMeters,
		legs,
		origin: { kind, buildingId: from },
		destination: { kind: 'building', buildingId: to }
	});
	it('goes into the next building instead of walking 0 m', () => {
		assert.deepEqual(pointLeg(leg('follow-network', 'a', 'b', 0.3)), { kind: 'enter', fromId: 'a', buildingId: 'b', floor: '2' });
		assert.deepEqual(pointLeg(leg('walk-indoors', 'a', 'a')), { kind: 'nothing' });
		assert.equal(pointLeg(leg('follow-network', 'a', 'b', 0.6)), null);
		assert.equal(pointLeg(leg('take-elevator', 'a', 'a')), null);
		assert.equal(messages['zh-CN'].enterNext('甲楼', '乙楼', '2 层'), '从甲楼直接进入乙楼（2 层）。');
		assert.equal(messages.en.enterNext('A', 'B'), 'Go straight from A into B.');
	});
	it('sums them up without a distance', () => {
		assert.equal(shortRoute(route([leg('follow-network', 'a', 'b')], 'a', 'b')), 'joined');
		assert.equal(shortRoute(route([leg('floor-name-change', 'a', 'b')], 'a', 'b')), 'joined');
		assert.equal(shortRoute(route([], 'a', 'a')), 'same-building');
		assert.equal(shortRoute(route([], 'a', 'a', 0, 'point')), 'same-place');
		for (const kind of ['take-elevator', 'take-stairs', 'change-floor-in-building', 'change-floor-unverified']) assert.equal(shortRoute(route([leg(kind, 'a', 'a')], 'a', 'a')), 'floors');
		assert.equal(shortRoute(route([leg('follow-network', 'a', 'b', 12)], 'a', 'b', 12)), null);
	});
});
