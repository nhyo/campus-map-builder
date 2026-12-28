// What a map file contains: geometry types, extent and, per property, its types,
// how often it is filled and example values.

import { basename } from 'node:path';
import type { Feature, FeatureCollection } from 'geojson';
import type { Bounds } from '../config/types.ts';
import { WGS84_NAMES } from '../display/build.ts';
import { BoundsBuilder, positionsOf } from '../geo/basic.ts';
import { insideGcjArea } from '../geo/china.ts';
import { readMapFile } from '../formats/read.ts';
import { isEmpty } from '../mapping/expression.ts';
import { both, type Bilingual } from '../text.ts';

export interface FieldProfile {
	name: string;
	types: string[];
	/** Features with a non-empty value. */
	filled: number;
	/** Different non-empty values. */
	distinct: number;
	samples: unknown[];
}

export interface FileProfile {
	file: string;
	/** The file in the archive that `file` is. */
	unpackedFrom?: string;
	features: Feature[];
	geometryTypes: Record<string, number>;
	bounds: Bounds | null;
	crs: string | null;
	/** The projection the file was in, when reading it converted the coordinates to WGS 84. */
	convertedFrom?: string;
	fields: FieldProfile[];
	/** Set for an OSM snapshot (paths and entrances, as `fetch` writes them) instead of GeoJSON. */
	snapshot?: { ways: number; entrances: number };
	/** Reasons why build would refuse the file. */
	problems: Bilingual[];
	/** What to check although build would accept the file. */
	hints: Bilingual[];
}

/** The name that may say what is in the file: "download.zip" says nothing, the file in it does. */
export const nameOf = (profile: FileProfile): string => basename(profile.unpackedFrom ?? profile.file);

/** Buildings further apart than this, km, are hardly one campus. */
const WIDE = 25;

const typeName = (value: unknown): string => (Array.isArray(value) ? 'array' : typeof value);

export function profileFields(features: Feature[]): FieldProfile[] {
	const fields = new Map<string, { types: Set<string>; filled: number; values: Set<string>; samples: unknown[] }>();
	for (const feature of features) {
		for (const [name, value] of Object.entries(feature?.properties ?? {})) {
			let field = fields.get(name);
			if (!field) fields.set(name, (field = { types: new Set(), filled: 0, values: new Set(), samples: [] }));
			if (isEmpty(value)) continue;
			field.filled += 1;
			field.types.add(typeName(value));
			const key = typeof value === 'object' ? JSON.stringify(value) : String(value);
			if (field.values.has(key)) continue;
			field.values.add(key);
			if (field.samples.length < 3) field.samples.push(value);
		}
	}
	return [...fields].map(([name, f]) => ({ name, types: [...f.types].sort(), filled: f.filled, distinct: f.values.size, samples: f.samples }));
}

/** Reads and profiles one file; throws a JsonFileError when it cannot be read. */
export async function profileFile(file: string): Promise<FileProfile> {
	const data = (await readMapFile(file)) as (Partial<FeatureCollection> & { crs?: { properties?: { name?: string } }; convertedFrom?: string; unpackedFrom?: string }) | null;
	const profile: FileProfile = { file, features: [], geometryTypes: {}, bounds: null, crs: data?.crs?.properties?.name ?? null, fields: [], problems: [], hints: [] };
	if (data?.convertedFrom) profile.convertedFrom = data.convertedFrom;
	if (data?.unpackedFrom) profile.unpackedFrom = data.unpackedFrom;
	const osm = data as { nodes?: Record<string, [number, number]>; ways?: unknown[]; entrances?: unknown[] } | null;
	if (osm && !data?.type && osm.nodes && typeof osm.nodes === 'object' && Array.isArray(osm.ways)) {
		profile.snapshot = { ways: osm.ways.length, entrances: osm.entrances?.length ?? 0 };
		const box = new BoundsBuilder();
		for (const position of Object.values(osm.nodes)) box.add(position);
		profile.bounds = box.toBounds();
		if (!osm.ways.length) profile.problems.push(both('没有任何道路', 'it has no ways'));
		return profile;
	}
	if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
		profile.problems.push(both('不是 GeoJSON FeatureCollection', 'not a GeoJSON FeatureCollection'));
		return profile;
	}
	profile.features = data.features;
	const box = new BoundsBuilder();
	let beyondDegrees = false;
	let latitudeBeyond90 = false;
	for (const feature of data.features) {
		const type = feature?.geometry?.type ?? 'null';
		profile.geometryTypes[type] = (profile.geometryTypes[type] ?? 0) + 1;
		for (const position of positionsOf(feature?.geometry as never)) {
			box.add(position);
			const [x, y] = position as [number, number];
			if (Math.abs(x) > 180 || Math.abs(y) > 180) beyondDegrees = true;
			else if (Math.abs(y) > 90) latitudeBeyond90 = true;
		}
	}
	profile.bounds = box.toBounds();
	profile.fields = profileFields(data.features);
	if (!data.features.length) profile.problems.push(both('没有任何要素', 'it has no features'));
	if (profile.crs && !WGS84_NAMES.has(profile.crs)) {
		profile.problems.push(both(`坐标系是 ${profile.crs}，要先转换成 WGS 84（EPSG:4326）`, `the coordinate system is ${profile.crs}; convert it to WGS 84 (EPSG:4326) first`));
	} else if (beyondDegrees) {
		profile.problems.push(both('坐标不是经纬度（像是以米为单位的投影坐标），要先转换成 WGS 84（EPSG:4326）', 'the coordinates are not degrees (they look projected, in metres); convert to WGS 84 (EPSG:4326) first'));
	} else if (latitudeBeyond90) {
		profile.problems.push(both('坐标顺序像是 [纬度, 经度]：修正数据，或设 normalize.fixAxisOrder: true', 'the coordinates look like [lat, lng]: fix the data, or set normalize.fixAxisOrder: true'));
	}
	const b = profile.bounds;
	if (!profile.problems.length && b) {
		const [width, height] = [(b.east - b.west) * 111.2 * Math.cos((((b.north + b.south) / 2) * Math.PI) / 180), (b.north - b.south) * 111.2];
		const km = Math.round(Math.hypot(width, height));
		if (km > WIDE) profile.hints.push(both(`要素分布在约 ${km} 公里的范围里，像是有几个校区，地图会打开在建筑最密的地方：只要一个校区时，用 where 筛选`, `the features are spread over about ${km} km, probably several campuses, and the map opens where buildings are densest: to keep one campus, use where`));
	}
	const fromOsm = String((data as { source?: { source?: unknown } }).source?.source ?? '').startsWith('OpenStreetMap') || profile.fields.some((f) => f.name === 'osmId');
	if (!profile.problems.length && b && !fromOsm && !profile.convertedFrom && insideGcjArea([b.west, b.south]) && insideGcjArea([b.east, b.north])) {
		profile.hints.push(
			both(
				'数据如果出自高德、腾讯或百度地图，坐标会偏移几百米以上，文件里看不出来：给这个输入加 "crs": "GCJ-02"（高德、腾讯）或 "BD-09"（百度）',
				'if the data comes from Amap, Tencent or Baidu maps, it is shifted by hundreds of metres, which the file does not show: give this input "crs": "GCJ-02" (Amap, Tencent) or "BD-09" (Baidu)'
			)
		);
	}
	return profile;
}
