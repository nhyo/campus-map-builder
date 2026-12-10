// Geometry for the routing build. Thresholds use a local equirectangular projection at
// the mean latitude of the points involved (accurate to well under 1 % at campus scale,
// anywhere on Earth); lengths use haversine.

import { haversine } from '../geo/basic.ts';

export type Coord = [number, number];
export type Line = Coord[];

/** Metres per degree of latitude (same value as umn-campus-map's build script). */
export const M_PER_DEG_LAT = 111_195;

/**
 * Latitude for converting longitude degrees to metres. null (default): the local latitude
 * of the points involved, right anywhere. A fixed value reproduces a build script that
 * used one latitude for its whole campus (umn-campus-map: 44.977).
 */
let referenceLatitude: number | null = null;
export function setReferenceLatitude(lat: number | null): void {
	referenceLatitude = lat;
}
export const mPerDegLng = (lat: number): number => M_PER_DEG_LAT * Math.cos(((referenceLatitude ?? lat) * Math.PI) / 180);

export { haversine };

export const lineLength = (coords: readonly Coord[]): number => {
	let total = 0;
	for (let i = 1; i < coords.length; i += 1) total += haversine(coords[i - 1]!, coords[i]!);
	return total;
};

/** Planar distance in metres, scaled at the two points' mean latitude. */
export function dist(a: Coord, b: Coord): number {
	const k = mPerDegLng((a[1] + b[1]) / 2);
	return Math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * M_PER_DEG_LAT);
}

export interface SegmentHit {
	distance: number;
	/** Position along a→b, 0..1. */
	t: number;
	point: Coord;
}

/** Distance from p to segment ab, and the closest point. */
export function pointToSegment(p: Coord, a: Coord, b: Coord): SegmentHit {
	const k = mPerDegLng(p[1]);
	const ax = (a[0] - p[0]) * k;
	const ay = (a[1] - p[1]) * M_PER_DEG_LAT;
	const dx = (b[0] - a[0]) * k;
	const dy = (b[1] - a[1]) * M_PER_DEG_LAT;
	const len2 = dx * dx + dy * dy;
	const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
	return {
		distance: Math.hypot(ax + t * dx, ay + t * dy),
		t,
		point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
	};
}

export interface LineHit extends SegmentHit {
	/** Index of the line segment (vertex index of its start). */
	index: number;
}

export function pointToLine(p: Coord, coords: readonly Coord[]): LineHit {
	let best: LineHit = { distance: Infinity, index: -1, t: 0, point: p };
	for (let i = 1; i < coords.length; i += 1) {
		const hit = pointToSegment(p, coords[i - 1]!, coords[i]!);
		if (hit.distance < best.distance) best = { ...hit, index: i - 1 };
	}
	if (coords.length === 1) best = { distance: dist(p, coords[0]!), index: 0, t: 0, point: coords[0]! };
	return best;
}

type AnyGeometry = { type: string; coordinates?: unknown } | null | undefined;

export function linesOf(geometry: AnyGeometry): Line[] {
	if (!geometry) return [];
	if (geometry.type === 'LineString') return [geometry.coordinates as Line];
	if (geometry.type === 'MultiLineString') return geometry.coordinates as Line[];
	return [];
}

/** Polygons as lists of rings. */
export function ringsOf(geometry: AnyGeometry): Line[][] {
	if (!geometry) return [];
	if (geometry.type === 'Polygon') return [geometry.coordinates as Line[]];
	if (geometry.type === 'MultiPolygon') return geometry.coordinates as Line[][];
	return [];
}

/** The point of a Point feature, or the first point of a MultiPoint. */
export function pointOf(geometry: AnyGeometry): Coord | null {
	if (!geometry) return null;
	if (geometry.type === 'Point') return geometry.coordinates as Coord;
	if (geometry.type === 'MultiPoint') return ((geometry.coordinates as Coord[])[0] ?? null);
	return null;
}

function insideRing([x, y]: Coord, ring: readonly Coord[]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const [xi, yi] = ring[i]!;
		const [xj, yj] = ring[j]!;
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

export function insidePolygon(point: Coord, geometry: AnyGeometry): boolean {
	return ringsOf(geometry).some((polygon) => insideRing(point, polygon[0]!) && !polygon.slice(1).some((hole) => insideRing(point, hole)));
}

export function distanceToPolygon(point: Coord, geometry: AnyGeometry): number {
	if (insidePolygon(point, geometry)) return 0;
	let best = Infinity;
	for (const polygon of ringsOf(geometry)) {
		for (const ring of polygon) best = Math.min(best, pointToLine(point, ring).distance);
	}
	return best;
}

/** Points every `step` metres along a line, ends included. */
export function samples(coords: readonly Coord[], step = 1): Coord[] {
	const out: Coord[] = [coords[0]!];
	for (let i = 1; i < coords.length; i += 1) {
		const a = coords[i - 1]!;
		const b = coords[i]!;
		const n = Math.max(1, Math.ceil(dist(a, b) / step));
		for (let k = 1; k <= n; k += 1) {
			const t = k / n;
			out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
		}
	}
	return out;
}

/** [west, south, east, north] of a line geometry. */
export type Box = [number, number, number, number];
export function boxOf(lines: readonly Line[]): Box {
	let w = Infinity;
	let s = Infinity;
	let e = -Infinity;
	let n = -Infinity;
	for (const line of lines) {
		for (const [x, y] of line) {
			w = Math.min(w, x);
			s = Math.min(s, y);
			e = Math.max(e, x);
			n = Math.max(n, y);
		}
	}
	return [w, s, e, n];
}

/** Gap in metres between two boxes (0 when they overlap). */
export function boxGap(a: Box, b: Box): number {
	const k = mPerDegLng((a[1] + a[3] + b[1] + b[3]) / 4);
	return Math.hypot(
		Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2])) * k,
		Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3])) * M_PER_DEG_LAT
	);
}

export const round = (value: number, digits: number): number => Number(value.toFixed(digits));
export const coordKey = ([lng, lat]: Coord): string => `${lng.toFixed(9)},${lat.toFixed(9)}`;
export const latLngId = ([lng, lat]: Coord): string => `${lat.toFixed(6)},${lng.toFixed(6)}`;

/** Google encoded polyline of [lng, lat] positions (precision 6 by default). */
export function encodePolyline(coords: readonly Coord[], precision = 6): string {
	const factor = 10 ** precision;
	let out = '';
	let prevLat = 0;
	let prevLng = 0;
	const encode = (value: number) => {
		let v = value < 0 ? ~(value << 1) : value << 1;
		while (v >= 0x20) {
			out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
			v >>= 5;
		}
		out += String.fromCharCode(v + 63);
	};
	for (const [lng, lat] of coords) {
		const la = Math.round(lat * factor);
		const ln = Math.round(lng * factor);
		encode(la - prevLat);
		encode(ln - prevLng);
		prevLat = la;
		prevLng = ln;
	}
	return out;
}
