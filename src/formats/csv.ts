// Tables: points from a longitude and a latitude column, or any geometry from a WKT column.
// Every value stays text, so building number 007 is not turned into 7.

import type { Feature, Geometry, Position } from 'geojson';
import type { MapData } from './read.ts';
import { decodeText } from './text.ts';

const LNG = ['longitude', 'lng', 'lon', 'long', '经度', 'x', 'xcoord', 'pointx'];
const LAT = ['latitude', 'lat', '纬度', 'y', 'ycoord', 'pointy'];
const WKT = ['wkt', 'wktgeom', 'geom', 'geometry', 'thegeom', 'shape'];

export function parseTable(text: string, delimiter: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	const endRow = () => {
		row.push(cell);
		cell = '';
		if (row.length > 1 || row[0]!.trim()) rows.push(row);
		row = [];
	};
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i]!;
		if (quoted) {
			if (c !== '"') cell += c;
			else if (text[i + 1] === '"') {
				cell += '"';
				i += 1;
			} else quoted = false;
		} else if (c === '"' && !cell.trim()) {
			quoted = true;
			cell = '';
		} else if (c === delimiter) {
			row.push(cell);
			cell = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && text[i + 1] === '\n') i += 1;
			endRow();
		} else cell += c;
	}
	if (quoted) throw new Error('a quotation mark is not closed');
	if (cell || row.length) endRow();
	return rows;
}

/** The separator that splits the header line into the most columns. */
function delimiterOf(text: string): string {
	const header = text.slice(0, /[\r\n]/.exec(text)?.index ?? text.length).replace(/"[^"]*"/g, '');
	return [',', ';', '\t'].map((d) => ({ d, n: header.split(d).length })).sort((a, b) => b.n - a.n)[0]!.d;
}

const TYPES: Record<string, { type: Geometry['type']; depth: number }> = {
	POINT: { type: 'Point', depth: 0 },
	LINESTRING: { type: 'LineString', depth: 1 },
	POLYGON: { type: 'Polygon', depth: 2 },
	MULTIPOINT: { type: 'MultiPoint', depth: 1 },
	MULTILINESTRING: { type: 'MultiLineString', depth: 2 },
	MULTIPOLYGON: { type: 'MultiPolygon', depth: 3 }
};

/** A WKT geometry, without heights; null when it is none. */
export function parseWkt(text: string): Geometry | null {
	const m = /^\s*(?:SRID=\d+;)?\s*([A-Z]+?)\s*(?:Z|M|ZM)?\s*(\([\s\S]*\))\s*$/i.exec(text);
	const kind = m && TYPES[m[1]!.toUpperCase()];
	if (!m || !kind) return null;
	const number = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
	// MULTIPOINT may write its points as (1 2) or 1 2.
	const body = kind.type === 'MultiPoint' ? `(${m[2]!.replace(/[()]/g, ' ')})` : m[2]!;
	const json = body
		.replace(new RegExp(`(${number})\\s+(${number})(?:\\s+${number}){0,2}`, 'gi'), (_, x: string, y: string) => `<${Number(x)},${Number(y)}>`)
		.replace(/[()]/g, (c) => (c === '(' ? '[' : ']'))
		.replace(/[<>]/g, (c) => (c === '<' ? '[' : ']'));
	try {
		const coordinates = JSON.parse(json);
		const point = kind.depth === 0 ? coordinates[0] : coordinates;
		let deep: unknown = point;
		for (let i = 0; i < kind.depth; i += 1) deep = (deep as unknown[])[0];
		return typeof (deep as Position | undefined)?.[0] === 'number' ? ({ type: kind.type, coordinates: point } as Geometry) : null;
	} catch {
		return null;
	}
}

/** Degrees; also with a decimal comma. */
const degrees = (text: string | undefined): number => (text?.trim() ? Number(text.trim().replace(/^([-+]?\d+),(\d+)$/, '$1.$2')) : NaN);

export function readCsv(bytes: Uint8Array): MapData {
	const text = decodeText(bytes).replace(/^\ufeff/, '');
	const [header = [], ...rows] = parseTable(text, delimiterOf(text));
	const names = header.map((name, i) => name.trim() || `column${i + 1}`);
	const plain = names.map((name) => name.toLowerCase().replace(/[\s_:.-]/g, ''));
	const column = (wanted: string[]) => plain.findIndex((name) => name === wanted.find((w) => plain.includes(w)));
	const [lng, lat] = [column(LNG), column(LAT)];
	const wkt = plain.findIndex((name, i) => WKT.includes(name) && rows.some((row) => row[i] && parseWkt(row[i])));
	const features = rows.map((row): Feature => {
		const properties = Object.fromEntries(names.flatMap((name, i) => (i === wkt ? [] : [[name, (row[i] ?? '').trim()]])));
		let geometry: Geometry | null = null;
		if (wkt >= 0) geometry = parseWkt(row[wkt] ?? '');
		else if (lng >= 0 && lat >= 0) {
			const point = [degrees(row[lng]), degrees(row[lat])];
			if (point.every(Number.isFinite)) geometry = { type: 'Point', coordinates: point };
		}
		return { type: 'Feature', properties, geometry: geometry as Geometry };
	});
	return { type: 'FeatureCollection', features };
}
