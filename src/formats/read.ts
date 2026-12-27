// Reads the map files the user has, whatever their format, as one GeoJSON FeatureCollection.
// Everything after this works on GeoJSON and does not know the format.

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import type { FeatureCollection } from 'geojson';
import { JsonFileError, fileFailure, readJsonFile } from '../json-file.ts';
import { both } from '../text.ts';
import { readCsv } from './csv.ts';
import { readKml } from './kml.ts';
import { readShapefile } from './shapefile.ts';
import { unzipKml } from './zip.ts';

/** `convertedFrom`: the projection a Shapefile was in; its coordinates are WGS 84 by now. */
export type MapData = FeatureCollection & { convertedFrom?: string };

/** Formats read besides GeoJSON (.geojson, .json). */
export const MAP_FORMATS = new Set(['.shp', '.kml', '.kmz', '.csv', '.tsv']);

/** Property with the row number, for formats whose features often have nothing else to tell them apart. */
export const ROW = 'row';

async function readOther(path: string, type: string): Promise<MapData> {
	let bytes: Buffer;
	try {
		bytes = await readFile(path);
	} catch (error) {
		throw fileFailure(error);
	}
	let data: MapData;
	try {
		if (type === '.shp') data = await readShapefile(path, bytes);
		else if (type === '.csv' || type === '.tsv') data = readCsv(bytes);
		else data = readKml(type === '.kmz' ? unzipKml(bytes) : bytes);
	} catch (error) {
		if (error instanceof JsonFileError) throw error;
		const reason = (error as Error).message;
		throw new JsonFileError('syntax', both(`文件不完整或已损坏（${reason}）`, `the file is incomplete or damaged (${reason})`));
	}
	data.features.forEach((feature, i) => {
		feature.properties ??= {};
		if (!Object.keys(feature.properties).some((name) => name.toLowerCase() === ROW)) feature.properties[ROW] = String(i + 1);
	});
	return data;
}

/** A table or map file as parsed; a table without coordinates has features without geometry. Not checked for JSON files. */
export async function readDataFile(path: string): Promise<unknown> {
	const type = extname(path).toLowerCase();
	return MAP_FORMATS.has(type) ? readOther(path, type) : readJsonFile(path);
}

/** Like readDataFile, for files that must hold something to draw. */
export async function readMapFile(path: string): Promise<unknown> {
	const data = await readDataFile(path);
	if (/\.[ct]sv$/i.test(path) && !(data as MapData).features.some((feature) => feature.geometry)) {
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
