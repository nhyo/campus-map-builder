// From the coordinate system in a Shapefile's .prj to WGS 84.

import proj4 from 'proj4';
import type { Position } from 'geojson';
import { JsonFileError } from '../json-file.ts';
import { both } from '../text.ts';

/** Datums within a metre or two of WGS 84. Others are off by up to hundreds of metres unless shifted. */
const LIKE_WGS84 = /wgs.?(19)?84|north.american.(datum.)?(of.)?1983|nad.?(19)?83|nad.?2011|china.?(geodetic.coordinate.system.)?2000|cgcs.?2000|etrs|european.terrestrial.reference|geocentric.datum.of.australia|gda.?(19)?(94|2020)|jgd.?20|japanese.geodetic.datum.20|nzgd.?2000|new.zealand.geodetic.datum.2000|sirgas|itrf|rgf.?(19)?93|reseau.geodesique.francais.1993|korea.*2000|geocentric.datum.of.korea|twd.?(19)?97|taiwan.*1997|sistema.de.referencia.geocentrico|magna|posgar|greenland.1996|geodezicheskaya.sistema.koordinat.2011|gsk.?2011|saudi.arabia.geodetic.reference.frame|turkish.national.reference.frame|oman.national.geodetic.datum.2014|referensi.geospasial.indonesia|datum.geodesi.nasional.1995|dgn.?1995|geodetic.datum.of.malaysia.2000|gdm.?2000|brunei.*2009|gdbd.?2009/i;

export interface Projection {
	name: string;
	toWgs84: ((position: Position) => Position) | null;
}

const quoted = (wkt: string, key: string) => new RegExp(`\\b(?:${key})\\s*[\\[(]\\s*"([^"]*)"`, 'i').exec(wkt)?.[1];
const round = (v: number) => Number(v.toFixed(7));

export function readProjection(wkt: string): Projection {
	const name = quoted(wkt, 'PROJCS|PROJCRS|GEOGCS|GEOGCRS|GEODCRS') ?? '';
	const datum = quoted(wkt, 'DATUM|ENSEMBLE') ?? '';
	const refuse = (zh: string, en: string) =>
		new JsonFileError('syntax', both(`坐标系是 ${name || '未知'}，${zh}；请在 QGIS 里另存为 EPSG:4326`, `the coordinate system is ${name || 'unknown'}, ${en}; save it as EPSG:4326 in QGIS`));
	if (!datum) throw refuse('认不出来', 'which is not recognised');
	if (!LIKE_WGS84.test(datum.replaceAll('_', ' ')) && !/TOWGS84/i.test(wkt)) {
		throw refuse(`它的基准面 ${datum} 这里不能准确换算，结果可能偏几十到几百米`, `and its datum ${datum} cannot be converted exactly here; the result could be tens to hundreds of metres off`);
	}
	// Counts metres towards the south and west.
	if (/south[ _.-]?orient/i.test(wkt)) throw refuse('坐标轴朝南，这里不支持', 'whose axes point south, which is not supported here');
	const projected = /^\s*PROJ/i.test(wkt);
	const shifted = /TOWGS84/i.test(wkt) && !LIKE_WGS84.test(datum.replaceAll('_', ' '));
	const meridian = Number(/PRIMEM\s*[[(]\s*"[^"]*"\s*,\s*([-\d.]+)/i.exec(wkt)?.[1] ?? 0);
	if (!projected && !shifted && !meridian) return { name, toWgs84: null };
	let convert: (position: number[]) => number[];
	try {
		const converter = proj4(wkt, 'WGS84');
		convert = (position) => converter.forward(position);
	} catch (error) {
		throw refuse(`无法换算（${(error as Error).message ?? error}）`, `which cannot be converted (${(error as Error).message ?? error})`);
	}
	return {
		name,
		toWgs84: (position) => {
			const [lng, lat] = convert([position[0]!, position[1]!]);
			if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw refuse('但有坐标不在它的范围内', 'but some coordinates are outside its area');
			return [round(lng!), round(lat!)];
		}
	};
}
