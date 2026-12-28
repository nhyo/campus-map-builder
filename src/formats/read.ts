// Reads the map files the user has, whatever their format, as one GeoJSON FeatureCollection.
// Everything after this works on GeoJSON and does not know the format.

import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import type { FeatureCollection } from 'geojson';
import { JsonFileError, fileFailure, readJsonFile } from '../json-file.ts';
import { both } from '../text.ts';
import { readCsv } from './csv.ts';
import { readKml } from './kml.ts';
import { readShapefile } from './shapefile.ts';
import { decodeText } from './text.ts';
import { mapFileIn, unzipKml, zipEntries } from './zip.ts';

/**
 * `convertedFrom`: the projection a Shapefile was in; its coordinates are WGS 84 by now.
 * `unpackedFrom`: the file in the archive that the data is from.
 */
export type MapData = FeatureCollection & { convertedFrom?: string; unpackedFrom?: string };

/** Formats read besides GeoJSON (.geojson, .json). */
export const MAP_FORMATS = new Set(['.shp', '.kml', '.kmz', '.csv', '.tsv', '.zip']);

/** Property with the row number, for formats whose features often have nothing else to tell them apart. */
export const ROW = 'row';

interface Source {
	/** File name without folders. */
	name: string;
	bytes: Buffer;
	/** The names in its folder, and how to read one. */
	siblings: () => Promise<string[]>;
	open: (file: string) => Promise<Buffer>;
}

async function parse({ name, bytes, siblings, open }: Source): Promise<MapData> {
	const type = extname(name).toLowerCase();
	if (type === '.shp') return readShapefile(name.slice(0, -type.length), bytes, await siblings(), open);
	if (type === '.csv' || type === '.tsv') return readCsv(bytes);
	if (type === '.kml' || type === '.kmz') return readKml(type === '.kmz' ? unzipKml(bytes) : bytes);
	if (type === '.geojson') return JSON.parse(decodeText(bytes));
	const entries = zipEntries(bytes);
	const entry = mapFileIn(entries, MAP_FORMATS);
	const folder = posix.dirname(entry.name);
	const near = new Map(entries.filter((e) => posix.dirname(e.name) === folder).map((e) => [posix.basename(e.name), e]));
	const data = await parse({ name: posix.basename(entry.name), bytes: entry.read(), siblings: async () => [...near.keys()], open: async (file) => near.get(file)!.read() });
	return { ...data, unpackedFrom: posix.basename(entry.name) };
}

/** Name of the one map file in an archive; null when there is none, or not one alone. */
export async function mapFileInZip(path: string): Promise<string | null> {
	try {
		return posix.basename(mapFileIn(zipEntries(await readFile(path)), MAP_FORMATS).name);
	} catch {
		return null;
	}
}

async function readOther(path: string): Promise<MapData> {
	let bytes: Buffer;
	try {
		bytes = await readFile(path);
	} catch (error) {
		throw fileFailure(error);
	}
	let data: MapData;
	try {
		data = await parse({ name: basename(path), bytes, siblings: () => readdir(dirname(path)), open: (file) => readFile(join(dirname(path), file)) });
	} catch (error) {
		if (error instanceof JsonFileError) throw error;
		const reason = (error as Error).message;
		throw new JsonFileError('syntax', both(`文件不完整或已损坏（${reason}）`, `the file is incomplete or damaged (${reason})`));
	}
	// GeoJSON from an archive is taken as it is, like GeoJSON elsewhere.
	if (/\.geojson$/i.test(data.unpackedFrom ?? '')) return data;
	data.features.forEach((feature, i) => {
		feature.properties ??= {};
		if (!Object.keys(feature.properties).some((name) => name.toLowerCase() === ROW)) feature.properties[ROW] = String(i + 1);
	});
	return data;
}

/** A table or map file as parsed; a table without coordinates has features without geometry. Not checked for JSON files. */
export async function readDataFile(path: string): Promise<unknown> {
	return MAP_FORMATS.has(extname(path).toLowerCase()) ? readOther(path) : readJsonFile(path);
}

/** Like readDataFile, for files that must hold something to draw. */
export async function readMapFile(path: string): Promise<unknown> {
	const data = await readDataFile(path);
	if (/\.[ct]sv$/i.test((data as MapData | null)?.unpackedFrom ?? path) && !(data as MapData).features.some((feature) => feature.geometry)) {
		throw new JsonFileError(
			'table',
			both(
				'表格里没有坐标：需要经度和纬度两列（如 lng、lat 或 经度、纬度），或一列 WKT',
				'the table has no coordinates: it needs a longitude and a latitude column (such as lng and lat), or a WKT column'
			)
		);
	}
	return data;
}
