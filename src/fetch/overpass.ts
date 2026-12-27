// OpenStreetMap ways and entrances from the Overpass API, written in the snapshot format
// of umn-campus-map's scripts/fetch-osm-ways.mjs (what routing.outdoor "osm-snapshot"
// reads). Data © OpenStreetMap contributors, ODbL.

import type { OsmSnapshot } from '../routing/outdoor.ts';
import { AnswerError, requestJson, type HttpOptions } from './http.ts';
import { polygonsOf, type OsmGeomElement, type Polygons } from './osm-geometry.ts';

export const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';

/** Highways people cannot walk on, or that are not built roads. */
export const DEFAULT_EXCLUDED_HIGHWAY = [
	'motorway',
	'motorway_link',
	'trunk',
	'trunk_link',
	'construction',
	'proposed',
	'raceway',
	'bus_guideway',
	'abandoned',
	'platform',
	'corridor'
];
export const DEFAULT_WAY_TAGS = ['highway', 'footway', 'name', 'access', 'foot', 'service'];
export const DEFAULT_NODE_TAGS = ['name', 'wheelchair', 'access', 'door', 'automatic_door', 'ref'];

export interface OverpassSpec {
	/** Snapshot path under the output folder (default osm/ways.json). */
	path?: string;
	endpoint?: string;
	/**
	 * [south, west, north, east], a polygon of [lat, lng] points, or the campus outline in
	 * OpenStreetMap ("way/123" or "relation/123"), which is downloaded first.
	 */
	area: { bbox: [number, number, number, number] } | { polygon: [number, number][] } | { osm: string };
	/** Also download building outlines, to osm/buildings.geojson or the given path. */
	buildings?: boolean | { path?: string };
	/** Also download named places (clues for `names`), to osm/places.geojson or the given path. */
	places?: boolean | { path?: string };
	excludeHighway?: string[];
	/** Node keys to keep as entrances (default ["entrance"]). */
	nodes?: string[];
	keepWayTags?: string[];
	keepNodeTags?: string[];
}

/** An area whose geometry is known: an `osm` area carries the downloaded outline. */
export type ResolvedArea = Exclude<OverpassSpec['area'], { osm: string }> | { osm: string; outline: Polygons };

/** Outline as polygons of [lng, lat] rings. */
export function areaPolygons(area: ResolvedArea): Polygons {
	if ('outline' in area) return area.outline;
	if ('polygon' in area) {
		const ring = area.polygon.map(([lat, lng]): [number, number] => [lng, lat]);
		return [[[...ring, ring[0]!]]];
	}
	const [s, w, n, e] = area.bbox;
	return [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]];
}

const polyFilter = (points: [number, number][]) => `(poly:"${points.map(([lat, lng]) => `${lat} ${lng}`).join(' ')}")`;

/** The Overpass filters of an area: `(s,w,n,e)` or one `(poly:"lat lng …")` per part. */
export function areaFilters(area: ResolvedArea): string[] {
	if ('bbox' in area) return [`(${area.bbox.join(',')})`];
	if ('polygon' in area) return [polyFilter(area.polygon)];
	return area.outline.map(([outer]) => polyFilter(outer!.slice(1).map(([lng, lat]) => [lat, lng])));
}

/** The query for the outline of an `osm` area. */
export function outlineQuery(osm: string): string {
	const [type, id] = osm.split('/');
	return `[out:json][timeout:60];
${type}(${id});
out body geom;`;
}

export function overpassQuery(spec: OverpassSpec, filters: string[]): string {
	const excluded = spec.excludeHighway ?? DEFAULT_EXCLUDED_HIGHWAY;
	const lines = filters.flatMap((where) => [
		`  way["highway"]${excluded.length ? `["highway"!~"^(${excluded.join('|')})$"]` : ''}${where};`,
		...(spec.nodes ?? ['entrance']).map((key) => `  node["${key}"]${where};`)
	]);
	return `[out:json][timeout:180];
(
${lines.join('\n')}
);
out body;
>;
out skel qt;`;
}

export interface OverpassAnswer<T> {
	elements: T[];
	osm3s?: { timestamp_osm_base?: string };
}

interface OverpassElement {
	type: string;
	id: number;
	lat?: number;
	lon?: number;
	nodes?: number[];
	tags?: Record<string, string>;
}

const pick = (tags: Record<string, string> | undefined, keys: string[]) =>
	Object.fromEntries(keys.filter((key) => tags?.[key] !== undefined).map((key) => [key, tags![key]!]));

/** Bounding box of the area, [south, west, north, east] (the snapshot's `bbox`). */
export function areaBox(area: ResolvedArea): [number, number, number, number] {
	if ('bbox' in area) return area.bbox;
	const points = areaPolygons(area).flatMap(([outer]) => outer!);
	const lats = points.map((p) => p[1]);
	const lngs = points.map((p) => p[0]);
	return [Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs)];
}

/** Turns an Overpass JSON answer into the snapshot format. */
export function snapshotFromOverpass(
	data: OverpassAnswer<OverpassElement>,
	spec: OverpassSpec,
	area: ResolvedArea,
	retrievedAt: string
): OsmSnapshot & { polygon?: [number, number][]; area?: string } {
	const nodeKeys = spec.nodes ?? ['entrance'];
	const keepWay = spec.keepWayTags ?? DEFAULT_WAY_TAGS;
	const keepNode = spec.keepNodeTags ?? DEFAULT_NODE_TAGS;
	const nodes = new Map<number, [number, number]>();
	const entrances: OsmSnapshot['entrances'] = [];
	const ways: OsmSnapshot['ways'] = [];
	for (const element of data.elements) {
		if (element.type === 'node' && element.lat !== undefined && element.lon !== undefined) {
			nodes.set(element.id, [Number(element.lon.toFixed(7)), Number(element.lat.toFixed(7))]);
			const key = nodeKeys.find((k) => element.tags?.[k] !== undefined);
			if (key) entrances.push({ id: element.id, entrance: element.tags![key]!, ...pick(element.tags, keepNode) });
		} else if (element.type === 'way' && element.nodes) {
			ways.push({ id: element.id, nodes: element.nodes, tags: pick(element.tags, keepWay) });
		}
	}
	const used = new Set([...ways.flatMap((way) => way.nodes), ...entrances.map((e) => e.id)]);
	return {
		source: 'OpenStreetMap (Overpass API)',
		license: 'ODbL 1.0, © OpenStreetMap contributors',
		endpoint: spec.endpoint ?? OVERPASS_ENDPOINT,
		bbox: areaBox(area),
		...('polygon' in area ? { polygon: area.polygon } : 'osm' in area ? { area: area.osm } : {}),
		excludedHighway: spec.excludeHighway ?? DEFAULT_EXCLUDED_HIGHWAY,
		osmBase: data.osm3s?.timestamp_osm_base ?? null,
		retrievedAt,
		nodes: Object.fromEntries([...nodes].filter(([id]) => used.has(id)).map(([id, c]) => [String(id), c])),
		ways,
		entrances
	};
}

export async function requestOverpass<T>(spec: Pick<OverpassSpec, 'endpoint'>, query: string, http: HttpOptions = {}): Promise<OverpassAnswer<T>> {
	return requestJson<OverpassAnswer<T>>(
		spec.endpoint ?? OVERPASS_ENDPOINT,
		{ label: 'OpenStreetMap (Overpass)', method: 'POST', body: new URLSearchParams({ data: query }) },
		// Overpass answers 429 / 504 when busy and asks clients to wait: start at 15 s.
		{ timeoutMs: 240_000, backoffMs: 15_000, ...http, ...(http.backoffMs === undefined ? {} : { backoffMs: http.backoffMs }) },
		(json) => {
			const remark = (json as { remark?: string }).remark;
			if (remark && /error|timed out|runtime/i.test(remark)) throw new AnswerError(remark, /timed out|timeout|too busy/i.test(remark));
			if (!Array.isArray((json as { elements?: unknown }).elements)) throw new Error('no elements in the answer');
		}
	);
}

/** Downloads the outline of an `osm` area; other areas need nothing. */
export async function resolveArea(spec: OverpassSpec, http: HttpOptions = {}): Promise<ResolvedArea> {
	const { area } = spec;
	if (!('osm' in area)) return area;
	const { elements } = await requestOverpass<OsmGeomElement>(spec, outlineQuery(area.osm), http);
	const element = elements.find((e) => `${e.type}/${e.id}` === area.osm);
	if (!element) throw new Error(`OpenStreetMap has no ${area.osm} (fetch.overpass.area.osm)`);
	const outline = polygonsOf(element);
	if (!outline) throw new Error(`${area.osm} is not a closed area; use the campus outline (fetch.overpass.area.osm)`);
	return { osm: area.osm, outline };
}

export async function fetchOverpass(spec: OverpassSpec, area: ResolvedArea, retrievedAt: string, http: HttpOptions = {}): Promise<ReturnType<typeof snapshotFromOverpass>> {
	const data = await requestOverpass<OverpassElement>(spec, overpassQuery(spec, areaFilters(area)), http);
	return snapshotFromOverpass(data, spec, area, retrievedAt);
}
