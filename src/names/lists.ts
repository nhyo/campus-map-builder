// Compares the names on the map with lists of buildings, for example the school's own.
// A list can be plain names, or a GeoJSON file with positions. With positions, outlines are
// paired by where they are, so that a name can also be found, or doubted, by its place.
// The result is a list of clues: nothing here changes the map.

import { geometryToWgs84, type SourceCrs } from '../geo/china.ts';
import type { Coord } from '../routing/geometry.ts';
import { insidePolygon, ringsOf } from '../routing/geometry.ts';
import { shapeOf, share, type NamedFeature, type Shape } from './classify.ts';
import { isDay, nameKey, siteOf } from './sources.ts';

/** An entry of `sources/name-lists.json`: either `names` or `file`. */
export interface NameListSpec {
	url: string;
	date: string;
	publisher?: string;
	names?: string[];
	/** GeoJSON with points or outlines, relative to `sources/`. */
	file?: string;
	/** Property of the file with the name; "name" by default. */
	field?: string;
	crs?: SourceCrs;
}

export interface NameList {
	url: string;
	date: string;
	names: string[];
	/** With positions (WGS 84), only when the list came as a file. */
	located?: { name: string; geometry: NonNullable<NamedFeature['geometry']> }[];
	/** Features of the file far from the buildings, for example on another campus. */
	outside?: number;
}

export interface MapName {
	osmId: string;
	name: string;
	/** Every current name: those in the data, and the confirmed one as its sources write it. */
	names: string[];
	m2: number;
	/** Two independent sources already confirm it. */
	proven: boolean;
}

/** Ready to go into `sources` of a name row. */
interface ListSource {
	url: string;
	name: string;
	date: string;
}

export interface PositionComparison {
	url: string;
	/** The list against the map in metres, from buildings that have the same name in both. */
	shift: { east: number; north: number; pairs: number };
	/** Named buildings with an outline or point of the same name on them. */
	agreed: number;
	/** Named buildings where the list has another name. */
	differs: { osmId: string; name: string; proven: boolean; overlap: number | null; source: ListSource }[];
	/** Unnamed buildings where the list has a name. */
	/** `alsoOn`: buildings that already have this name, so this may be another wing. */
	suggested: { osmId: string; m2: number; overlap: number | null; source: ListSource; alsoOn: string[] }[];
	/** The same name, but somewhere else. */
	moved: { osmId: string; name: string; meters: number }[];
	/** Outlines on the list without any building under them. */
	notDrawn: { name: string; center: Coord }[];
	outside: number;
}

export interface ListComparison {
	/** Names of the lists found on the map, and all of them. */
	found: number;
	listed: number;
	/** On a list, but no building or place on the map has the name. */
	missing: { name: string; url: string }[];
	/** Named buildings that no list has and two sources do not confirm. */
	unlisted: { osmId: string; name: string; m2: number; shared?: number }[];
	/** Named buildings that a list has too. */
	agreed: number;
	positions: PositionComparison[];
}

const CRS: readonly unknown[] = ['GCJ-02', 'BD-09'] satisfies SourceCrs[];
const M_LAT = 110_574;
/** Share of a building that must lie in an outline to call it the same place. */
const ON = 0.5;
/** Buildings with the same name in both that a shift needs; fewer say little. */
const MIN_PAIRS = 3;
/** Features farther than this from all buildings belong to somewhere else, in metres. */
const MARGIN = 300;
const FAR = 60;
/** A building and an entry of the same name count as one place up to here. */
const NEAR = 40;
/** Some maps mark a wing with a tiny outline; below this it is a point, in square metres. */
const TINY = 10;

export function readNameLists(data: unknown): NameListSpec[] {
	if (!Array.isArray(data)) throw new Error('expected a list of { url, date, names } or { url, date, file }');
	data.forEach((list, i) => {
		const site = siteOf(String(list?.url ?? ''));
		const names = Array.isArray(list?.names) && list.names.every((n: unknown) => typeof n === 'string');
		const file = typeof list?.file === 'string' && list.file !== '';
		if (!site || !isDay(list?.date) || (list.names !== undefined) === (list.file !== undefined) || !(names || file)) {
			throw new Error(`entry ${i + 1}: expected { "url": "https://…", "date": "YYYY-MM-DD" } with either "names": ["…"] or "file": "….geojson"`);
		}
		if (list.crs !== undefined && !CRS.includes(list.crs)) throw new Error(`entry ${i + 1}: "crs" is "GCJ-02" or "BD-09"; leave it out for WGS 84`);
		if (site === 'openstreetmap.org') throw new Error(`entry ${i + 1}: the map comes from OpenStreetMap; use another source`);
	});
	return data as NameListSpec[];
}

/** Puts the features of a list file on the map, without those far from the buildings. */
export function locateList(spec: NameListSpec, features: NamedFeature[], buildings: NamedFeature[]): NameList {
	const field = spec.field ?? 'name';
	const named = features.filter((f) => f.geometry && String(f.properties?.[field] ?? '').trim());
	if (!named.length) throw new Error(`${spec.file}: no feature has a geometry and the field "${field}"`);
	const area = boxOf(buildings.flatMap((b) => ringsOf(b.geometry).flatMap((polygon) => polygon[0]!)));
	const [dx, dy] = [MARGIN / metersPerDegree(area[1]), MARGIN / M_LAT];
	const located: NonNullable<NameList['located']> = [];
	for (const feature of named) {
		const type = feature.geometry!.type;
		if (!['Point', 'Polygon', 'MultiPolygon'].includes(type)) throw new Error(`${spec.file}: ${type} is not supported; use points or polygons`);
		const geometry = spec.crs ? geometryToWgs84(feature.geometry as never, spec.crs) : feature.geometry;
		if (!geometry) throw new Error(`${spec.file}: coordinates outside the area of ${spec.crs}`);
		const box = boxOf(pointsOf(geometry as NamedFeature['geometry']));
		if (box[0] > area[2] + dx || box[2] < area[0] - dx || box[1] > area[3] + dy || box[3] < area[1] - dy) continue;
		located.push({ name: String(feature.properties![field]).trim(), geometry: geometry as NonNullable<NamedFeature['geometry']> });
	}
	return { url: spec.url, date: spec.date, names: located.map(({ name }) => name), located, outside: named.length - located.length };
}

const pointsOf = (geometry: NamedFeature['geometry']): Coord[] => (geometry?.type === 'Point' ? [geometry.coordinates as Coord] : ringsOf(geometry).flatMap((polygon) => polygon[0]!));
const metersPerDegree = (lat: number): number => 111_320 * Math.cos((lat * Math.PI) / 180);
const boxOf = (points: Coord[]): [number, number, number, number] => points.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
const median = (values: number[]): number => values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;

/** Middle of an outline by area, so that extra corners do not pull it. */
function middleOf(shape: Shape): Coord {
	if (!shape.grid.length) return [(shape.box[0] + shape.box[2]) / 2, (shape.box[1] + shape.box[3]) / 2];
	const sum = shape.grid.reduce((s, p) => [s[0] + p[0], s[1] + p[1]] as Coord, [0, 0] as Coord);
	return [sum[0] / shape.grid.length, sum[1] / shape.grid.length];
}

const moveBy = (geometry: NonNullable<NamedFeature['geometry']>, [dx, dy]: Coord): NonNullable<NamedFeature['geometry']> => {
	const move = (value: unknown): unknown => (Array.isArray(value) && typeof value[0] === 'number' ? [value[0] + dx, (value[1] as number) + dy] : (value as unknown[]).map(move));
	return { ...geometry, coordinates: move(geometry.coordinates) };
};

function comparePositions(list: NameList, named: MapName[], shapes: Map<string, Shape>, pending: Set<string>): { result: PositionComparison; agreed: Set<string>; elsewhere: Set<string> } {
	const entries = list.located!;
	const countOf = (keys: string[]) => keys.reduce((m, key) => m.set(key, (m.get(key) ?? 0) + 1), new Map<string, number>());
	type Found = { name: string; overlap: number | null; fit: number };
	const inList = countOf(entries.map(({ name }) => nameKey(name)));
	const onMap = countOf(named.flatMap((b) => [...new Set(b.names.map(nameKey))]));
	const lng = metersPerDegree([...shapes.values()][0]?.box[1] ?? 0);
	const middleOfEntry = (geometry: NonNullable<NamedFeature['geometry']>): Coord => (geometry.type === 'Point' ? (geometry.coordinates as Coord) : middleOf(shapeOf({ geometry, properties: {} })));

	// Maps drawn at an angle, or in another datum, are off by much the same everywhere.
	const pairs = named.flatMap((b) => {
		const entry = entries.find(({ name }) => inList.get(nameKey(name)) === 1 && onMap.get(nameKey(name)) === 1 && b.names.some((own) => nameKey(own) === nameKey(name)));
		if (!entry) return [];
		const [from, to] = [middleOf(shapes.get(b.osmId)!), middleOfEntry(entry.geometry)];
		return [{ b, x: to[0] - from[0], y: to[1] - from[1] }];
	});
	const shift: Coord = pairs.length >= MIN_PAIRS ? [median(pairs.map((p) => p.x)), median(pairs.map((p) => p.y))] : [0, 0];
	const placed = entries.map(({ name, geometry }) => {
		const moved = moveBy(geometry, [-shift[0], -shift[1]]);
		const shape = moved.type === 'Point' ? null : shapeOf({ geometry: moved, properties: {} });
		return { name, middle: shape ? middleOf(shape) : (moved.coordinates as Coord), shape: shape && shape.m2 >= TINY ? shape : null };
	});

	/** Entries on a building, the best fit first. An outline of the whole complex comes after that of a wing. */
	const on = (b: Shape): Found[] =>
		placed
			.flatMap(({ name, middle, shape }): Found[] => {
				if (!shape) return insidePolygon(middle, b.geometry) ? [{ name, overlap: null, fit: 0 }] : [];
				const part = share(b, shape);
				return part >= ON ? [{ name, overlap: Number(part.toFixed(2)), fit: (part * b.m2) / (b.m2 + shape.m2 - part * b.m2) }] : [];
			})
			.sort((x, y) => y.fit - x.fit);
	const near = (b: Shape, middle: Coord): boolean => {
		const [x, y] = middleOf(b);
		return Math.hypot((middle[0] - x) * lng, (middle[1] - y) * M_LAT) <= NEAR;
	};
	const source = (name: string): ListSource => ({ url: list.url, name, date: list.date });

	const result: PositionComparison = { url: list.url, shift: { east: Math.round(shift[0] * lng), north: Math.round(shift[1] * M_LAT), pairs: pairs.length }, agreed: 0, differs: [], suggested: [], moved: [], notDrawn: [], outside: list.outside ?? 0 };
	const agreed = new Set<string>();
	const elsewhere = new Set<string>();
	for (const b of named) {
		const shape = shapes.get(b.osmId)!;
		const found = on(shape);
		const keys = new Set(b.names.map(nameKey));
		if ([...found, ...placed.filter(({ middle }) => near(shape, middle))].some(({ name }) => keys.has(nameKey(name)))) agreed.add(b.osmId);
		else if (found[0]) result.differs.push({ osmId: b.osmId, name: b.name, proven: b.proven, overlap: found[0].overlap, source: source(found[0].name) });
	}
	for (const { b, x, y } of pairs) {
		const meters = Math.hypot((x - shift[0]) * lng, (y - shift[1]) * M_LAT);
		if (pairs.length < MIN_PAIRS || agreed.has(b.osmId) || meters <= FAR) continue;
		elsewhere.add(b.osmId);
		result.moved.push({ osmId: b.osmId, name: b.name, meters: Math.round(meters) });
	}
	for (const id of pending) {
		const b = shapes.get(id)!;
		const best = on(b)[0];
		if (best) result.suggested.push({ osmId: id, m2: b.m2, overlap: best.overlap, source: source(best.name), alsoOn: named.filter(({ names }) => names.some((name) => nameKey(name) === nameKey(best.name))).map(({ osmId }) => osmId) });
	}
	const all = [...shapes.values()];
	for (const { name, shape } of placed) {
		if (!shape?.grid.length || all.some((b) => share(shape, b) > 0.05 || share(b, shape) > 0.05)) continue;
		const [x, y] = middleOf(shape);
		result.notDrawn.push({ name, center: [Number(x.toFixed(6)), Number(y.toFixed(6))] });
	}
	result.agreed = agreed.size;
	result.suggested.sort((a, b) => b.m2 - a.m2);
	return { result, agreed, elsewhere };
}

/** `pending` are the buildings still without a name. */
export function compareLists(lists: NameList[], named: MapName[], places: string[], buildings: NamedFeature[] = [], pending: string[] = []): ListComparison {
	const byKey = new Map<string, Set<string>>();
	for (const b of named) for (const name of b.names) byKey.set(nameKey(name), (byKey.get(nameKey(name)) ?? new Set()).add(b.osmId));
	const onMap = new Set([...byKey.keys(), ...places.map(nameKey)]);
	const listed = new Map<string, { name: string; url: string }>();
	for (const list of lists) for (const name of list.names) if (nameKey(name) && !listed.has(nameKey(name))) listed.set(nameKey(name), { name, url: list.url });
	const missing = [...listed].filter(([key]) => !onMap.has(key)).map(([, entry]) => entry);

	const located = lists.filter((list) => list.located?.length);
	const shapes = located.length ? new Map(buildings.map(shapeOf).map((shape) => [shape.id, shape])) : new Map<string, Shape>();
	const compared = located.map((list) => comparePositions(list, named, shapes, new Set(pending)));
	const placed = new Set(compared.flatMap(({ agreed }) => [...agreed]));
	const elsewhere = new Set(compared.flatMap((c) => [...c.elsewhere]));

	const unlisted: ListComparison['unlisted'] = [];
	let agreed = 0;
	for (const b of named) {
		const keys = b.names.map(nameKey).filter((key) => listed.has(key));
		if (placed.has(b.osmId) || (!elsewhere.has(b.osmId) && keys.some((key) => byKey.get(key)!.size === 1))) agreed += 1;
		else if (!b.proven) unlisted.push({ osmId: b.osmId, name: b.name, m2: b.m2, ...(keys.length && byKey.get(keys[0]!)!.size > 1 ? { shared: byKey.get(keys[0]!)!.size } : {}) });
	}
	unlisted.sort((a, b) => b.m2 - a.m2);
	return { found: listed.size - missing.length, listed: listed.size, missing, unlisted, agreed, positions: compared.map(({ result }) => result) };
}
