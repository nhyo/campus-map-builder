// Sorts out buildings without a name. Most of them need none: they are parts of a named
// building, bicycle sheds, or small houses in a named garden. What is left goes to a list
// for a person (or an AI) to confirm with sources. Nothing is guessed from numbering or
// from neighbours.

import type { Coord } from '../routing/geometry.ts';
import { insidePolygon, ringsOf } from '../routing/geometry.ts';
import { both, type Bilingual } from '../text.ts';
import type { Lang } from '../report/issues.ts';

export interface NamedFeature {
	geometry: { type: string; coordinates?: unknown } | null;
	properties: Record<string, unknown> | null;
}

/**
 * People write `confirmed` rows, and `checked` ones for buildings they looked up without
 * finding a name; both are kept. The others are worked out each time.
 */
export const AUTOMATIC = ['part', 'function', 'address', 'occupant', 'area', 'qualified'] as const;
export type NameStatus = 'confirmed' | 'checked' | (typeof AUTOMATIC)[number];

export interface NameRow {
	osmId: string;
	status: NameStatus | string;
	name?: string;
	partOf?: string;
	evidence?: string;
	source?: string;
	[key: string]: unknown;
}

export interface PendingRow {
	osmId: string;
	m2: number;
	center: Coord;
	building?: unknown;
	/** Named places inside the outline: clues, not names of the building. */
	places: string[];
	/** Named buildings inside this one. */
	contains: string[];
	area?: string;
}

export interface NamesResult {
	rows: NameRow[];
	pending: PendingRow[];
	counts: { buildings: number; unnamed: number; confirmed: number; checked: number; part: number; function: number; address: number; occupant: number; area: number; open: number; qualified: number };
	/** Names that several buildings still share. */
	sameName: { name: string; count: number }[];
	warnings: Bilingual[];
}

const FUNCTIONS: Record<string, Bilingual> = {
	bicycle_parking: both('自行车棚', 'Bicycle parking'),
	toilets: both('公共厕所', 'Toilets'),
	shelter: both('凉亭或棚', 'Shelter'),
	shower: both('浴室', 'Showers'),
	fuel: both('加油站', 'Fuel station'),
	parking: both('停车楼', 'Car park'),
	greenhouse: both('温室', 'Greenhouse'),
	roof: both('顶棚', 'Roof'),
	garage: both('车库', 'Garage'),
	garages: both('车库', 'Garages'),
	shed: both('棚屋', 'Shed'),
	carport: both('车棚', 'Carport'),
	grandstand: both('看台', 'Grandstand')
};
/** Tags of an area that can say where a building is. */
const AREA_TAGS = ['leisure', 'landuse', 'place', 'amenity', 'tourism', 'historic'];
/** Overlap at which one outline counts as inside another. */
const INSIDE = 0.8;
const GRID = 25;

interface Shape {
	id: string;
	name: string;
	tags: Record<string, unknown>;
	geometry: NamedFeature['geometry'];
	box: [number, number, number, number];
	grid: Coord[];
	m2: number;
}

/** A grid of points inside the outline: enough to compare areas and overlaps. */
function shapeOf(feature: NamedFeature): Shape {
	const points = ringsOf(feature.geometry).flatMap((polygon) => polygon[0]!);
	const xs = points.map((p) => p[0]);
	const ys = points.map((p) => p[1]);
	const [w, s, e, n] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
	const grid: Coord[] = [];
	for (let i = 0.5; i < GRID; i += 1) {
		for (let j = 0.5; j < GRID; j += 1) {
			const p: Coord = [w + ((e - w) * i) / GRID, s + ((n - s) * j) / GRID];
			if (insidePolygon(p, feature.geometry)) grid.push(p);
		}
	}
	const tags = feature.properties ?? {};
	const m2 = (grid.length / GRID ** 2) * (e - w) * 111_320 * Math.cos((s * Math.PI) / 180) * (n - s) * 110_574;
	return { id: String(tags.osmId ?? ''), name: String(tags.name ?? '').trim(), tags, geometry: feature.geometry, box: [w, s, e, n], grid, m2: Math.round(m2) };
}

/** Share of `a` that lies in `b`. */
function share(a: Shape, b: Shape): number {
	if (!a.grid.length || a.box[0] > b.box[2] || a.box[2] < b.box[0] || a.box[1] > b.box[3] || a.box[3] < b.box[1]) return 0;
	return a.grid.filter((p) => insidePolygon(p, b.geometry)).length / a.grid.length;
}

/**
 * The building's own address: its house name, or a neighbourhood with a block number
 * ("东中区" + "24栋"). A street with a house number is not used: a whole campus often
 * shares one.
 */
function addressOf(tags: Record<string, unknown>): { name: string; keys: string[] } | null {
	const first = (...keys: string[]) => keys.map((key) => ({ key, value: String(tags[key] ?? '').trim() })).find(({ value }) => value);
	const house = first('addr:housename');
	if (house) return { name: house.value, keys: [house.key] };
	const place = first('addr:neighbourhood', 'addr:place');
	const block = first('addr:unit', 'addr:block', 'addr:housenumber');
	if (!place || !block) return null;
	const gap = /\p{Script=Han}$/u.test(place.value) || /^\p{Script=Han}/u.test(block.value) ? '' : ' ';
	return { name: `${place.value}${gap}${block.value}`, keys: [place.key, block.key] };
}

/** A corner-independent point to look at on a map: the inside point nearest the middle. */
function centerOf(shape: Shape): Coord {
	const [w, s, e, n] = shape.box;
	const middle: Coord = [(w + e) / 2, (s + n) / 2];
	const far = (p: Coord) => (p[0] - middle[0]) ** 2 + (p[1] - middle[1]) ** 2;
	const best = shape.grid.reduce((a, b) => (far(b) < far(a) ? b : a), shape.grid[0] ?? middle);
	return [Number(best[0].toFixed(6)), Number(best[1].toFixed(6))];
}

export function completeNames(buildings: NamedFeature[], places: NamedFeature[], previous: NameRow[], lang: Lang): NamesResult {
	const shapes = buildings.map(shapeOf);
	const ids = new Set(shapes.map((b) => b.id));
	const kept = new Map(previous.filter((row) => !(AUTOMATIC as readonly string[]).includes(row.status)).map((row) => [row.osmId, row]));
	const warnings: Bilingual[] = [];
	for (const row of kept.values()) {
		if (!ids.has(row.osmId)) warnings.push(both(`${row.osmId}（${row.name ?? row.partOf ?? ''}）不在建筑数据里，已保留`, `${row.osmId} (${row.name ?? row.partOf ?? ''}) is not in the building data; the row is kept`));
		if (row.status === 'confirmed' && (!row.evidence || !row.source)) warnings.push(both(`${row.osmId}：confirmed 要写明 evidence 和 source`, `${row.osmId}: a confirmed row needs evidence and source`));
	}

	const nameOf = (b: Shape) => (kept.get(b.id)?.status === 'checked' ? b.name : (kept.get(b.id)?.name ?? b.name));
	const named = shapes.filter((b) => nameOf(b));
	const points = places.filter((p) => p.geometry?.type === 'Point' && p.properties?.name);
	const areas = places
		.filter((p) => ringsOf(p.geometry).length && p.properties?.name && !p.properties.natural && !p.properties.water && AREA_TAGS.some((tag) => p.properties![tag]))
		.map(shapeOf)
		// An area around much of the campus does not tell buildings apart.
		.filter((a) => a.grid.length && shapes.filter((b) => share(b, a) > INSIDE).length <= Math.max(1, shapes.length / 3));
	const areaOf = (b: Shape) => areas.filter((a) => a.m2 > b.m2 && share(b, a) > INSIDE).sort((x, y) => x.m2 - y.m2)[0];

	const rows: NameRow[] = [...kept.values()];
	const pending: PendingRow[] = [];
	const unnamed = shapes.filter((b) => !b.name);
	const counts = { buildings: shapes.length, unnamed: unnamed.length, confirmed: 0, checked: 0, part: 0, function: 0, address: 0, occupant: 0, area: 0, open: 0, qualified: 0 };
	const inArea = (area: Shape) => both(`${area.name}内建筑（名称待补）`, `Building in ${area.name} (name unknown)`)[lang];
	for (const b of unnamed) {
		const own = kept.get(b.id);
		if (own?.status === 'checked') {
			counts.checked += 1;
			const area = areaOf(b);
			if (area) rows[rows.indexOf(own)] = { ...own, name: inArea(area) };
			continue;
		}
		if (own) {
			counts.confirmed += 1;
			continue;
		}
		const add = (status: Exclude<(typeof AUTOMATIC)[number], 'qualified'>, row: Partial<NameRow>) => {
			counts[status] += 1;
			rows.push({ osmId: b.id, status, ...row });
		};
		const host = named.map((n) => ({ n, part: share(b, n) })).filter(({ part }) => part >= INSIDE).sort((x, y) => y.part - x.part)[0]?.n;
		if (host) {
			add('part', { partOf: kept.get(host.id)?.partOf ?? host.id, evidence: `inside ${host.id} ${nameOf(host)}` });
			continue;
		}
		const key = (['amenity', 'building'] as const).find((tag) => Object.hasOwn(FUNCTIONS, String(b.tags[tag])));
		if (key) {
			add('function', { name: FUNCTIONS[String(b.tags[key])]![lang], evidence: `${key}=${String(b.tags[key])}` });
			continue;
		}
		const address = addressOf(b.tags);
		if (address) {
			add('address', { name: address.name, evidence: address.keys.map((k) => `${k}=${String(b.tags[k])}`).join(', ') });
			continue;
		}
		const inner = points.filter((p) => insidePolygon(p.geometry!.coordinates as Coord, b.geometry));
		const contains = named.filter((n) => share(n, b) >= INSIDE).map(nameOf);
		const only = inner.length === 1 && !contains.length ? inner[0]!.properties! : null;
		if (only?.office) {
			add('occupant', { name: String(only.name), evidence: `the only named place inside: ${String(only.osmId)}` });
			continue;
		}
		const area = areaOf(b);
		if (area) add('area', { name: inArea(area), evidence: `inside ${area.id}` });
		else counts.open += 1;
		pending.push({ osmId: b.id, m2: b.m2, center: centerOf(b), building: b.tags.building, places: inner.map((p) => String(p.properties!.name)), contains, ...(area ? { area: area.name } : {}) });
	}
	pending.sort((a, b) => b.m2 - a.m2);

	const sameName: NamesResult['sameName'] = [];
	for (const [name, list] of Map.groupBy(rows.filter((row) => row.status === 'address'), (row) => row.name!)) {
		if (list.length > 1) sameName.push({ name, count: list.length });
	}
	for (const [name, list] of Map.groupBy(shapes.filter((b) => b.name && !kept.has(b.id)), (b) => b.name)) {
		if (list.length < 2) continue;
		const labels = list.map((b) => areaOf(b)?.name);
		// All in one area, or in none: its name would not tell them apart.
		if (new Set(labels).size === 1) {
			sameName.push({ name, count: list.length });
			continue;
		}
		let plain = 0;
		const left: string[] = [];
		list.forEach((b, i) => {
			const label = labels[i];
			if (!label || name.includes(label)) {
				plain += 1;
				return;
			}
			if (labels.filter((l) => l === label).length > 1) left.push(label);
			const full = lang === 'zh-CN' ? `${label}${name}` : `${label} ${name}`;
			rows.push({ osmId: b.id, status: 'qualified', name: full, evidence: `${list.length} buildings are called ${name}` });
			counts.qualified += 1;
		});
		if (plain > 1) sameName.push({ name, count: plain });
		for (const [label, same] of Map.groupBy(left, (l) => l)) sameName.push({ name: lang === 'zh-CN' ? `${label}${name}` : `${label} ${name}`, count: same.length });
	}
	return { rows, pending, counts, sameName, warnings };
}
