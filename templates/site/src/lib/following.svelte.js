// The route being followed right now. It lives outside the route panel, because walking on
// goes on while another tab is open: the bar above the panel and the dot on the map read it.
import { keepAwake, watchLocation } from '#lib/location.js';
import { progress } from '#lib/follow.js';

/** Further away than this, metres, the map stays on the route instead of going to the position. */
const FAR = 1000;
/** Pause between two routes planned without being asked. */
const REROUTE_PAUSE_MS = 30_000;

/**
 * `status`: a FollowStatus, or `waiting` for the first position, `lost` when none comes any
 * more, `denied`, `replanning`. `wanted`: the panel is asked to plan again from `fix`.
 */
export const follow = $state({
	active: false,
	status: 'waiting',
	/** @type {import('#lib/follow.js').Fix | null} */
	fix: null,
	along: 0,
	offMeters: 0,
	/** Share of the route still ahead, 0 to 1. */
	left: 1,
	/** @type {import('#lib/follow.js').Step[]} */
	steps: [],
	meters: 0,
	seconds: 0,
	centred: true,
	wanted: false,
	/** Planning again did not work from there. */
	stuck: false
});

/** @type {import('#lib/follow.js').Track | null} */
let track = null;
/** @type {import('#lib/follow.js').Progress | null} */
let known = null;
/** @type {ReturnType<typeof import('#lib/map-picker.js').createMapPicker> | null} */
let map = null;
let plannedAt = -Infinity;
let release = () => {};

/** @param {any} route @param {import('#lib/follow.js').Track} line */
function setRoute(route, line) {
	track = line;
	known = null;
	Object.assign(follow, { status: 'waiting', along: 0, offMeters: 0, left: 1, meters: route.distanceMeters, seconds: route.estimatedSeconds, wanted: false, stuck: false });
}

/** @param {any} route @param {import('#lib/follow.js').Track} line @param {NonNullable<typeof map>} picker */
export function startFollowing(route, line, picker) {
	stopFollowing();
	map = picker;
	setRoute(route, line);
	Object.assign(follow, { active: true, centred: true });
	picker.onDrag(() => (follow.centred = false));
	const stopWatch = watchLocation(update, (reason) => {
		if (reason === 'denied') endWatch();
		if (follow.status !== 'replanning') follow.status = reason === 'denied' ? 'denied' : 'lost';
	});
	const sleep = keepAwake();
	release = () => {
		stopWatch();
		sleep();
	};
}

/** Goes on with another route from where the walker is. @param {any} route @param {import('#lib/follow.js').Track} line */
export function followInstead(route, line) {
	setRoute(route, line);
	plannedAt = Date.now();
	if (follow.fix) update(follow.fix);
}

/** Planning again failed: the old route still stands. */
export function keepFollowing() {
	plannedAt = Date.now();
	follow.wanted = false;
	follow.stuck = true;
	follow.status = 'off';
}

export function stopFollowing() {
	endWatch();
	map?.onDrag(null);
	track = null;
	known = null;
	plannedAt = -Infinity;
	Object.assign(follow, { active: false, fix: null, wanted: false });
}

/** No more positions, but the bar keeps saying why. */
function endWatch() {
	release();
	release = () => {};
}

export function centre() {
	follow.centred = true;
	if (follow.fix) map?.centre(follow.fix);
}

/** @param {import('#lib/follow.js').Fix} fix */
function update(fix) {
	follow.fix = fix;
	if (!track || follow.status === 'replanning') return;
	const now = Date.now();
	known = progress(track, fix, known, now);
	const along = known.along ?? 0;
	Object.assign(follow, { status: known.status, along, offMeters: known.offMeters, left: track.total ? 1 - along / track.total : 0 });
	if (known.status !== 'off') follow.stuck = follow.wanted = false;
	if (follow.centred && !(known.status === 'off' && known.offMeters > FAR) && known.status !== 'rough') map?.centre(fix);
	if (known.status === 'arrived') endWatch();
	else if (known.reroute && now - plannedAt >= REROUTE_PAUSE_MS) follow.wanted = true;
}
