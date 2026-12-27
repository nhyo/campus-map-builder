// Following a planned route while walking: where a device position is along the route,
// which step that is, and when the walker has left the route. Plain functions without
// browser or page state; following.svelte.js runs them on the live position.

/** @typedef {{ lat: number, lng: number, accuracyMeters: number }} Fix */
/** @typedef {{ text: string, from: number }} Step `from`: where it begins, metres along the route */
/** @typedef {{ parts: { a: number[], b: number[], start: number, length: number, leg: number }[], legs: { start: number, end: number, indoor: boolean }[], total: number }} Track */
/**
 * @typedef {'on' | 'indoor' | 'off' | 'rough' | 'arrived'} FollowStatus
 * `rough`: the position is too vague to say anything.
 * @typedef {{ status: FollowStatus, along: number | null, offMeters: number, joined: boolean, offSince: number | null, reroute: boolean }} Progress
 * `joined`: has been on the route; `reroute`: off it for long enough to plan again.
 */

/** Off the route from this distance on, metres, plus the accuracy up to the same again (as umn-campus-map does). */
const ON_ROUTE = 25;
/** A position less accurate than this says nothing about where on campus one is. */
const ROUGH = 60;
/** Only positions at least this accurate may change the route by themselves. */
const GOOD = 30;
/** One jump of the position is not leaving the route. */
const OFF_FOR_MS = 10_000;
/** Going back by less than this is the position wavering. */
const WAVER = 10;
const ARRIVED = 15;

const RAD = Math.PI / 180;
const METERS = 111_195;

/** Metres east and north of `origin`. */
const toMeters = (origin, p) => [(p[0] - origin[0]) * Math.cos(origin[1] * RAD) * METERS, (p[1] - origin[1]) * METERS];

/** The route's legs as one measured line. @param {any[]} legs @returns {Track} */
export function trackOf(legs) {
	/** @type {Track} */
	const track = { parts: [], legs: [], total: 0 };
	legs.forEach((leg, index) => {
		const start = track.total;
		const geometries = leg.segments?.length ? leg.segments.map((s) => s.geometry) : [leg.geometry];
		for (const geometry of geometries) {
			for (const line of geometry?.type === 'MultiLineString' ? geometry.coordinates : [geometry?.coordinates ?? []]) {
				for (let i = 1; i < line.length; i += 1) {
					const length = Math.hypot(...toMeters(line[i - 1], line[i]));
					if (length === 0) continue;
					track.parts.push({ a: line[i - 1], b: line[i], start: track.total, length, leg: index });
					track.total += length;
				}
			}
		}
		track.legs.push({ start, end: track.total, indoor: leg.mode !== 'outdoor-walk' && leg.mode !== 'outdoor-connector' });
	});
	return track;
}

/**
 * The place on the route that a position belongs to. Where the route passes the same spot
 * twice, the one next on the way from `last` counts.
 * @param {Track} track @param {{ lat: number, lng: number }} point @param {number | null} last
 */
export function placeOnTrack(track, point, last) {
	const here = [point.lng, point.lat];
	let best = null;
	for (const part of track.parts) {
		const [ax, ay] = toMeters(here, part.a);
		const [bx, by] = toMeters(here, part.b);
		const [dx, dy] = [bx - ax, by - ay];
		const share = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
		const offMeters = Math.hypot(ax + dx * share, ay + dy * share);
		const along = part.start + part.length * share;
		// Capped, so a phone that slept for a while still catches up. Without a last place, the first of equals.
		const moved = along - (last ?? 0);
		const cost = offMeters + (last === null ? along * 1e-3 : Math.min(200, Math.abs(moved)) * (moved < 0 ? 0.1 : 0.05));
		if (!best || cost < best.cost) best = { cost, offMeters, along, leg: part.leg };
	}
	return best;
}

/**
 * What a new position means, given what was known before.
 * @param {Track} track @param {Fix} fix @param {Progress | null} before @param {number} now ms
 * @returns {Progress}
 */
export function progress(track, fix, before, now) {
	const last = before?.along ?? null;
	const joined = before?.joined ?? false;
	if (!(fix.accuracyMeters <= ROUGH)) return { status: 'rough', along: last, offMeters: before?.offMeters ?? 0, joined, offSince: null, reroute: false };
	const place = placeOnTrack(track, fix, last);
	if (!place || place.offMeters > ON_ROUTE + Math.min(fix.accuracyMeters, ON_ROUTE)) {
		const offSince = before?.offSince ?? now;
		// Indoors a position can be far off while claiming to be good. And who never was on the
		// route may be looking at it from somewhere else.
		const indoor = last !== null && legAt(track, last).indoor;
		const reroute = joined && !indoor && fix.accuracyMeters <= GOOD && now - offSince >= OFF_FOR_MS;
		return { status: 'off', along: last, offMeters: place?.offMeters ?? Infinity, joined, offSince, reroute };
	}
	const along = last !== null && place.along < last && last - place.along < WAVER ? last : place.along;
	const indoor = legAt(track, along).indoor;
	// The end of an indoor leg cannot be told by position: another floor looks the same.
	const status = indoor ? 'indoor' : track.total - along <= ARRIVED ? 'arrived' : 'on';
	return { status, along, offMeters: place.offMeters, joined: true, offSince: null, reroute: false };
}

/** @param {Track} track @param {number} along */
const legAt = (track, along) => track.legs.find((leg) => along < leg.end) ?? track.legs[track.legs.length - 1];

/**
 * The steps one is in (several when they begin at the same place, such as a lift and the
 * corridor after it) and the one that comes next.
 * @param {Step[]} steps @param {number} along
 */
export function stepAt(steps, along) {
	let last = 0;
	while (last + 1 < steps.length && steps[last + 1].from <= along + 0.5) last += 1;
	let first = last;
	while (first > 0 && steps[last].from - steps[first - 1].from <= 0.5) first -= 1;
	return { first, last, next: last + 1 < steps.length ? last + 1 : null };
}
