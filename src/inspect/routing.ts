// Recognises the files that routes need and the map does not draw: outdoor paths and the
// points of entrances, elevators and stairs. Like the layer drafts, a guess to check.

import type { Feature } from 'geojson';
import { evaluate, isEmpty, type ExpressionInput } from '../mapping/expression.ts';
import { coordKey, linesOf } from '../routing/geometry.ts';
import { both, type Bilingual } from '../text.ts';
import type { InputSpec } from '../config/types.ts';
import { nameOf, type FileProfile } from './profile.ts';
import { BUILDING_ID, FLOOR, ROW_ID, byName, plain, suggestFields } from './suggest.ts';

export const POINT_ROLES = ['entrances', 'elevators', 'stairs'] as const;
export type PointRole = (typeof POINT_ROLES)[number];
export const ROUTING_ROLES = ['outdoor', ...POINT_ROLES] as const;
export type RoutingRole = (typeof ROUTING_ROLES)[number];

export interface RoleGuess {
	role: RoutingRole;
	reason: Bilingual;
}

export interface RoutingSuggestion {
	role: RoutingRole;
	file: string;
	features: number;
	/** The filter, when the file holds other kinds of features too. */
	where?: NonNullable<InputSpec['where']>;
	/** `routing.outdoor.source`, for outdoor paths. */
	source?: 'osm-snapshot' | 'geojson';
	fields: { target: string; expression: ExpressionInput; reason: Bilingual; uncovered: number }[];
	objectId?: string;
	/** Required targets nothing in the data points to. */
	open: { target: string; reason: Bilingual }[];
	hints: Bilingual[];
}

const NAMES: Record<PointRole, RegExp> = {
	entrances: /entrance|entry|(^|[^a-z])doors?([^a-z]|$)|入口|出入口|楼门/i,
	elevators: /elevator|(^|[^a-z])lifts?([^a-z]|$)|电梯/i,
	stairs: /stair|楼梯/i
};
export const OUTDOOR = /outdoor|sidewalk|footway|footpath|walkway|pedestrian|street|(^|[^a-z])(paths?|roads?)([^a-z]|$)|步道|步行|道路|人行|室外/i;

/** The kind of point a name stands for, when it stands for one. */
export function pointRole(name: string): PointRole | null {
	const matches = POINT_ROLES.filter((role) => NAMES[role].test(name));
	return matches.length === 1 ? matches[0]! : null;
}

export function guessRole(profile: FileProfile): RoleGuess | null {
	if (profile.snapshot) return { role: 'outdoor', reason: both('fetch 写出的 OSM 道路快照', 'the OSM snapshot of paths that fetch writes') };
	const total = profile.features.length;
	const count = (type: string) => (profile.geometryTypes[type] ?? 0) + (profile.geometryTypes[`Multi${type}`] ?? 0);
	const name = nameOf(profile);
	const mostly = (field: string) => (profile.fields.find((f) => f.name === field)?.filled ?? 0) >= total / 2;
	if (!total) return null;
	if (count('LineString') === total) {
		if (mostly('highway')) return { role: 'outdoor', reason: both('线数据，有 OpenStreetMap 的 highway 字段', 'lines with the highway field of OpenStreetMap') };
		// Lines that name a building or a floor are indoor lines, whatever the file is called.
		const indoor = [...byName(profile.fields, FLOOR), ...byName(profile.fields, BUILDING_ID)].length > 0;
		if (!indoor && OUTDOOR.test(name)) return { role: 'outdoor', reason: both('线数据，文件名像室外道路，没有建筑和楼层字段', 'lines, the file name suggests outdoor paths, and there is no building or floor field') };
		return null;
	}
	if ((profile.geometryTypes.Point ?? 0) !== total) return null;
	const role = pointRole(name);
	if (role) return { role, reason: both('点数据，由文件名判断', 'points, judging by the file name') };
	if (!POINT_ROLES.some((r) => NAMES[r].test(name)) && mostly('entrance')) return { role: 'entrances', reason: both('点数据，有 OpenStreetMap 的 entrance 字段', 'points with the entrance field of OpenStreetMap') };
	return null;
}

const ENTRANCE_NAME = ['entrancename', 'doorname', 'name', '入口名称', '名称', 'title', 'label'];
const ACCESSIBLE = ['accessible', 'isaccessible', 'accessibility', 'ada', 'adaaccessible', 'isada', 'wheelchair', 'wheelchairaccessible', 'stepfree', '无障碍', '是否无障碍'];
/** A pattern for the config, which has no flags. */
const ACCESSIBLE_NAME = '^(?!.*([Nn]ot |[Nn]on[- ]?|非|不)(ADA|[Aa]ccessible|[Ww]heelchair|无障碍)).*((^|[^A-Za-z])(ADA|[Aa]ccessible|[Ww]heelchair)([^a-z]|$)|无障碍|轮椅).*$';
const YES = new Set(['yes', 'y', 'true', 't', '1', 'accessible', 'ada', 'designated', '是', '有', '无障碍']);
const NO = new Set(['no', 'n', 'false', 'f', '0', 'notaccessible', 'inaccessible', 'nonada', '否', '无', '没有']);

/** The mapping for one file. */
export function suggestRouting(role: RoutingRole, profile: FileProfile): RoutingSuggestion {
	const { features, fields } = profile;
	const total = features.length;
	const result: RoutingSuggestion = { role, file: profile.file, features: profile.snapshot?.ways ?? total, fields: [], open: [], hints: [] };
	if (role === 'outdoor') {
		result.source = profile.snapshot ? 'osm-snapshot' : 'geojson';
		const split = profile.snapshot ? null : disconnected(features);
		if (split) {
			result.hints.push(
				both(
					`这些线分成 ${split.parts} 个互不相连的部分，最大的只含 ${split.largest}/${total} 条：线要在路口共用坐标点才算相通，否则规划不出路线`,
					`these lines form ${split.parts} parts that do not connect, the largest with ${split.largest} of ${total} lines: lines only meet where they share a position, and without that there are no routes`
				)
			);
		}
		return result;
	}
	if (role === 'entrances') {
		const nameField = byName(fields, ENTRANCE_NAME)[0];
		if (nameField) result.fields.push({ target: 'name', expression: nameField.name, reason: both(`字段名 ${nameField.name}`, `the field name ${nameField.name}`), uncovered: total - nameField.filled });
		for (const field of byName(fields, ACCESSIBLE)) {
			const map = accessibleMap(features, field.name);
			if (!map) continue;
			result.fields.push({ target: 'accessible', expression: { field: field.name, map }, reason: both(`字段名 ${field.name} 和它的值；认不出的值按“未知”处理`, `the field name ${field.name} and its values; values not recognised count as unknown`), uncovered: total - field.filled });
			break;
		}
		// "North ADA Entrance": the name says it.
		const words = new RegExp(ACCESSIBLE_NAME);
		if (nameField && !result.fields.some((f) => f.target === 'accessible') && features.some((f) => words.test(String(f?.properties?.[nameField.name] ?? '')))) {
			const uncovered = features.filter((f) => !words.test(String(f?.properties?.[nameField.name] ?? ''))).length;
			result.fields.push({ target: 'accessible', expression: { field: nameField.name, match: ACCESSIBLE_NAME, map: { '*': true }, default: 'unknown' }, reason: both(`${nameField.name} 里写着 ADA、无障碍等字样`, `${nameField.name} says ADA, accessible or the like`), uncovered });
		}
	} else {
		// Same rules as for indoor lines: the building and floor must be in the data.
		const draft = suggestFields('hallways', [profile]);
		result.fields = draft.fields.filter((f) => f.target === 'buildingId' || f.target === 'floor');
		result.open = draft.open;
	}
	const id = byName(fields, ROW_ID).find((f) => f.filled === total && f.distinct === total);
	// OBJECTID is what build reads by default.
	if (id && id.name !== 'OBJECTID') result.objectId = id.name;
	return result;
}

function accessibleMap(features: Feature[], field: string): Record<string, unknown> | null {
	const map: Record<string, unknown> = {};
	for (const feature of features) {
		const { value } = evaluate({ field }, { properties: feature?.properties, geometry: feature?.geometry });
		if (isEmpty(value) || typeof value === 'object') continue;
		const word = plain(String(value));
		if (YES.has(word)) map[String(value)] = true;
		else if (NO.has(word)) map[String(value)] = false;
	}
	return Object.keys(map).length ? { ...map, '*': 'unknown' } : null;
}

/** How lines fall apart when they meet only at shared positions; null when most of them connect. */
function disconnected(features: Feature[]): { parts: number; largest: number } | null {
	const parent = features.map((_, i) => i);
	const find = (i: number): number => {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
		return i;
	};
	const owner = new Map<string, number>();
	features.forEach((feature, i) => {
		for (const line of linesOf(feature?.geometry as never)) {
			for (const position of line) {
				const key = coordKey(position as never);
				const other = owner.get(key);
				if (other === undefined) owner.set(key, i);
				else parent[find(i)] = find(other);
			}
		}
	});
	const sizes = new Map<number, number>();
	features.forEach((_, i) => sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1));
	const largest = Math.max(...sizes.values());
	return largest < features.length / 2 ? { parts: sizes.size, largest } : null;
}
