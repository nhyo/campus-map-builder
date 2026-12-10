// OpenStreetMap ways and entrances from the Overpass API, written in the snapshot format
// of umn-campus-map's scripts/fetch-osm-ways.mjs (what routing.outdoor "osm-snapshot"
// reads). Data © OpenStreetMap contributors, ODbL.

import type { OsmSnapshot } from '../routing/outdoor.ts';
import { requestJson, type HttpOptions } from './http.ts';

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
	/** [south, west, north, east], or a polygon of [lat, lng] points. */
	area: { bbox: [number, number, number, number] } | { polygon: [number, number][] };
	excludeHighway?: string[];
	/** Node keys to keep as entrances (default ["entrance"]). */
	nodes?: string[];
	keepWayTags?: string[];
	keepNodeTags?: string[];
}

/** The Overpass filter of an area: `(s,w,n,e)` or `(poly:"lat lng …")`. */
export function areaFilter(area: OverpassSpec['area']): string {
	if ('bbox' in area) return `(${area.bbox.join(',')})`;
	return `(poly:"${area.polygon.map(([lat, lng]) => `${lat} ${lng}`).join(' ')}")`;
}

export function overpassQuery(spec: OverpassSpec): string {
	const where = areaFilter(spec.area);
	const excluded = spec.excludeHighway ?? DEFAULT_EXCLUDED_HIGHWAY;
	const nodes = (spec.nodes ?? ['entrance']).map((key) => `  node["${key}"]${where};`).join('\n');
	return `[out:json][timeout:180];
(
  way["highway"]${excluded.length ? `["highway"!~"^(${excluded.join('|')})$"]` : ''}${where};
${nodes}
);
out body;
>;
out skel qt;`;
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
export function areaBox(area: OverpassSpec['area']): [number, number, number, number] {
	if ('bbox' in area) return area.bbox;
	const lats = area.polygon.map((p) => p[0]);
	const lngs = area.polygon.map((p) => p[1]);
	return [Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs)];
}

/** Turns an Overpass JSON answer into the snapshot format. */
export function snapshotFromOverpass(
	data: { elements: OverpassElement[]; osm3s?: { timestamp_osm_base?: string } },
	spec: OverpassSpec,
	retrievedAt: string
): OsmSnapshot & { polygon?: [number, number][] } {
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
		bbox: areaBox(spec.area),
		...('polygon' in spec.area ? { polygon: spec.area.polygon } : {}),
		excludedHighway: spec.excludeHighway ?? DEFAULT_EXCLUDED_HIGHWAY,
		osmBase: data.osm3s?.timestamp_osm_base ?? null,
		retrievedAt,
		nodes: Object.fromEntries([...nodes].filter(([id]) => used.has(id)).map(([id, c]) => [String(id), c])),
		ways,
		entrances
	};
}

export async function fetchOverpass(spec: OverpassSpec, retrievedAt: string, http: HttpOptions = {}): Promise<ReturnType<typeof snapshotFromOverpass>> {
	const endpoint = spec.endpoint ?? OVERPASS_ENDPOINT;
	const data = await requestJson<Parameters<typeof snapshotFromOverpass>[0]>(
		endpoint,
		{ label: 'OpenStreetMap (Overpass)', method: 'POST', body: new URLSearchParams({ data: overpassQuery(spec) }) },
		// Overpass answers 429 / 504 when busy and asks clients to wait: start at 15 s.
		{ timeoutMs: 240_000, backoffMs: 15_000, ...http, ...(http.backoffMs === undefined ? {} : { backoffMs: http.backoffMs }) },
		(json) => {
			const remark = (json as { remark?: string }).remark;
			if (remark && /error|timed out|runtime/i.test(remark)) throw new Error(remark);
			if (!Array.isArray((json as { elements?: unknown }).elements)) throw new Error('no elements in the answer');
		}
	);
	return snapshotFromOverpass(data, spec, retrievedAt);
}
