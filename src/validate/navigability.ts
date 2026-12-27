// Can people get from any building to any other? Plans real routes with the planner and the
// settings the site uses. One route takes up to 0.1 s on a large campus, so not every pair is
// planned: buildings with the main outdoor paths at every door are counted and checked with a
// fixed sample; for every other building routes are planned to the nearest and farthest of them.

import { checkEdge, planHybridRoute, resolveRouteEndpoint, validatePlannedRoute, EndpointError, type RouteGraph } from 'umn-campus-map/routing/core';
import { METERS_PER_DEGREE_LAT, haversine, metersPerDegreeLng } from '../geo/basic.ts';
import { seededRandom } from '../random.ts';
import { both } from '../text.ts';
import type { ReportSection } from '../report/write.ts';
import type { IssueList } from '../report/issues.ts';

/** Routes planned inside the main network. */
export const SAMPLE_ROUTES = 50;
/** For long outdoor walks the planner takes only paths this close to a door (its default). */
const PLANNER_SNAP_METERS = 60;

export interface BuildingRef {
	id: string;
	name: string;
}

export interface Navigability {
	/** Buildings in the routing data. */
	buildings: number;
	/** Those with routes to all the others. */
	connected: number;
	/** Routes to some buildings only: a door leads to a stretch of path that ends nearby. */
	limited: BuildingRef[];
	/** No route: an outdoor path is at the door, but it does not lead to the rest. */
	cutOff: BuildingRef[];
	/** No route: not joined to an outdoor path, or too far from it. */
	noPath: BuildingRef[];
	/** Buildings a route cannot even start at. */
	noEntrance: BuildingRef[];
	/** Routes planned inside the main network, and the pairs without a valid route. */
	sampled: number;
	failed: { from: BuildingRef; to: BuildingRef }[];
}

/** Joins ids into connected parts; `find` gives the part an id is in. */
function connectedParts(pairs: Iterable<[string, string]>): (id: string) => string {
	const parent = new Map<string, string>();
	const find = (id: string): string => {
		let root = id;
		while (parent.has(root)) root = parent.get(root)!;
		while (id !== root) {
			const next = parent.get(id)!;
			parent.set(id, root);
			id = next;
		}
		return root;
	};
	for (const [from, to] of pairs) {
		const [a, b] = [find(from), find(to)];
		if (a !== b) parent.set(a, b);
	}
	return find;
}

type Node = RouteGraph['nodes'][number];

/** The parts of the outdoor paths within the planner's reach of a node. */
function pathsNear(graph: RouteGraph, partOf: (id: string) => string): (node: Node) => Set<string> {
	const joined = new Set<string>();
	for (const { from, to } of graph.edges) joined.add(from).add(to);
	const latStep = PLANNER_SNAP_METERS / METERS_PER_DEGREE_LAT;
	const cells = new Map<string, Node[]>();
	const row = (lat: number) => Math.floor(lat / latStep);
	// Every row has its own width, so that a cell is never narrower than the reach.
	const column = (lng: number, r: number) => Math.floor(lng / (PLANNER_SNAP_METERS / metersPerDegreeLng((Math.abs(r) + 1) * latStep)));
	for (const node of graph.nodes) {
		if (node.type !== 'outdoor' || !joined.has(node.id)) continue;
		const r = row(node.lat);
		const key = `${r} ${column(node.lng, r)}`;
		cells.set(key, [...(cells.get(key) ?? []), node]);
	}
	return (node) => {
		const near = new Set<string>();
		for (let r = row(node.lat) - 1; r <= row(node.lat) + 1; r += 1) {
			for (let c = column(node.lng, r) - 1; c <= column(node.lng, r) + 1; c += 1) {
				for (const other of cells.get(`${r} ${c}`) ?? []) {
					if (haversine([node.lng, node.lat], [other.lng, other.lat]) <= PLANNER_SNAP_METERS) near.add(partOf(other.id));
				}
			}
		}
		return near;
	};
}

/** The value in the most sets. */
function mostCommon(sets: Iterable<Set<string>>): string | undefined {
	const count = new Map<string, number>();
	for (const set of sets) for (const value of set) count.set(value, (count.get(value) ?? 0) + 1);
	let best: [string, number] | undefined;
	for (const entry of count) if (!best || entry[1] > best[1]) best = entry;
	return best?.[0];
}

export async function checkNavigability(graph: RouteGraph): Promise<Navigability> {
	const buildings: BuildingRef[] = (graph.buildings ?? []).map(({ id, name }) => ({ id, name: name ?? id })).sort((a, b) => (a.id < b.id ? -1 : 1));
	const result: Navigability = { buildings: buildings.length, connected: 0, limited: [], cutOff: [], noPath: [], noEntrance: [], sampled: 0, failed: [] };

	const usableEdges = graph.edges.filter((edge) => checkEdge(edge).usable);
	const outdoor = (id: string) => graph.nodeById.get(id)?.type === 'outdoor';
	const hasPaths = graph.nodes.some((node) => node.type === 'outdoor');
	const networkOf = connectedParts(usableEdges.map(({ from, to }) => [from, to]));
	const near = pathsNear(graph, connectedParts(usableEdges.filter(({ from, to }) => outdoor(from) && outdoor(to)).map(({ from, to }) => [from, to])));

	const entrances = new Map<string, Node[]>();
	for (const node of graph.nodes) {
		if (node.type === 'entrance' && node.buildingId) entrances.set(node.buildingId, [...(entrances.get(node.buildingId) ?? []), node]);
	}

	// Per building: for each place a route may leave it, the networks it is on.
	const doors = new Map<BuildingRef, Set<string>[]>();
	const places = new Map<BuildingRef, [number, number]>();
	for (const building of buildings) {
		try {
			const { nodeIds, lng, lat } = resolveRouteEndpoint(graph, { buildingId: building.id });
			const own = nodeIds.map((id) => graph.nodeById.get(id)!);
			places.set(building, [lng, lat]);
			// A long walk leaves by the place nearest to its destination, so each of them counts.
			doors.set(building, hasPaths ? [...new Set([...own, ...(entrances.get(building.id) ?? [])])].map(near) : [new Set(nodeIds.map(networkOf))]);
		} catch (error) {
			if (!(error instanceof EndpointError)) throw error;
			result.noEntrance.push(building);
		}
	}
	const usable = [...doors.keys()];
	const union = (building: BuildingRef) => new Set(doors.get(building)!.flatMap((set) => [...set]));
	const network = mostCommon(usable.map(union));
	const sure = usable.filter((building) => doors.get(building)!.every((set) => network !== undefined && set.has(network)));
	const partly = usable.filter((building) => network !== undefined && union(building).has(network));
	const main = [sure, partly, usable].find((list) => list.length) ?? [];
	const counted = new Set(main);
	result.connected = main.length;

	const works = async (from: BuildingRef, to: BuildingRef): Promise<boolean> => {
		const route = await planHybridRoute({ graph, origin: { buildingId: from.id }, destination: { buildingId: to.id }, allowFullExternalFallback: true });
		return route.status === 'success' && validatePlannedRoute(graph, route).ok;
	};

	// Not certain from the network alone: plan to the nearest and to the farthest building of it.
	for (const building of usable) {
		if (counted.has(building)) continue;
		const byDistance = main.map((to) => ({ to, meters: haversine(places.get(building)!, places.get(to)!) })).sort((a, b) => a.meters - b.meters);
		const nearest = await works(building, byDistance[0]!.to);
		const farthest = byDistance.length > 1 ? await works(building, byDistance.at(-1)!.to) : nearest;
		if (nearest && farthest) result.connected += 1;
		else if (nearest || farthest) result.limited.push(building);
		else if (hasPaths && union(building).size) result.cutOff.push(building);
		else result.noPath.push(building);
	}

	if (main.length > 1) {
		const next = seededRandom(1);
		const from = [...main];
		for (let i = from.length - 1; i > 0; i -= 1) {
			const j = Math.floor(next() * (i + 1));
			[from[i], from[j]] = [from[j]!, from[i]!];
		}
		const pairs = main.length * (main.length - 1);
		const seen = new Set<string>();
		for (let i = 0; seen.size < Math.min(SAMPLE_ROUTES, pairs); i += 1) {
			const a = i % from.length;
			// Each building starts a route before any starts a second one, to another place each time.
			const b = (a + 1 + ((Math.floor(next() * (from.length - 1)) + Math.floor(i / from.length)) % (from.length - 1))) % from.length;
			const key = `${a} ${b}`;
			if (seen.has(key)) continue;
			seen.add(key);
			if (!(await works(from[a]!, from[b]!))) result.failed.push({ from: from[a]!, to: from[b]! });
		}
		result.sampled = seen.size;
	}
	return result;
}

const label = ({ id, name }: BuildingRef) => (name === id ? id : `${name} (${id})`);

export function navigabilityIssues(result: Navigability, issues: IssueList): void {
	const lost = result.limited.length + result.cutOff.length + result.noPath.length;
	if (lost) {
		issues.add({
			code: 'building-cut-off',
			severity: 'warning',
			layer: 'routing',
			params: { count: lost, connected: result.connected, limited: result.limited.map(label), cutOff: result.cutOff.map(label), noPath: result.noPath.map(label) }
		});
	}
	if (result.failed.length) {
		issues.add({
			code: 'route-sample-failed',
			severity: 'warning',
			layer: 'routing',
			params: { count: result.failed.length, sampled: result.sampled, samples: result.failed.map(({ from, to }) => `${label(from)} → ${label(to)}`) }
		});
	}
}

/** One line for the terminal. */
export const navigabilityLine = (r: Navigability) =>
	both(
		`导航：${r.connected}/${r.buildings} 栋建筑互相走得通，抽查 ${r.sampled} 条路线，成功 ${r.sampled - r.failed.length} 条`,
		`Navigation: ${r.connected} of ${r.buildings} buildings connect; ${r.sampled - r.failed.length} of ${r.sampled} sampled routes work`
	);

export function navigabilitySection(r: Navigability): ReportSection {
	const row = (zh: string, en: string, value: number) => ({ 'zh-CN': [zh, String(value)], en: [en, String(value)] });
	const names = (zh: string, en: string, refs: BuildingRef[]) => (refs.length ? [both(`${zh}：${refs.map(label).join('、')}`, `${en}: ${refs.map(label).join(', ')}`)] : []);
	return {
		title: both('导航检查', 'Navigation check'),
		table: [
			{ 'zh-CN': ['项目', '数量'], en: ['Item', 'Count'] },
			row('路线数据里的建筑', 'Buildings in the routing data', r.buildings),
			row('互相走得通', 'Connected to each other', r.connected),
			row('只能到一部分建筑', 'Reach only some buildings', r.limited.length),
			row('走不通', 'Cut off', r.cutOff.length + r.noPath.length),
			row('没有可用的入口', 'No usable entrance', r.noEntrance.length),
			row('抽查的路线', 'Sampled routes', r.sampled),
			row('其中失败', 'Of these, failed', r.failed.length)
		],
		notes: [
			...names('只能到一部分建筑', 'Reach only some buildings', r.limited),
			...names('附近的路和主路网不相连', 'The path nearby does not join the main network', r.cutOff),
			...names('没有连到室外路，或离路太远', 'Not joined to an outdoor path, or too far from one', r.noPath),
			...names('没有可用的入口', 'No usable entrance', r.noEntrance),
			both('按网站的默认设置规划，不要求无障碍。只说明能规划出路线，路线是否符合实际仍要抽几条走一遍。', 'Planned with the default settings of the site, without requiring step-free routes. It shows that routes exist; whether they match the real campus still needs a walk along a few of them.')
		]
	};
}
