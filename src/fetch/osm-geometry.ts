// Areas from OpenStreetMap elements as `out geom` returns them: closed ways, and
// multipolygon / boundary relations whose rings may be split over several ways.

import { insidePolygon, insideRing } from '../routing/geometry.ts';

export type Position = [number, number];
/** Polygons as lists of rings (outer first), closed, [lng, lat]. */
export type Polygons = Position[][][];

export interface OsmGeomElement {
	type: string;
	id: number;
	tags?: Record<string, string>;
	/** Of a way. Points outside a clipped answer are null. */
	geometry?: ({ lat: number; lon: number } | null)[];
	/** Of a relation. */
	members?: { type: string; ref: number; role: string; geometry?: ({ lat: number; lon: number } | null)[] }[];
}

const same = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];
const closed = (line: Position[]) => line.length >= 4 && same(line[0]!, line.at(-1)!);

function lineOf(geometry: OsmGeomElement['geometry']): Position[] | null {
	if (!geometry?.length || geometry.some((p) => !p)) return null;
	return geometry.map((p) => [Number(p!.lon.toFixed(7)), Number(p!.lat.toFixed(7))]);
}

export const insidePolygons = (point: Position, polygons: Polygons): boolean => insidePolygon(point, { type: 'MultiPolygon', coordinates: polygons });

/** Joins lines that share end points into closed rings; null when some line is left open. */
function joinRings(lines: Position[][]): Position[][] | null {
	const rings: Position[][] = [];
	const open: Position[][] = [];
	for (const line of lines) (closed(line) ? rings : open).push(line);
	while (open.length) {
		let ring = open.pop()!;
		while (!closed(ring)) {
			const end = ring.at(-1)!;
			const index = open.findIndex((line) => same(line[0]!, end) || same(line.at(-1)!, end));
			if (index < 0) return null;
			const [next] = open.splice(index, 1);
			ring = [...ring, ...(same(next![0]!, end) ? next! : next!.toReversed()).slice(1)];
		}
		rings.push(ring);
	}
	return rings;
}

/** Signed area; positive when counterclockwise. */
const signedArea = (ring: Position[]) => ring.slice(1).reduce((sum, [x, y], i) => sum + (ring[i]![0] * y - x * ring[i]![1]), 0) / 2;
/** RFC 7946 winding: outer rings counterclockwise, holes clockwise. */
const wind = (ring: Position[], ccw: boolean) => (signedArea(ring) > 0 === ccw ? ring : ring.toReversed());

/** The area of a closed way or a multipolygon; null when it has none (open or incomplete). */
export function polygonsOf(element: OsmGeomElement): Polygons | null {
	if (element.type === 'way') {
		const line = lineOf(element.geometry);
		return line && closed(line) ? [[wind(line, true)]] : null;
	}
	const outerLines: Position[][] = [];
	const innerLines: Position[][] = [];
	for (const member of element.members ?? []) {
		if (member.type !== 'way' || !['', 'outer', 'inner'].includes(member.role)) continue;
		const line = lineOf(member.geometry);
		if (!line) return null;
		(member.role === 'inner' ? innerLines : outerLines).push(line);
	}
	const outers = joinRings(outerLines);
	const inners = joinRings(innerLines);
	if (!outers?.length || !inners) return null;
	const polygons: Polygons = outers.map((ring) => [wind(ring, true)]);
	for (const hole of inners) {
		// A hole may touch its outer ring, so test every corner and take the best match.
		const hits = polygons.map(([outer]) => hole.filter((p) => insideRing(p, outer!)).length);
		const best = hits.indexOf(Math.max(...hits));
		if (hits[best]! > 0) polygons[best]!.push(wind(hole, false));
	}
	return polygons;
}
