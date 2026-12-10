// Compares two data sets: display layers feature by feature, routing files record by
// record, and routes planned on both with umn-campus-map's planner. Generation times
// (convertedAt, generatedAt) are never differences.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRouteGraph, parseRouteData, planHybridRoute, validatePlannedRoute, type PlannedRoute, type RouteGraph } from 'umn-campus-map/routing/core';
import { LAYERS, LAYER_FILES, type LayerName } from '../config/types.ts';
import type { DatasetLocation } from '../validate/dataset.ts';

const IGNORED = new Set(['convertedAt', 'generatedAt']);
const NEUTRAL = ['buildingId', 'floor', 'buildingName', 'featureId'] as const;
const json = (value: unknown) => JSON.stringify(value);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

export interface FieldDifference {
	field: string;
	count: number;
	/** First record that differs: id, value in A, value in B (shortened). */
	example: { id: string; a: string; b: string };
}

const short = (value: unknown) => {
	const text = json(value) ?? 'undefined';
	return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};

/** Field-by-field differences between two lists of records matched by id. */
function compareRecords(a: Map<string, Record<string, unknown>>, b: Map<string, Record<string, unknown>>, fields?: readonly string[]) {
	const onlyA = [...a.keys()].filter((id) => !b.has(id));
	const onlyB = [...b.keys()].filter((id) => !a.has(id));
	const diffs = new Map<string, FieldDifference>();
	let changed = 0;
	let identical = 0;
	for (const [id, ra] of a) {
		const rb = b.get(id);
		if (!rb) continue;
		const keys = fields ?? [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter((k) => !IGNORED.has(k));
		let same = true;
		for (const key of keys) {
			if (json(ra[key]) === json(rb[key])) continue;
			same = false;
			const entry = diffs.get(key) ?? { field: key, count: 0, example: { id, a: short(ra[key]), b: short(rb[key]) } };
			entry.count += 1;
			diffs.set(key, entry);
		}
		if (same) identical += 1;
		else changed += 1;
	}
	return { onlyA, onlyB, changed, identical, fields: [...diffs.values()].sort((x, y) => y.count - x.count) };
}

// ---------------------------------------------------------------------------
// Display data

export interface DisplayLayerComparison {
	layer: LayerName;
	countA: number;
	countB: number;
	/** How features were matched. */
	key: 'featureId' | 'OBJECTID' | 'position';
	onlyA: string[];
	onlyB: string[];
	identical: number;
	changed: number;
	fields: FieldDifference[];
}

export function compareDisplay(a: DatasetLocation, b: DatasetLocation): DisplayLayerComparison[] {
	return LAYERS.map((layer) => {
		const read = (dir: string) => {
			const path = join(dir, LAYER_FILES[layer]);
			return existsSync(path) ? ((readJson(path).features ?? []) as { geometry: unknown; properties: Record<string, unknown> | null }[]) : [];
		};
		const fa = read(a.displayDir);
		const fb = read(b.displayDir);
		const all = [...fa, ...fb];
		const key: DisplayLayerComparison['key'] = all.every((f) => f.properties?.featureId != null)
			? 'featureId'
			: all.every((f) => f.properties?.OBJECTID != null)
				? 'OBJECTID'
				: 'position';
		const index = (list: typeof fa) =>
			new Map(
				list.map((f, i) => [
					key === 'position' ? String(i) : String(f.properties![key]),
					{ ...Object.fromEntries(NEUTRAL.map((k) => [k, f.properties?.[k]])), geometry: f.geometry } as Record<string, unknown>
				])
			);
		const result = compareRecords(index(fa), index(fb), [...NEUTRAL, 'geometry']);
		return { layer, countA: fa.length, countB: fb.length, key, ...result };
	});
}

// ---------------------------------------------------------------------------
// Routing data

export interface RoutingFileComparison {
	file: string;
	countA: number;
	countB: number;
	onlyA: string[];
	onlyB: string[];
	identical: number;
	changed: number;
	fields: FieldDifference[];
}

export interface CountComparison {
	group: string;
	kind: string;
	a: number;
	b: number;
}

export interface RoutingComparison {
	counts: CountComparison[];
	files: RoutingFileComparison[];
	manifest: FieldDifference[];
}

type Raw = Record<string, any>;

export function readRoutingFiles(dir: string): Raw {
	const manifest = readJson(join(dir, 'manifest.json'));
	const raw: Raw = { manifest };
	for (const [key, name] of Object.entries(manifest.files as Record<string, string>)) {
		const path = join(dir, name);
		if (existsSync(path)) raw[key] = readJson(path);
	}
	return raw;
}

const FILE_KEYS: Record<string, (record: any) => string> = {
	nodes: (f) => f.properties.id,
	edges: (f) => f.properties.id,
	accessPoints: (f) => f.properties.id,
	verticalConnectors: (f) => f.properties.id,
	segmentAttributes: (r) => r.segmentId,
	routeStatus: (r) => `${r.targetType}:${r.targetId}`,
	buildings: (r) => r.id
};

function recordsOf(raw: Raw, key: string): Map<string, Record<string, unknown>> {
	const data = raw[key];
	if (!data) return new Map();
	if (key === 'outdoorNetwork') {
		const rows = (data.edges ?? []) as unknown[][];
		return new Map(rows.map((row) => [`${row[0]}/${row[1]}`, Object.fromEntries((data.columns as string[]).map((c, i) => [c, row[i]]))]));
	}
	const list = (data.features ?? data) as any[];
	const generatedAt = raw.manifest?.generatedAt;
	return new Map(
		list.map((item) => {
			const id = FILE_KEYS[key]!(item);
			let record = item.properties ? { ...item.properties, geometry: item.geometry } : item;
			// Status records dated with the generation time: that date is not a difference.
			if (key === 'routeStatus' && record.updatedAt === generatedAt) record = { ...record, updatedAt: undefined };
			return [String(id), record];
		})
	);
}

export function compareRouting(a: Raw, b: Raw): RoutingComparison {
	const counts: CountComparison[] = [];
	for (const group of ['nodesByType', 'edgesByMode', 'verticalConnectorsByType', 'accessPointsByType'] as const) {
		const ca = (a.manifest.counts?.[group] ?? {}) as Record<string, number>;
		const cb = (b.manifest.counts?.[group] ?? {}) as Record<string, number>;
		for (const kind of [...new Set([...Object.keys(cb), ...Object.keys(ca)])]) counts.push({ group, kind, a: ca[kind] ?? 0, b: cb[kind] ?? 0 });
	}
	for (const key of ['nodes', 'edges', 'segments', 'accessPoints', 'verticalConnectors', 'routingBuildings', 'outdoorNodes', 'outdoorEdges', 'networkComponents', 'indoorNetworkComponents']) {
		counts.push({ group: 'total', kind: key, a: Number(a.manifest.counts?.[key] ?? 0), b: Number(b.manifest.counts?.[key] ?? 0) });
	}
	const files: RoutingFileComparison[] = [];
	for (const key of ['nodes', 'edges', 'accessPoints', 'verticalConnectors', 'segmentAttributes', 'routeStatus', 'buildings', 'outdoorNetwork']) {
		const ra = recordsOf(a, key);
		const rb = recordsOf(b, key);
		files.push({ file: key, countA: ra.size, countB: rb.size, ...compareRecords(ra, rb) });
	}
	// Manifest: every top-level key but the counts (compared above) and generation times.
	const ma = { ...a.manifest, counts: undefined };
	const mb = { ...b.manifest, counts: undefined };
	const manifest = compareRecords(new Map([['manifest', ma]]), new Map([['manifest', mb]])).fields;
	return { counts, files, manifest };
}

// ---------------------------------------------------------------------------
// Routes

export interface RouteCase {
	name: string;
	origin: { buildingId: string; floor?: string };
	destination: { buildingId: string; floor?: string };
	preferences?: Record<string, unknown>;
	allowFullExternalFallback?: boolean;
}

export interface RouteSummary {
	status: PlannedRoute['status'];
	strategy: string;
	distanceMeters: number;
	floors: string[];
	legModes: string[];
	valid: boolean;
	/** reasonDetails kinds, or the error code. */
	why?: string[];
}

export interface RouteComparison {
	case: RouteCase;
	a: RouteSummary;
	b: RouteSummary;
	same: boolean;
	differences: string[];
}

export const graphOf = (raw: Raw): RouteGraph => buildRouteGraph(parseRouteData(raw as never));

async function summarize(graph: RouteGraph, c: RouteCase): Promise<RouteSummary> {
	const route = await planHybridRoute({
		graph,
		origin: c.origin,
		destination: c.destination,
		preferences: c.preferences as never,
		allowFullExternalFallback: c.allowFullExternalFallback
	});
	const ok = route.status === 'success';
	return {
		status: route.status,
		strategy: route.routeStrategy,
		distanceMeters: Math.round(route.distanceMeters * 10) / 10,
		floors: route.floors,
		legModes: route.legs.map((l) => l.mode),
		valid: ok ? validatePlannedRoute(graph, route).ok : true,
		why: ok ? undefined : (route.reasonDetails?.map((r) => r.kind) ?? (route.error ? [route.error.code] : undefined))
	};
}

/** Distances within 0.5 % (or 1 m) count as equal; everything else must match. */
export async function compareRoutes(a: RouteGraph, b: RouteGraph, cases: RouteCase[]): Promise<RouteComparison[]> {
	const out: RouteComparison[] = [];
	for (const c of cases) {
		const [sa, sb] = [await summarize(a, c), await summarize(b, c)];
		const differences: string[] = [];
		if (sa.status !== sb.status) differences.push('status');
		if (sa.strategy !== sb.strategy) differences.push('strategy');
		if (Math.abs(sa.distanceMeters - sb.distanceMeters) > Math.max(1, sb.distanceMeters * 0.005)) differences.push('distance');
		if (json(sa.floors) !== json(sb.floors)) differences.push('floors');
		if (json(sa.legModes) !== json(sb.legModes)) differences.push('legModes');
		if (sa.valid !== sb.valid) differences.push('valid');
		if (json(sa.why) !== json(sb.why)) differences.push('why');
		out.push({ case: c, a: sa, b: sb, same: differences.length === 0, differences });
	}
	return out;
}

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number) {
	let t = seed >>> 0;
	return () => {
		t = (t + 0x6d2b79f5) >>> 0;
		let r = Math.imul(t ^ (t >>> 15), 1 | t);
		r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
		return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
	};
}

/** `count` building pairs drawn with a fixed seed from the buildings both data sets have. */
export function sampleRouteCases(a: RouteGraph, b: RouteGraph, count: number, seed = 1): RouteCase[] {
	const inB = new Set((b.buildings ?? []).map((x) => x.id));
	const ids = (a.buildings ?? []).map((x) => x.id).filter((id) => inB.has(id)).sort();
	const next = random(seed);
	const cases: RouteCase[] = [];
	for (let i = 0; i < count && ids.length > 1; i += 1) {
		const from = ids[Math.floor(next() * ids.length)]!;
		let to = ids[Math.floor(next() * ids.length)]!;
		if (to === from) to = ids[(ids.indexOf(from) + 1) % ids.length]!;
		cases.push({ name: `sample ${i + 1}: ${from} → ${to}`, origin: { buildingId: from }, destination: { buildingId: to }, allowFullExternalFallback: true });
	}
	return cases;
}
