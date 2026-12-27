// Chinese map services shift coordinates: GCJ-02 (Amap, Tencent) by up to some 700 m, and
// BD-09 (Baidu) by a further shift on top of it. Both look like ordinary degrees, so a file
// cannot tell; the config names the system (`crs` of an input). The formulas are the widely
// published ones; the way back to WGS 84 has no formula and is found by iteration.

import type { Geometry } from 'geojson';
import type { Position } from './basic.ts';

/** Coordinate systems an input can be converted from. */
export type SourceCrs = 'GCJ-02' | 'BD-09';

const { PI, abs, atan2, cos, hypot, sin, sqrt } = Math;
/** Krasovsky 1940 ellipsoid, as GCJ-02 uses it. */
const A = 6_378_245;
const EE = 0.006_693_421_622_965_943;
const BD_PI = (PI * 3000) / 180;

/** The box GCJ-02 is defined in; outside it nothing is shifted. */
export const insideGcjArea = ([lng, lat]: Position): boolean => lng! >= 72.004 && lng! <= 137.8347 && lat! >= 0.8293 && lat! <= 55.8271;

export function wgs84ToGcj02([lng, lat]: Position): [number, number] {
	const x = lng! - 105;
	const y = lat! - 35;
	const waves = 20 * sin(6 * x * PI) + 20 * sin(2 * x * PI);
	const dy =
		-100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * sqrt(abs(x)) +
		(2 / 3) * (waves + 20 * sin(y * PI) + 40 * sin((y / 3) * PI) + 160 * sin((y / 12) * PI) + 320 * sin((y * PI) / 30));
	const dx =
		300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * sqrt(abs(x)) +
		(2 / 3) * (waves + 20 * sin(x * PI) + 40 * sin((x / 3) * PI) + 150 * sin((x / 12) * PI) + 300 * sin((x / 30) * PI));
	const rad = (lat! / 180) * PI;
	const magic = 1 - EE * sin(rad) ** 2;
	return [
		lng! + (dx * 180) / ((A / sqrt(magic)) * cos(rad) * PI),
		lat! + (dy * 180) / (((A * (1 - EE)) / (magic * sqrt(magic))) * PI)
	];
}

export function gcj02ToBd09([lng, lat]: Position): [number, number] {
	const z = hypot(lng!, lat!) + 0.00002 * sin(lat! * BD_PI);
	const theta = atan2(lat!, lng!) + 0.000003 * cos(lng! * BD_PI);
	return [z * cos(theta) + 0.0065, z * sin(theta) + 0.006];
}

const FROM_WGS84: Record<SourceCrs, (p: Position) => [number, number]> = {
	'GCJ-02': wgs84ToGcj02,
	'BD-09': (p) => gcj02ToBd09(wgs84ToGcj02(p))
};

const round = (v: number) => Number(v.toFixed(7));

/** A position in WGS 84, to 7 decimals (1 cm). A height is kept. */
export function toWgs84(position: Position, crs: SourceCrs): Position {
	const [lng, lat] = position as [number, number];
	const forward = FROM_WGS84[crs];
	let guess: [number, number] = [lng, lat];
	for (let i = 0; i < 30; i += 1) {
		const [x, y] = forward(guess);
		const [dx, dy] = [lng - x, lat - y];
		guess = [guess[0] + dx, guess[1] + dy];
		if (abs(dx) < 1e-10 && abs(dy) < 1e-10) break;
	}
	return [round(guess[0]), round(guess[1]), ...position.slice(2)];
}

/** A geometry in WGS 84; null when a position is not in the area these systems cover. */
export function geometryToWgs84<T extends Geometry>(geometry: T, crs: SourceCrs): T | null {
	let outside = false;
	const walk = (node: unknown): unknown => {
		if (!Array.isArray(node)) return node;
		if (typeof node[0] !== 'number') return node.map(walk);
		if (insideGcjArea(node)) return toWgs84(node, crs);
		outside = true;
		return node;
	};
	const converted = { ...geometry, coordinates: walk((geometry as { coordinates?: unknown }).coordinates) };
	return outside ? null : converted;
}
