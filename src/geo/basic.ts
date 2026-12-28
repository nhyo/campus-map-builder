// Small geodesy helpers. Positions are GeoJSON [lng, lat] in WGS 84 degrees.
// No latitude is assumed anywhere: east-west scales follow the latitude of the points.

import type { Bounds } from '../config/types.ts';

export type Position = number[];

export const EARTH_RADIUS_M = 6_371_008.8;
/** Metres per degree of latitude (mean sphere). */
export const METERS_PER_DEGREE_LAT = (Math.PI / 180) * EARTH_RADIUS_M;

const toRad = Math.PI / 180;

/** Great-circle distance in metres. */
export function haversine(a: Position, b: Position): number {
	const [lng1, lat1] = a as [number, number];
	const [lng2, lat2] = b as [number, number];
	const dLat = (lat2 - lat1) * toRad;
	const dLng = (lng2 - lng1) * toRad;
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
	return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Metres per degree of longitude at a latitude. */
export function metersPerDegreeLng(lat: number): number {
	return METERS_PER_DEGREE_LAT * Math.cos(lat * toRad);
}

/**
 * Local flat-earth distance between two nearby points, with the east-west scale taken
 * at their mean latitude. Used for threshold tests (metres to a few hundred metres).
 */
export function localDistance(a: Position, b: Position): number {
	const meanLat = ((a[1] as number) + (b[1] as number)) / 2;
	const dx = ((b[0] as number) - (a[0] as number)) * metersPerDegreeLng(meanLat);
	const dy = ((b[1] as number) - (a[1] as number)) * METERS_PER_DEGREE_LAT;
	return Math.hypot(dx, dy);
}

/** Every position of a geometry (Point to MultiPolygon). */
export function* positionsOf(geometry: { type: string; coordinates?: unknown } | null | undefined): Generator<Position> {
	if (!geometry || !('coordinates' in geometry)) return;
	function* walk(node: unknown): Generator<Position> {
		if (!Array.isArray(node)) return;
		if (typeof node[0] === 'number') {
			yield node as Position;
			return;
		}
		for (const child of node) yield* walk(child);
	}
	yield* walk(geometry.coordinates);
}

export class BoundsBuilder {
	south = Infinity;
	west = Infinity;
	north = -Infinity;
	east = -Infinity;
	add([lng, lat]: Position): void {
		if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
		this.south = Math.min(this.south, lat!);
		this.north = Math.max(this.north, lat!);
		this.west = Math.min(this.west, lng!);
		this.east = Math.max(this.east, lng!);
	}
	get empty(): boolean {
		return this.south === Infinity;
	}
	toBounds(): Bounds | null {
		return this.empty ? null : { south: this.south, west: this.west, north: this.north, east: this.east };
	}
}

/** Grows a box by a margin in metres on every side (east-west at the box's widest latitude). */
/** The one of these points with the most others within `meters`: a place worth opening the map on. */
export function busiestPoint(points: Position[], meters: number): Position | null {
	let best: Position | null = null;
	let most = -1;
	for (const point of points) {
		let near = 0;
		for (const other of points) if (Math.abs(other[1]! - point[1]!) * METERS_PER_DEGREE_LAT <= meters && localDistance(point, other) <= meters) near += 1;
		if (near > most) [best, most] = [point, near];
	}
	return best;
}

export function expandBounds(bounds: Bounds, meters: number): Bounds {
	const dLat = meters / METERS_PER_DEGREE_LAT;
	const widestLat = Math.max(Math.abs(bounds.south), Math.abs(bounds.north));
	const dLng = meters / Math.max(metersPerDegreeLng(Math.min(widestLat, 89)), 1);
	const round = (v: number) => Number(v.toFixed(6));
	return {
		south: round(Math.max(-90, bounds.south - dLat)),
		west: round(Math.max(-180, bounds.west - dLng)),
		north: round(Math.min(90, bounds.north + dLat)),
		east: round(Math.min(180, bounds.east + dLng))
	};
}

export function insideBounds([lng, lat]: Position, b: Bounds): boolean {
	return lat! >= b.south && lat! <= b.north && lng! >= b.west && lng! <= b.east;
}
