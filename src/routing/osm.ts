// OpenStreetMap snapshot for the outdoor network, in the format of umn-campus-map's
// scripts/fetch-osm-ways.mjs. Downloaded only by the explicit `fetch-osm` command;
// `build` never goes online. Data © OpenStreetMap contributors, ODbL.

import type { Bounds } from '../config/types.ts';
import type { OsmSnapshot } from './outdoor.ts';

export const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';

/** Highways people cannot walk on, or that are not built roads. */
export const EXCLUDED_HIGHWAY = [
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
const KEEP_WAY_TAGS = ['highway', 'footway', 'name', 'access', 'foot', 'service'];
const KEEP_ENTRANCE_TAGS = ['name', 'wheelchair', 'access', 'door', 'automatic_door', 'ref'];

/** [south, west, north, east] */
export const bboxOf = (b: Bounds): [number, number, number, number] => [b.south, b.west, b.north, b.east].map((v) => Number(v.toFixed(6))) as never;

export function overpassQuery(bbox: [number, number, number, number]): string {
	const box = bbox.join(',');
	return `[out:json][timeout:180];
(
  way["highway"]["highway"!~"^(${EXCLUDED_HIGHWAY.join('|')})$"](${box});
  node["entrance"](${box});
);
out body;
>;
out skel qt;`;
}

interface OverpassElement {
	type: 'node' | 'way' | string;
	id: number;
	lat?: number;
	lon?: number;
	nodes?: number[];
	tags?: Record<string, string>;
}

const pick = (tags: Record<string, string> | undefined, keys: string[]) =>
	Object.fromEntries(keys.filter((key) => tags?.[key] !== undefined).map((key) => [key, tags![key]!]));

/** Turns an Overpass JSON answer into the snapshot format. */
export function snapshotFromOverpass(
	data: { elements: OverpassElement[]; osm3s?: { timestamp_osm_base?: string } },
	bbox: [number, number, number, number],
	endpoint: string,
	retrievedAt: string
): OsmSnapshot {
	const nodes = new Map<number, [number, number]>();
	const entrances: OsmSnapshot['entrances'] = [];
	const ways: OsmSnapshot['ways'] = [];
	for (const element of data.elements) {
		if (element.type === 'node' && element.lat !== undefined && element.lon !== undefined) {
			nodes.set(element.id, [Number(element.lon.toFixed(7)), Number(element.lat.toFixed(7))]);
			if (element.tags?.entrance) entrances.push({ id: element.id, entrance: element.tags.entrance, ...pick(element.tags, KEEP_ENTRANCE_TAGS) });
		} else if (element.type === 'way' && element.nodes) {
			ways.push({ id: element.id, nodes: element.nodes, tags: pick(element.tags, KEEP_WAY_TAGS) });
		}
	}
	const used = new Set([...ways.flatMap((way) => way.nodes), ...entrances.map((e) => e.id)]);
	return {
		source: 'OpenStreetMap (Overpass API)',
		license: 'ODbL 1.0, © OpenStreetMap contributors',
		endpoint,
		bbox,
		excludedHighway: EXCLUDED_HIGHWAY,
		osmBase: data.osm3s?.timestamp_osm_base ?? null,
		retrievedAt,
		nodes: Object.fromEntries([...nodes].filter(([id]) => used.has(id)).map(([id, c]) => [String(id), c])),
		ways,
		entrances
	};
}
