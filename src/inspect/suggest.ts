// Guesses the input layer of a file and a mapping for its fields. Everything here is a
// draft for a person to check: each suggestion says what it is based on, and a target
// without evidence in the data stays open.

import type { Feature } from 'geojson';
import { LINE_LAYERS, type InputSpec, type LayerName, type TargetField } from '../config/types.ts';
import { BoundsBuilder, positionsOf } from '../geo/basic.ts';
import { checkExpression, evaluate, isEmpty, type ExpressionInput } from '../mapping/expression.ts';
import { both, type Bilingual } from '../text.ts';
import { ROW } from '../formats/read.ts';
import { nameOf, profileFields, type FieldProfile, type FileProfile } from './profile.ts';

export type LayerGuess = { layer: LayerName; reason: Bilingual } | { layer: null; reason: Bilingual };

export interface FieldSuggestion {
	target: TargetField;
	expression: ExpressionInput;
	reason: Bilingual;
	/** Features the suggested source field is empty for (they would be skipped or left unnamed). */
	uncovered: number;
}

export interface LayerSuggestion {
	layer: LayerName;
	files: string[];
	/** The filter of files that hold other kinds of features too, by file. */
	where?: Record<string, NonNullable<InputSpec['where']>>;
	features: number;
	fields: FieldSuggestion[];
	/** Required targets nothing in the data points to. */
	open: { target: TargetField; reason: Bilingual }[];
}

export const plain = (name: string): string => name.toLowerCase().replace(/[\s_:.-]/g, '');

export const HALLWAY = /hall|corridor|circulation|走廊|通道/i;
/** For areas: "Residence Halls" are buildings. */
export const HALLWAY_AREA = /hall(?!s)(?<!(residence|dining|lecture|student)[ _-]?hall)|corridor|circulation|走廊|通道/i;
export const OTHER_LEVEL = /different.?level|level.?change|stair|ramp|换层|跨层|楼梯|坡道/i;

// Shapefiles cut field names after ten letters: "BuildingNa", "building_i".
export const BUILDING_ID = ['buildingid', 'bldgid', 'buildingcode', 'bldgcode', 'buildingnumber', 'bldgnumber', 'buildingnum', 'bldgnum', 'buildingno', 'bldgno', 'buildingco', 'buildingnu', 'buildingi', 'buildid', 'buildcode', 'buildnum', 'buildno', 'building', 'bldg', 'facilityid', 'facilitycode', '楼号', '楼栋号', '楼栋编号', '楼宇编号', '建筑编号', '建筑id'];
export const ROW_ID = ['featureid', 'segmentid', 'routeid', 'edgeid', 'lineid', 'osmid', 'globalid', 'objectid', 'id', 'fid', 'code', '编号'];
export const FLOOR = ['floor', 'floorid', 'floorcode', 'floornumber', 'floornumbe', 'floornum', 'floorno', 'flr', 'level', 'levelid', 'levelcode', 'lvl', 'story', 'storey', '楼层', '楼层号', '楼层编号', '层', '层号'];
const BUILDING_NAME = ['buildingname', 'buildingna', 'bldgname', 'buildname', 'buildingnamelabel', 'bldgnamelabel', 'buildinglongname', 'bldglongname', '建筑名称', '楼栋名称', '楼宇名称', '楼名', 'name', '名称', 'namezh', 'nameen', 'title', 'label'];

/** The named places `fetch` saves as clues for `names`: shops, areas and offices, not buildings. */
export const isPlacesFile = (profile: FileProfile): boolean => /^places\b/i.test(nameOf(profile)) && profile.fields.some((f) => f.name === 'osmId');

export const BOUNDARY = /boundar(y|ies)|campus[ _-]?(area|extent|limits?|outline|perimeter)|校界|边界|(校园|校区)(范围|轮廓)/i;
/** "Building boundaries" are outlines of buildings. */
const OF_BUILDINGS = /build|bldg|footprint|建筑|楼/i;

/**
 * Of the files taken for buildings, those that are the campus itself: a few areas around
 * more than half of the buildings in the other files. Catches boundaries with any name.
 */
export function campusOutlines(profiles: FileProfile[]): FileProfile[] {
	const centres = new Map(
		profiles.map((profile) => [
			profile,
			profile.features.flatMap((feature) => {
				const box = new BoundsBuilder();
				for (const position of positionsOf(feature?.geometry as never)) box.add(position);
				const b = box.toBounds();
				return b ? [[(b.west + b.east) / 2, (b.south + b.north) / 2] as const] : [];
			})
		])
	);
	return profiles.filter((profile) => {
		const { bounds: b, features } = profile;
		if (!b || features.length > 3) return false;
		const others = profiles.filter((other) => other !== profile).flatMap((other) => centres.get(other)!);
		const inside = others.filter(([x, y]) => x > b.west && x < b.east && y > b.south && y < b.north).length;
		return others.length >= 5 && inside > others.length / 2;
	});
}

export const CAMPUS_OUTLINE = both(
	'像是校园边界，不是建筑；确实是建筑时用 --layer buildings 指定',
	'this looks like the campus boundary, not a building; if it is a building, say so with --layer buildings'
);

export function guessLayer(profile: FileProfile): LayerGuess {
	const total = profile.features.length;
	const count = (...types: string[]) => types.reduce((sum, type) => sum + (profile.geometryTypes[type] ?? 0), 0);
	const areas = count('Polygon', 'MultiPolygon');
	const lines = count('LineString', 'MultiLineString');
	const points = count('Point', 'MultiPoint');
	const name = nameOf(profile);
	if (!total) return { layer: null, reason: both('没有要素', 'no features') };
	if (isPlacesFile(profile)) return { layer: null, reason: both('fetch 抓取的地点名称，只供 names 整理楼名时用', 'named places from fetch, used only by names') };
	if (points > areas && points > lines) {
		return {
			layer: null,
			reason: both(
				'是点数据，看不出是什么：显示图层只收面和线。是入口、电梯或楼梯时用 --layer entrances、elevators 或 stairs 指定',
				'points of an unknown kind: the display layers take areas and lines only. For entrances, elevators or stairs, say so with --layer entrances, elevators or stairs'
			)
		};
	}
	if (areas >= lines) {
		if (BOUNDARY.test(name) && !OF_BUILDINGS.test(name)) return { layer: null, reason: CAMPUS_OUTLINE };
		return HALLWAY_AREA.test(name)
			? { layer: 'hallways', reason: both('面数据，文件名像走廊', 'areas, and the file name suggests hallways') }
			: { layer: 'buildings', reason: both('面数据', 'areas') };
	}
	const highway = profile.fields.find((f) => f.name === 'highway');
	if (highway && highway.filled >= total / 2) {
		return {
			layer: null,
			reason: both(
				'是 OpenStreetMap 道路（有 highway 字段）：属于室外路网，不是室内通道线。规划路线时写进 routing.outdoor（source: "geojson"）',
				'OpenStreetMap ways (they have a highway field): an outdoor network, not indoor lines. For routes, use it in routing.outdoor (source: "geojson")'
			)
		};
	}
	return OTHER_LEVEL.test(name)
		? { layer: 'differentLevel', reason: both('线数据，文件名像换层连接', 'lines, and the file name suggests a change of level') }
		: { layer: 'routes', reason: both('线数据', 'lines') };
}

const isScalar = (field: FieldProfile) => field.filled > 0 && !field.types.includes('object') && !field.types.includes('array');

/** Fields whose name is in the list, in the order of the list. */
export function byName(fields: FieldProfile[], names: string[]): FieldProfile[] {
	return names.flatMap((name) => fields.filter((field) => isScalar(field) && plain(field.name) === name));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export interface CompositeCode {
	field: string;
	/** Two groups: building part and floor part (leading zeros of a plain number dropped). */
	pattern: string;
	matched: number;
	filled: number;
	sample: string;
}

/** A code such as "01-165-04" that holds the building and, last, the floor. */
export function findComposite(features: Feature[], fields: FieldProfile[]): CompositeCode | null {
	let best: (CompositeCode & { score: number }) | null = null;
	for (const field of fields) {
		if (!isScalar(field) || !field.types.includes('string')) continue;
		const namesFloor = /floor|level|flr|楼层/i.test(field.name);
		const namesBuilding = /building|bldg|楼|建筑/i.test(field.name);
		// A room code ends with the room, not the floor.
		if ((!namesFloor && !namesBuilding) || /room|房间/i.test(field.name)) continue;
		const values = features.map((f) => f?.properties?.[field.name]).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
		for (const separator of ['-', '_', '/', '.']) {
			const byParts = new Map<number, string[][]>();
			for (const value of values) {
				const parts = value.trim().split(separator);
				if (parts.length < 2 || parts.some((p) => !p || /\s/.test(p))) continue;
				byParts.set(parts.length, [...(byParts.get(parts.length) ?? []), parts]);
			}
			const [size, rows] = [...byParts].sort((a, b) => b[1].length - a[1].length)[0] ?? [0, []];
			if (rows.length < values.length * 0.9) continue;
			// Two parts are only read as building + floor when the name says there is a floor.
			if (size < 3 && !namesFloor) continue;
			if (rows.some((parts) => parts.at(-1)!.length > 4)) continue;
			const buildings = new Set(rows.map((parts) => parts.slice(0, -1).join(separator)));
			const floors = new Set(rows.map((parts) => parts.at(-1)!));
			if (floors.size > 60 || (!namesFloor && buildings.size === new Set(rows.map((p) => p.join(separator))).size)) continue;
			const sep = escape(separator);
			const one = `[^${sep}\\s]+`;
			const candidate = {
				field: field.name,
				pattern: `^(${Array(size - 1).fill(one).join(sep)})${sep}(?:0+(?=[0-9]+$))?(${one})$`,
				matched: rows.length,
				filled: values.length,
				sample: values[0]!.trim(),
				score: (namesFloor ? 2 : 0) + (namesBuilding ? 1 : 0)
			};
			if (!best || candidate.score > best.score) best = candidate;
		}
	}
	return best;
}

export function suggestFields(layer: LayerName, profiles: FileProfile[]): LayerSuggestion {
	const all = profiles.flatMap((p) => p.features);
	// Rows without a place on the map ("Library: see Smith Hall") say nothing about the codes of the others.
	const placed = all.filter((f) => f?.geometry);
	const features = placed.length ? placed : all;
	const total = features.length;
	const fields = profileFields(features);
	const result: LayerSuggestion = { layer, files: profiles.map((p) => p.file), features: total, fields: [], open: [] };
	const add = (target: TargetField, expression: ExpressionInput, reason: Bilingual, covered = total) =>
		result.fields.push({ target, expression, reason, uncovered: total - covered });
	const named = (field: FieldProfile) => both(`字段名 ${field.name}`, `the field name ${field.name}`);

	const composite = findComposite(features, fields);
	const direct = (names: string[]) => byName(fields, names).find((f) => f.filled >= total / 2 && f.name !== composite?.field);
	// A full code (site-building-floor) wins over its parts: a part alone may not be unique,
	// and other layers often have only the full code.
	const fullCode = composite !== null && /floor|level|flr|楼层/i.test(composite.field);
	// OpenStreetMap's `building` is a type ("yes", "university"): far fewer values than names.
	const nameCount = Math.max(0, ...byName(fields, BUILDING_NAME).map((f) => f.distinct));
	const buildingField = fullCode ? undefined : byName(fields, BUILDING_ID).find((f) => f.filled >= total / 2 && f.distinct >= nameCount / 2 && !f.samples.includes('yes'));
	const floorField = fullCode ? undefined : direct(FLOOR);
	const fromCode = (group: string) => ({ field: composite!.field, transform: ['trim' as const], match: composite!.pattern, value: group });
	const codeReason = composite && both(`${composite.field} 的编码形式，例如 ${composite.sample}`, `the code in ${composite.field}, such as ${composite.sample}`);

	const names: FieldProfile[] = [];
	const unnamed = new Set(features);
	for (const field of byName(fields, BUILDING_NAME)) {
		const before = unnamed.size;
		for (const feature of unnamed) if (!isEmpty(feature?.properties?.[field.name])) unnamed.delete(feature);
		if (unnamed.size < before) names.push(field);
		if (!unnamed.size) break;
	}

	// Building
	const uncoded = buildingField && layer === 'buildings' ? features.filter((f) => isEmpty(f.properties?.[buildingField.name])) : [];
	// A few buildings without a code must not stop the rest. Names do not look like codes; row numbers may.
	const standIn = [...byName(fields, BUILDING_NAME), ...(profiles.length === 1 ? fields.filter((f) => f.name === ROW) : [])].find((field) => {
		const values = uncoded.map((f) => f.properties?.[field.name]);
		if (!values.length || values.some(isEmpty) || new Set(values.map(String)).size < values.length) return false;
		return !features.some((f) => values.includes(String(f.properties?.[buildingField!.name])));
	});
	if (buildingField && standIn) {
		add(
			'buildingId',
			{ firstOf: [buildingField.name, standIn.name] },
			both(`字段名 ${buildingField.name}；其中 ${uncoded.length} 个没有填，用 ${standIn.name} 代替`, `the field name ${buildingField.name}; ${standIn.name} stands in for the ${uncoded.length} without a value`)
		);
	} else if (buildingField) add('buildingId', buildingField.name, named(buildingField), buildingField.filled);
	else if (composite) add('buildingId', fromCode('$1'), codeReason!, composite.matched);
	else {
		// A row id names one building only when the file has one outline per building.
		const rowId = !floorField && layer === 'buildings' ? byName(fields, ROW_ID).find((f) => f.filled === total && f.distinct === total) : undefined;
		const ownName = byName(fields, BUILDING_NAME.slice(0, BUILDING_NAME.indexOf('name'))).find((f) => f.filled === total);
		// Drawn maps (KML) often have a name and nothing else. On a hallway `name` would be the hallway's.
		const alone = !floorField && layer === 'buildings';
		const generic = alone ? byName(fields, ['name', '名称']).find((f) => f.filled === total && f.distinct === total) : undefined;
		const row = alone && profiles.length === 1 ? fields.find((f) => f.name === ROW && f.distinct === total) : undefined;
		if (rowId) {
			add('buildingId', rowId.name, both(`${rowId.name} 对每个要素都唯一；前提是每栋建筑只有一个轮廓`, `${rowId.name} is unique per feature; this assumes one outline per building`));
		} else if (ownName) {
			add('buildingId', ownName.name, both(`没有建筑编号，用建筑名称 ${ownName.name} 代替`, `no building code; the building name ${ownName.name} stands in`));
		} else if (generic) {
			add('buildingId', generic.name, both(`没有建筑编号，用名称 ${generic.name} 代替（每个都不同）`, `no building code; ${generic.name} stands in, as every one is different`));
		} else if (row) {
			add('buildingId', row.name, both('没有编号，用文件里的行号代替；前提是每栋建筑只有一个轮廓', 'no code or id: the row number in the file stands in; this assumes one outline per building'));
		} else {
			result.open.push({ target: 'buildingId', reason: both('没有找到像建筑编号的字段', 'no field looks like a building code') });
		}
	}

	// Floor
	if (floorField) add('floor', floorField.name, named(floorField), floorField.filled);
	else if (composite) add('floor', fromCode('$2'), codeReason!, composite.matched);
	else if (layer === 'buildings') {
		add('floor', { const: 'unspecified' }, both('没有楼层字段：按“楼层未注明”处理', 'no floor field: treated as "floor not specified"'));
	} else {
		result.open.push({ target: 'floor', reason: both('没有找到像楼层的字段', 'no field looks like a floor') });
	}

	// Name: the first field, then others that fill its gaps.
	if (names.length) {
		const shown = names.map((f) => f.name);
		add(
			'buildingName',
			shown.length === 1 ? shown[0]! : { firstOf: shown },
			both(`字段名 ${shown.join('、')}`, `the field name${shown.length > 1 ? 's' : ''} ${shown.join(', ')}`),
			total - unnamed.size
		);
	}

	// Line id
	if (LINE_LAYERS.has(layer)) {
		const id = byName(fields, ROW_ID).find((f) => f.filled === total && f.distinct === total);
		if (id) add('featureId', id.name, both(`${id.name} 在本层唯一`, `${id.name} is unique in the layer`));
		else add('featureId', { generate: 'geometry-hash' }, both('没有唯一的 ID 字段：按几何生成（几何一变 ID 就变）', 'no unique id field: generated from the geometry (it changes when the geometry does)'));
	}
	return result;
}

/** A draft that may map `buildingId`; `layer` is how warnings name it. */
export interface IdSource {
	layer: string;
	fields: { target: string; expression: ExpressionInput }[];
}

/** Building ids a layer's draft gives; null when it has no buildingId. */
function draftIds(suggestion: IdSource, features: Feature[]): Set<string> | null {
	const field = suggestion.fields.find((f) => f.target === 'buildingId');
	if (!field) return null;
	const expression = checkExpression(field.expression, 'buildingId');
	const ids = new Set<string>();
	for (const feature of features) {
		const { value } = evaluate(expression, { properties: feature?.properties, geometry: feature?.geometry });
		if (!isEmpty(value)) ids.add(String(value).trim());
	}
	return ids;
}

/** Layers are linked by building id: warns when two drafts have (almost) no id in common. */
export function checkSharedIds(layers: { suggestion: IdSource; features: Feature[] }[]): Bilingual[] {
	const warnings: Bilingual[] = [];
	const withIds = layers.flatMap(({ suggestion, features }) => {
		const ids = draftIds(suggestion, features);
		return ids?.size ? [{ layer: suggestion.layer, ids }] : [];
	});
	const [first, ...rest] = withIds;
	for (const other of rest) {
		const shared = [...other.ids].filter((id) => first!.ids.has(id)).length;
		if (shared >= Math.min(first!.ids.size, other.ids.size) / 10) continue;
		const example = (ids: Set<string>) => JSON.stringify([...ids][0]);
		warnings.push(
			both(
				`${first!.layer} 和 ${other.layer} 的 buildingId 对不上（相同的 ${shared} 个；例如 ${example(first!.ids)} 和 ${example(other.ids)}）：两层要用同一种建筑编号`,
				`${first!.layer} and ${other.layer} do not share building ids (${shared} in common; e.g. ${example(first!.ids)} and ${example(other.ids)}): map both to the same building code`
			)
		);
	}
	return warnings;
}
