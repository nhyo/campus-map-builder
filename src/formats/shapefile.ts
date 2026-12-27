// ESRI Shapefiles: the geometry in .shp, the attributes in .dbf, the coordinate system in
// .prj and the text encoding in .cpg, all with the same name.

import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Feature, Geometry, Position } from 'geojson';
import { positionsOf } from '../geo/basic.ts';
import { JsonFileError } from '../json-file.ts';
import { both } from '../text.ts';
import { readProjection } from './projection.ts';
import type { MapData } from './read.ts';
import { decodeText, encodingLabel, guessEncoding } from './text.ts';

const area = (ring: Position[]) => {
	let sum = 0;
	for (let i = 1; i < ring.length; i += 1) sum += (ring[i]![0]! - ring[i - 1]![0]!) * (ring[i]![1]! + ring[i - 1]![1]!);
	return sum / 2;
};

function contains(ring: Position[], [x, y]: Position): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const [[xi, yi], [xj, yj]] = [ring[i] as [number, number], ring[j] as [number, number]];
		if (yi > y! !== yj > y! && x! < ((xj - xi) * (y! - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/** Outer rings run clockwise in a Shapefile and holes the other way; GeoJSON has it reversed. */
function polygons(rings: Position[][]): Geometry | null {
	const outer = rings.filter((ring) => area(ring) > 0);
	const holes = rings.filter((ring) => area(ring) < 0);
	// Some programs write every ring the wrong way round.
	const parts = (outer.length ? outer : holes).map((ring) => ({ ring, size: Math.abs(area(ring)), holes: [] as Position[][] }));
	if (!parts.length) return null;
	for (const hole of outer.length ? holes : []) {
		const around = parts.filter(({ ring }) => hole.filter((p) => contains(ring, p)).length > hole.length / 2).sort((a, b) => a.size - b.size)[0];
		if (around) around.holes.push(hole);
		else parts.push({ ring: hole, size: 0, holes: [] });
	}
	const wound = (ring: Position[], counterclockwise: boolean) => (area(ring) < 0 === counterclockwise ? ring : [...ring].reverse());
	const coordinates = parts.map(({ ring, holes: inner }) => [wound(ring, true), ...inner.map((hole) => wound(hole, false))]);
	return coordinates.length === 1 ? { type: 'Polygon', coordinates: coordinates[0]! } : { type: 'MultiPolygon', coordinates };
}

/** Heights and measures are left out. */
function geometryAt(shp: Buffer, start: number): Geometry | null {
	const type = shp.readInt32LE(start) % 10;
	const point = (at: number): Position => [shp.readDoubleLE(at), shp.readDoubleLE(at + 8)];
	if (shp.readInt32LE(start) === 31) throw new Error('3D objects (MultiPatch) are not supported');
	if (type === 0) return null;
	if (type === 1) return { type: 'Point', coordinates: point(start + 4) };
	if (type === 8) return { type: 'MultiPoint', coordinates: Array.from({ length: shp.readInt32LE(start + 36) }, (_, i) => point(start + 40 + i * 16)) };
	if (type !== 3 && type !== 5) throw new Error(`shape type ${shp.readInt32LE(start)}`);
	const [partCount, pointCount] = [shp.readInt32LE(start + 36), shp.readInt32LE(start + 40)];
	const first = start + 44 + partCount * 4;
	const starts = Array.from({ length: partCount }, (_, i) => shp.readInt32LE(start + 44 + i * 4));
	const lines = starts.map((from, i) => Array.from({ length: (starts[i + 1] ?? pointCount) - from }, (_, k) => point(first + (from + k) * 16)));
	if (type === 5) return polygons(lines);
	return lines.length === 1 ? { type: 'LineString', coordinates: lines[0]! } : { type: 'MultiLineString', coordinates: lines };
}

function readGeometries(shp: Buffer): (Geometry | null)[] {
	if (shp.length < 100 || shp.readInt32BE(0) !== 9994) throw new JsonFileError('syntax', both('不是 Shapefile', 'not a Shapefile'));
	const out: (Geometry | null)[] = [];
	const end = Math.min(shp.length, shp.readInt32BE(24) * 2);
	for (let at = 100; at + 12 <= end; ) {
		out.push(geometryAt(shp, at + 8));
		at += 8 + shp.readInt32BE(at + 4) * 2;
	}
	return out;
}

/** Encodings by the language byte of the .dbf, where it is reliable. */
const LANGUAGE: Record<number, string> = { 0x4d: 'gb18030', 0x7a: 'gb18030', 0x4f: 'big5', 0x78: 'big5', 0x13: 'shift_jis', 0x7b: 'shift_jis', 0x4e: 'euc-kr', 0x79: 'euc-kr' };

const trimmed = (bytes: Buffer): Buffer => {
	let end = bytes.indexOf(0);
	if (end < 0) end = bytes.length;
	while (end > 0 && bytes[end - 1] === 0x20) end -= 1;
	return bytes.subarray(0, end);
};

/** One row per shape; null for a deleted one. */
function readAttributes(dbf: Buffer, cpg: string | null): (Record<string, unknown> | null)[] {
	const [count, headerLength, rowLength] = [dbf.readUInt32LE(4), dbf.readUInt16LE(8), dbf.readUInt16LE(10)];
	const fields: { name: Buffer; type: string; at: number; length: number }[] = [];
	let offset = 1;
	for (let at = 32; at + 32 <= headerLength && dbf[at] !== 0x0d; at += 32) {
		const length = dbf[at + 16]!;
		fields.push({ name: trimmed(dbf.subarray(at, at + 11)), type: String.fromCharCode(dbf[at + 11]!), at: offset, length });
		offset += length;
	}
	const rows = Array.from({ length: count }, (_, i) => dbf.subarray(headerLength + i * rowLength, headerLength + (i + 1) * rowLength)).filter((row) => row.length === rowLength);
	const cell = (row: Buffer, field: { at: number; length: number }) => trimmed(row.subarray(field.at, field.at + field.length));
	const encoding =
		(cpg && encodingLabel(cpg)) ||
		LANGUAGE[dbf[29]!] ||
		// A text as long as its field may end in half a character.
		guessEncoding([...fields.map((f) => f.name).filter((n) => n.length < 10), ...rows.flatMap((row) => fields.filter((f) => f.type === 'C').flatMap((f) => (cell(row, f).length < f.length ? [cell(row, f)] : [])))]);
	const names = fields.map((f) => decodeText(f.name, encoding).trim());
	return rows.map((row) => {
		if (row[0] === 0x2a) return null;
		return Object.fromEntries(
			fields.map((field, i) => {
				const text = decodeText(cell(row, field), encoding).trim();
				let value: unknown = text;
				if (!text || /^\*+$/.test(text)) value = field.type === 'C' ? text : null;
				else if (field.type === 'N' || field.type === 'F') value = Number.isFinite(Number(text)) ? Number(text) : null;
				else if (field.type === 'L') value = /^[yt]$/i.test(text) ? true : /^[nf]$/i.test(text) ? false : null;
				else if (field.type === 'D') value = /^0+$/.test(text) ? null : text.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
				return [names[i], value];
			})
		);
	});
}

const mapped = (node: unknown, convert: (p: Position) => Position): unknown =>
	Array.isArray(node) ? (typeof node[0] === 'number' ? convert(node as Position) : node.map((inner) => mapped(inner, convert))) : node;

export async function readShapefile(path: string, shp: Buffer): Promise<MapData> {
	const name = basename(path, extname(path));
	const files = await readdir(dirname(path));
	const beside = async (type: string): Promise<Buffer | null> => {
		// Copied from Windows, the parts may differ in case.
		const file = files.find((f) => f === name + type) ?? files.find((f) => f.toLowerCase() === (name + type).toLowerCase());
		return file ? readFile(join(dirname(path), file)) : null;
	};
	const [dbf, prj, cpg] = [await beside('.dbf'), await beside('.prj'), await beside('.cpg')];
	const geometries = readGeometries(shp);
	const missing = (type: string, zh: string, en: string) => new JsonFileError('syntax', both(`缺少 ${name}${type}（${zh}）：Shapefile 的几个文件要放在一起`, `${name}${type} is missing (${en}): the files of a Shapefile belong together`));
	if (!dbf) throw missing('.dbf', '属性表', 'the attribute table');
	const rows = readAttributes(dbf, cpg && cpg.toString('latin1'));
	if (rows.length !== geometries.length) throw new Error(`${geometries.length} shapes but ${rows.length} rows in ${name}.dbf`);
	let projection = null;
	if (prj) projection = readProjection(decodeText(prj));
	else if (geometries.some((g) => [...positionsOf(g as never)].some(([x, y]) => Math.abs(x!) > 180 || Math.abs(y!) > 180))) {
		throw missing('.prj', '坐标系说明，坐标不是经纬度时必须有', 'the coordinate system, needed because the coordinates are not degrees');
	}
	const convert = projection?.toWgs84;
	const features = geometries.flatMap((geometry, i): Feature[] => {
		const properties = rows[i];
		if (!properties) return [];
		const own = geometry && convert ? ({ ...geometry, coordinates: mapped((geometry as { coordinates?: unknown }).coordinates, convert) } as Geometry) : geometry;
		return [{ type: 'Feature', properties, geometry: own as Geometry }];
	});
	return { type: 'FeatureCollection', features, ...(convert ? { convertedFrom: projection!.name } : {}) };
}
