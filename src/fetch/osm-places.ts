// Named things around the buildings (offices, gardens, housing areas, schools) from the
// Overpass API as GeoJSON. `names` uses them as clues for buildings without a name.
// Data © OpenStreetMap contributors, ODbL.

import type { HttpOptions } from './http.ts';
import { polygonsOf, type OsmGeomElement, type Polygons, type Position } from './osm-geometry.ts';
import { sourceOf, type OsmSource } from './osm-buildings.ts';
import { areaFilters, requestOverpass, type OverpassAnswer, type OverpassSpec, type ResolvedArea } from './overpass.ts';

export interface OsmPlaces {
	type: 'FeatureCollection';
	source: OsmSource;
	features: {
		type: 'Feature';
		id: string;
		geometry: { type: 'Point'; coordinates: Position } | { type: 'MultiPolygon'; coordinates: Polygons };
		properties: Record<string, string>;
	}[];
}

export function placesQuery(filters: string[]): string {
	return `[out:json][timeout:180];
(
${filters.map((where) => `  nwr["name"][!"building"][!"highway"][!"boundary"]${where};`).join('\n')}
);
out body geom;`;
}

/** Points and closed areas; lines such as streams or bus routes are left out. */
export function placesFromOverpass(data: OverpassAnswer<OsmGeomElement & { lat?: number; lon?: number }>, spec: Pick<OverpassSpec, 'endpoint'>, area: ResolvedArea, retrievedAt: string): OsmPlaces {
	const features: OsmPlaces['features'] = [];
	for (const element of data.elements) {
		const id = `${element.type}/${element.id}`;
		if ('osm' in area && area.osm === id) continue;
		const properties = { ...element.tags, osmId: id };
		if (element.type === 'node') {
			if (element.lat !== undefined && element.lon !== undefined) features.push({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [element.lon, element.lat] }, properties });
			continue;
		}
		const polygons = polygonsOf(element);
		if (polygons) features.push({ type: 'Feature', id, geometry: { type: 'MultiPolygon', coordinates: polygons }, properties });
	}
	return { type: 'FeatureCollection', source: sourceOf(data, spec, area, retrievedAt), features };
}

export async function fetchOsmPlaces(spec: OverpassSpec, area: ResolvedArea, retrievedAt: string, http: HttpOptions = {}): Promise<OsmPlaces> {
	return placesFromOverpass(await requestOverpass(spec, placesQuery(areaFilters(area)), http), spec, area, retrievedAt);
}
