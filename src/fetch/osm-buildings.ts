// Building outlines from the Overpass API as GeoJSON, ready for `inputs.buildings`.
// Data © OpenStreetMap contributors, ODbL.

import type { HttpOptions } from './http.ts';
import { insidePolygons, polygonsOf, type OsmGeomElement, type Polygons, type Position } from './osm-geometry.ts';
import { OVERPASS_ENDPOINT, areaBox, areaFilters, areaPolygons, requestOverpass, type OverpassAnswer, type OverpassSpec, type ResolvedArea } from './overpass.ts';

/** Where a file comes from (a GeoJSON foreign member). */
export interface OsmSource {
	source: string;
	license: string;
	endpoint: string;
	area?: string;
	bbox: [number, number, number, number];
	osmBase: string | null;
	retrievedAt: string;
}

export function sourceOf(data: OverpassAnswer<unknown>, spec: Pick<OverpassSpec, 'endpoint'>, area: ResolvedArea, retrievedAt: string): OsmSource {
	return {
		source: 'OpenStreetMap (Overpass API)',
		license: 'ODbL 1.0, © OpenStreetMap contributors',
		endpoint: spec.endpoint ?? OVERPASS_ENDPOINT,
		...('osm' in area ? { area: area.osm } : {}),
		bbox: areaBox(area),
		osmBase: data.osm3s?.timestamp_osm_base ?? null,
		retrievedAt
	};
}

export interface OsmBuildings {
	type: 'FeatureCollection';
	source: OsmSource & {
		/** Elements tagged as a building whose outline is not a closed area. */
		skipped: string[];
	};
	features: {
		type: 'Feature';
		id: string;
		geometry: { type: 'Polygon'; coordinates: Position[][] } | { type: 'MultiPolygon'; coordinates: Polygons };
		properties: Record<string, string>;
	}[];
}

export function buildingsQuery(filters: string[]): string {
	const lines = filters.flatMap((where) => ['way', 'relation'].map((type) => `  ${type}["building"]["building"!="no"]${where};`));
	return `[out:json][timeout:180];
(
${lines.join('\n')}
);
out body geom;`;
}

/**
 * Turns an Overpass answer into GeoJSON with every tag and an `osmId` such as "way/123".
 * The area query also returns buildings that only touch the area, so a building is kept
 * when more than half of its outline points are inside.
 */
export function buildingsFromOverpass(data: OverpassAnswer<OsmGeomElement>, spec: Pick<OverpassSpec, 'endpoint'>, area: ResolvedArea, retrievedAt: string): OsmBuildings {
	const campus = areaPolygons(area);
	const elements = new Map(data.elements.filter((e) => e.type === 'way' || e.type === 'relation').map((e) => [`${e.type}/${e.id}`, e]));
	const skipped: string[] = [];
	const features: OsmBuildings['features'] = [];
	const outlineWays = new Set<string>();
	// Relations first: a way that is the outer ring of a building relation is the same building.
	const ordered = [...elements].sort(([, a], [, b]) => a.type.localeCompare(b.type) || a.id - b.id);
	for (const [id, element] of ordered) {
		if (outlineWays.has(id)) continue;
		// A type=building relation groups an outline and its 3D parts; the outline has its own tags.
		if (element.type === 'relation' && element.tags?.type !== 'multipolygon') continue;
		const polygons = polygonsOf(element);
		if (!polygons) {
			skipped.push(id);
			continue;
		}
		for (const member of element.members ?? []) if (member.type === 'way' && member.role !== 'inner') outlineWays.add(`way/${member.ref}`);
		const corners = polygons.flatMap(([outer]) => outer!.slice(1));
		if (corners.filter((p) => insidePolygons(p, campus)).length * 2 <= corners.length) continue;
		features.push({
			type: 'Feature',
			id,
			geometry: polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0]! } : { type: 'MultiPolygon', coordinates: polygons },
			properties: { ...element.tags, osmId: id }
		});
	}
	return {
		type: 'FeatureCollection',
		source: { ...sourceOf(data, spec, area, retrievedAt), skipped },
		features
	};
}

export async function fetchOsmBuildings(spec: OverpassSpec, area: ResolvedArea, retrievedAt: string, http: HttpOptions = {}): Promise<OsmBuildings> {
	const data = await requestOverpass<OsmGeomElement>(spec, buildingsQuery(areaFilters(area)), http);
	return buildingsFromOverpass(data, spec, area, retrievedAt);
}
