// Following a route while walking. Positions are metres east and north.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { progress, stepAt, trackOf } from '../../templates/site/src/lib/follow.js';

type XY = [number, number];
const at = ([x, y]: XY) => [120 + x / (111_195 * Math.cos((30 * Math.PI) / 180)), 30 + y / 111_195];
const fix = (x: number, y: number, accuracyMeters = 8) => ({ lng: at([x, y])[0], lat: at([x, y])[1], accuracyMeters });
const leg = (mode: string, ...lines: XY[][]) => ({ mode, segments: lines.map((line) => ({ geometry: { type: 'LineString', coordinates: line.map(at) } })) });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.5, `${a} is not ${b}`);

/** Positions one after another, `every` seconds. */
function walk(track: unknown, fixes: ReturnType<typeof fix>[], every = 1) {
	let known: any = null;
	return fixes.map((f, i) => (known = progress(track, f, known, i * every * 1000)));
}

describe('following a route', () => {
	const street = trackOf([leg('outdoor-walk', [[0, 0], [0, 100]], [[0, 100], [200, 100]])]);

	it('measures the way walked, beside the line too', () => {
		near(street.total, 300);
		const [a, b, c] = walk(street, [fix(5, 0), fix(-8, 60), fix(50, 110)]);
		near(a.along, 0);
		near(b.along, 60);
		near(b.offMeters, 8);
		near(c.along, 150);
		assert.equal(c.status, 'on');
	});

	it('ignores a position wavering back, not a real way back', () => {
		const [, b, c] = walk(street, [fix(0, 60), fix(0, 55), fix(0, 30)]);
		near(b.along, 60);
		near(c.along, 30);
	});

	it('arrives near the end', () => {
		assert.deepEqual(walk(street, [fix(170, 100), fix(190, 100)]).map((p) => p.status), ['on', 'arrived']);
	});

	it('keeps its place where the route passes the same spot twice', () => {
		// Up a dead end and back.
		const track = trackOf([leg('outdoor-walk', [[0, 0], [0, 100]], [[0, 100], [0, 0]], [[0, 0], [100, 0]])]);
		const alongs = walk(track, [fix(0, 0), fix(0, 50), fix(0, 98), fix(0, 70), fix(0, 40), fix(0, 5), fix(40, 0)]).map((p) => Math.round(p.along));
		assert.deepEqual(alongs, [0, 50, 98, 130, 160, 195, 240]);
	});

	it('plans again only after some time off a route that was joined', () => {
		const away = Array.from({ length: 12 }, () => fix(-80, 50));
		const left = walk(street, [fix(0, 50), ...away]);
		assert.equal(left[1].status, 'off');
		near(left[1].offMeters, 80);
		near(left[1].along, 50);
		assert.deepEqual(left.map((p) => p.reroute).indexOf(true), 11);
		assert.ok(!walk(street, away).some((p) => p.reroute), 'never on the route');
		assert.ok(!walk(street, [fix(0, 50), ...away.map((f) => ({ ...f, accuracyMeters: 45 }))]).some((p) => p.reroute), 'vague');
		assert.equal(walk(street, [fix(0, 50), ...away, fix(0, 60)]).at(-1).status, 'on');
	});

	it('says nothing from a vague position', () => {
		const [, b, c] = walk(street, [fix(0, 50), fix(300, 300, 200), fix(0, 60)]);
		assert.equal(b.status, 'rough');
		near(b.along, 50);
		assert.equal(c.status, 'on');
	});

	it('does not trust positions indoors', () => {
		const track = trackOf([leg('outdoor-connector', [[0, 0], [0, 100]]), leg('entrance', [[0, 100], [0, 120]]), leg('gopher-way', [[0, 120], [50, 120]], [[50, 120], [50, 120]])]);
		const seen = walk(track, [fix(0, 50), fix(0, 110), fix(49, 120), ...Array.from({ length: 15 }, () => fix(200, 120))]);
		assert.deepEqual(seen.slice(0, 4).map((p) => p.status), ['on', 'indoor', 'indoor', 'off']);
		assert.ok(!seen.some((p) => p.reroute));
	});
});

it('finds the current step and the next one', () => {
	const steps = [0, 100, 100, 300].map((from) => ({ text: '', from }));
	assert.deepEqual(stepAt(steps, 0), { first: 0, last: 0, next: 1 });
	assert.deepEqual(stepAt(steps, 150), { first: 1, last: 2, next: 3 });
	assert.deepEqual(stepAt(steps, 300), { first: 3, last: 3, next: null });
});
