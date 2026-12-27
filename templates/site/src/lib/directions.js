// Outdoor legs, step by step: the planner gives one line for a whole walk ("walk 974 m
// outside"); this splits it where the walker has to turn, where the street name changes
// and at stairs. Works from the leg's segments and the routing graph alone, so it holds
// for any campus. The result is data; i18n.js puts it in words.

/**
 * @typedef {'straight' | 'slight-left' | 'left' | 'sharp-left' | 'slight-right' | 'right' | 'sharp-right' | 'back'} Turn
 * @typedef {'path' | 'road' | 'stairs'} WayKind
 * @typedef {{ kind: 'start', heading: number, way: WayKind, name?: string, meters: number, stairs: boolean, from?: string }
 *   | { kind: 'turn', turn: Turn, way: WayKind, name?: string, sameName: boolean, meters: number, stairs: boolean }
 *   | { kind: 'arrive', at?: string }} OutdoorStep `heading`: 0 north, 1 north-east … 7 north-west
 */

const PATHS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'track', 'bridleway', 'corridor']);

/** Directions are measured over this many metres, so a kink at a junction does not count. */
const LOOK = 15;
/** Shorter pieces between two turns are part of one turn, such as crossing a road to the path opposite. */
const SHORT = 15;
/** A name (or its absence) held for less than this is not worth a step. */
const SHORT_NAME = 40;
/** Shorter stairs are mentioned in the step they are in. */
const LONG_STAIRS = 15;
/** Below this, degrees, one goes straight on, unless another way at the junction goes straighter. */
const STRAIGHT = 45;
const FORK = 25;

const RAD = Math.PI / 180;

/** Metres east and north from a to b. */
function offset(a, b) {
	return [(b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD) * 111_195, (b[1] - a[1]) * 111_195];
}
const length = (a, b) => Math.hypot(...offset(a, b));
/** Degrees clockwise from north. */
const bearing = (a, b) => {
	const [x, y] = offset(a, b);
	return (Math.atan2(x, y) / RAD + 360) % 360;
};
/** -180…180, right positive. */
const difference = (from, to) => ((to - from + 540) % 360) - 180;

/** @returns {Turn} */
export function turnOf(angle) {
	const size = Math.abs(angle);
	if (size > 160) return 'back';
	const side = angle < 0 ? 'left' : 'right';
	if (size < FORK) return 'straight';
	if (size < 50) return `slight-${side}`;
	return size > 130 ? `sharp-${side}` : side;
}

/** The way an outdoor edge belongs to; its id is `edge:osm:<way>/<piece>` or `edge:outdoor:<way>/<piece>`. */
export const wayOf = (edgeId) => /^edge:(?:osm|outdoor):(.+)\/\d+$/.exec(edgeId)?.[1];

const linePositions = (geometry) => (geometry.type === 'LineString' ? geometry.coordinates : geometry.coordinates.flat());

/** The leg as one line with the distance of every position, and what each stretch of it is. */
function trace(graph, leg, names) {
	const points = [];
	const at = [];
	const stretches = [];
	for (const segment of leg.segments) {
		const edge = graph.edgeById.get(segment.edgeId);
		const start = at.at(-1) ?? 0;
		for (const p of linePositions(segment.geometry)) {
			const last = points.at(-1);
			const step = last ? length(last, p) : 0;
			if (last && step === 0) continue;
			points.push(p);
			at.push((at.at(-1) ?? 0) + step);
		}
		const end = at.at(-1) ?? 0;
		if (end === start) continue;
		// The straight link between an entrance and the nearest way is not a way of its own.
		const link = edge?.mode !== 'outdoor';
		const way = edge?.highway === 'steps' ? 'stairs' : !edge?.highway || PATHS.has(edge.highway) ? 'path' : 'road';
		stretches.push({ edge, start, end, link, way, name: names?.get(wayOf(segment.edgeId) ?? '') });
	}
	return { points, at, stretches, total: at.at(-1) ?? 0 };
}

/** The building's name rather than the label, which names the entrance; a point on the map has only coordinates, not worth saying. */
const placeName = (graph, end) => (end.buildingId && graph.buildings?.find((b) => b.id === end.buildingId)?.name) || (end.nodeId && end.label) || undefined;

/** Position at a distance along the line. */
function positionAt({ points, at }, d) {
	let i = 1;
	while (i < at.length - 1 && at[i] < d) i += 1;
	const share = Math.min(1, Math.max(0, (d - at[i - 1]) / (at[i] - at[i - 1])));
	return [0, 1].map((k) => points[i - 1][k] + (points[i][k] - points[i - 1][k]) * share);
}

/** Whether another way at the junction between two stretches goes straighter on than the route does. */
function straighterWay(graph, a, b, before, angle) {
	const node = [a.edge?.from, a.edge?.to].find((id) => id !== undefined && (id === b.edge?.from || id === b.edge?.to));
	return (graph.adjacency.get(node) ?? []).some(({ edge }) => {
		if (edge === a.edge || edge === b.edge || edge.mode !== 'outdoor' || !edge.geometry) return false;
		const line = linePositions(edge.geometry);
		const away = edge.from === node ? line : [...line].reverse();
		let reach = 0;
		let i = 1;
		while (i < away.length - 1 && (reach += length(away[i - 1], away[i])) < LOOK) i += 1;
		return Math.abs(difference(before, bearing(away[0], away[i]))) < Math.abs(angle) - 10;
	});
}

/**
 * What to say of an indoor leg that is a point rather than a way, instead of "walk 0 m":
 * two buildings that touch meet there, or nothing at all happens. Null when the leg has a length.
 * @param {any} leg
 * @returns {{ kind: 'enter', fromId: string, buildingId: string, floor?: string } | { kind: 'nothing' } | null}
 */
export function pointLeg(leg) {
	const kind = leg.directions?.length === 1 ? leg.directions[0].kind : undefined;
	if ((kind !== 'follow-network' && kind !== 'walk-indoors') || Math.round(leg.distanceMeters) > 0) return null;
	const [from, to] = [leg.from.buildingId, leg.to.buildingId];
	return from && to && from !== to ? { kind: 'enter', fromId: from, buildingId: to, floor: leg.to.floor } : { kind: 'nothing' };
}

/**
 * How to sum up a route without a distance worth saying, or null when it has one. Without a
 * floor a building is all of its floors, so the way between two that touch has no length.
 * `floors`: only up or down; `joined`: from one building into the next; `same-building` and
 * `same-place`: already there.
 * @param {any} route
 * @returns {'floors' | 'joined' | 'same-building' | 'same-place' | null}
 */
export function shortRoute(route) {
	if (Math.round(route.distanceMeters) > 0) return null;
	const { origin, destination } = route;
	// A new name for the same level is not a way up or down.
	if (route.legs.some((leg) => leg.directions?.some((d) => d.kind.startsWith('take-') || d.kind.startsWith('change-floor')))) return 'floors';
	if (origin.kind !== 'building' || destination.kind !== 'building') return 'same-place';
	return origin.buildingId === destination.buildingId ? 'same-building' : 'joined';
}

/**
 * The steps of one outdoor leg, or null when it cannot be split (from an external
 * provider, or no length).
 * @param {any} graph from loadRouteGraph
 * @param {any} leg
 * @param {Map<string, string> | null} names street name of each way
 * @param {{ first?: boolean, arrive?: boolean }} [options] `first`: name the place it starts from; `arrive`: end with an arrival
 * @returns {OutdoorStep[] | null}
 */
export function outdoorSteps(graph, leg, names, { first = true, arrive = true } = {}) {
	if (leg.source !== 'local' || !leg.segments?.length || (leg.mode !== 'outdoor-walk' && leg.mode !== 'outdoor-connector')) return null;
	const line = trace(graph, leg, names);
	const ways = line.stretches.filter((s) => !s.link);
	if (!ways.length || line.total < 1) return null;

	// Where a step could begin. A turn can take some metres (`from` to `to`), such as across a road.
	let cuts = [];
	for (let i = 1; i < ways.length; i += 1) {
		const [a, b] = [ways[i - 1], ways[i]];
		cuts.push({ from: a.end, to: b.start, a, b, fork: false });
	}

	const between = (from, to) => ways.map((s) => ({ ...s, meters: Math.min(s.end, to) - Math.max(s.start, from) })).filter((s) => s.meters > 0);
	/** What one walks on for most of a part of the way. */
	const describe = (from, to) => {
		const parts = between(from, to);
		const share = (key) => {
			const sums = new Map();
			for (const part of parts) sums.set(part[key], (sums.get(part[key]) ?? 0) + part.meters);
			return [...sums].sort((x, y) => y[1] - x[1])[0]?.[0];
		};
		const way = share('way') ?? 'path';
		return { way, name: way === 'stairs' ? undefined : share('name'), stairs: way !== 'stairs' && parts.some((p) => p.way === 'stairs') };
	};
	const heading = (from, to) => bearing(positionAt(line, from), positionAt(line, to));
	const angleAt = (i) => {
		const cut = cuts[i];
		const before = heading(Math.max(cuts[i - 1]?.to ?? 0, cut.from - LOOK), cut.from);
		const after = heading(cut.to, Math.min(cuts[i + 1]?.from ?? line.total, cut.to + LOOK));
		return { before, angle: difference(before, after) };
	};

	// Long stairs always stand alone.
	const stairsOf = (s) => {
		if (s.way !== 'stairs') return 0;
		const i = ways.indexOf(s);
		let [j, k] = [i, i];
		while (ways[j - 1]?.way === 'stairs') j -= 1;
		while (ways[k + 1]?.way === 'stairs') k += 1;
		return ways[k].end - ways[j].start;
	};
	for (const cut of cuts) cut.stairs = stairsOf(cut.a) >= LONG_STAIRS !== stairsOf(cut.b) >= LONG_STAIRS;

	// First drop the junctions where one just follows the way. Neighbouring junctions are
	// close together, so directions are measured on the whole line here, not between cuts.
	cuts = cuts.filter((cut) => {
		const before = heading(Math.max(0, cut.from - LOOK), cut.from);
		const angle = difference(before, heading(cut.to, Math.min(line.total, cut.to + LOOK)));
		const node = [cut.a.edge.from, cut.a.edge.to].find((id) => id === cut.b.edge.from || id === cut.b.edge.to);
		const choice = (graph.adjacency.get(node) ?? []).filter(({ edge }) => edge.mode === 'outdoor').length > 2;
		cut.fork = Math.abs(angle) >= FORK && choice && straighterWay(graph, cut.a, cut.b, before, angle);
		cut.choice = choice;
		return cut.stairs || cut.a.name !== cut.b.name || (choice && (cut.fork || Math.abs(angle) >= STRAIGHT));
	});

	const isTurn = (i) => {
		const size = Math.abs(angleAt(i).angle);
		return size >= STRAIGHT ? cuts[i].choice : cuts[i].fork && size >= FORK;
	};
	const merge = (i) => {
		const [x, y] = [cuts[i], cuts[i + 1]];
		cuts.splice(i, 2, { from: x.from, to: y.to, a: x.a, b: y.b, stairs: x.stairs !== y.stairs, fork: x.fork || y.fork, choice: x.choice || y.choice });
	};

	// Then join what is too short to be a step, shortest first.
	for (;;) {
		let shortest = -1;
		let least = Infinity;
		for (let i = 0; i + 1 < cuts.length; i += 1) {
			const meters = cuts[i + 1].from - cuts[i].to;
			if (cuts[i].stairs && cuts[i + 1].stairs) continue;
			if (meters < (isTurn(i) || isTurn(i + 1) ? SHORT : SHORT_NAME) && meters < least) [shortest, least] = [i, meters];
		}
		if (shortest >= 0) {
			merge(shortest);
			continue;
		}
		// Nothing changes here (any more): one step.
		const idle = cuts.findIndex((cut, i) => {
			if (cut.stairs || isTurn(i)) return false;
			const before = describe(cuts[i - 1]?.to ?? 0, cut.from);
			const after = describe(cut.to, cuts[i + 1]?.from ?? line.total);
			const ends = Math.min(cut.from - (cuts[i - 1]?.to ?? 0), (cuts[i + 1]?.from ?? line.total) - cut.to);
			return before.name === after.name || ends < SHORT_NAME;
		});
		if (idle < 0) break;
		cuts.splice(idle, 1);
	}
	// A few metres before the first turn or after leaving the building say nothing about the way.
	const begin = cuts.length && !cuts[0].stairs && cuts[0].from < SHORT ? cuts.shift().to : 0;

	const steps = [];
	const starts = [begin, ...cuts.map((cut) => cut.to)];
	const ends = [...cuts.map((cut) => cut.from), line.total];
	let previous;
	starts.forEach((from, i) => {
		const what = describe(from, ends[i]);
		// The way to the next turn, so that the steps add up to the whole walk.
		const meters = (i + 1 < starts.length ? starts[i + 1] : line.total) - (i ? from : 0);
		if (i === 0) {
			const start = Math.max(ways[0].start, from);
			steps.push({ kind: 'start', heading: Math.round(heading(start, Math.min(ends[0], start + 2 * LOOK)) / 45) % 8, ...what, meters, from: first ? placeName(graph, leg.from) : undefined });
		} else {
			// Where a new name starts in a bend, the bend is said too, though there is no other way to go.
			const { angle } = angleAt(i - 1);
			steps.push({ kind: 'turn', turn: turnOf(isTurn(i - 1) || Math.abs(angle) >= STRAIGHT ? angle : 0), ...what, sameName: what.name !== undefined && what.name === previous, meters });
		}
		previous = what.name;
	});
	if (arrive) steps.push({ kind: 'arrive', at: placeName(graph, leg.to) });
	return steps;
}
