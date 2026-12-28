// Files that hold several kinds of things, told apart by a field: hallway lines, elevator
// and stairs points drawn in one file (docs: indoor-lines). Each kind is handled like a file
// of its own, and the config picks it out again with `where`.

import type { Feature } from 'geojson';
import type { InputSpec, LayerName } from '../config/types.ts';
import { FOLDER_PATH, PATH_SEPARATOR } from '../formats/kml.ts';
import { both, type Bilingual } from '../text.ts';
import { profileFields, type FileProfile } from './profile.ts';
import { OUTDOOR, pointRole, type RoutingRole } from './routing.ts';
import { BOUNDARY, HALLWAY, HALLWAY_AREA, OTHER_LEVEL, isPlacesFile, plain } from './suggest.ts';

export type Where = NonNullable<InputSpec['where']>;

export interface Part {
	use: { layer: LayerName } | { role: RoutingRole };
	/** The features of this kind only. */
	profile: FileProfile;
	where: Where;
	reason: Bilingual;
}

export interface Split {
	parts: Part[];
	/** Features that no part takes. */
	left: Bilingual[];
}

const KIND = ['kind', 'featuretype', 'category', 'type', 'class', '类型', '类别', '种类'];
/** The layer a KML placemark is in. */
const FOLDER = 'folder';
const LINK = /skyway|tunnel|bridge|link|indoor|连廊|连桥|地道|室内/i;
const BUILDING = /building|outline|footprint|建筑|楼栋|楼宇/i;

/** Areas that people draw on campus maps and that are no buildings. */
const GROUNDS = /parking(?! *(garage|structure|deck|ramp|building))|(^|[^a-z])lots?([^a-z]|$)|lawn|landscap|(athletic|sports|playing) fields?|^construction$|停车(?!楼|库)|车位|绿地|草坪|草地|水体|湖|施工/i;

type Family = 'area' | 'line' | 'point';
const familyOf = (feature: Feature): Family | null => {
	const type = feature?.geometry?.type ?? '';
	return type.endsWith('Polygon') ? 'area' : type.endsWith('LineString') ? 'line' : type === 'Point' ? 'point' : null;
};

function useOf(value: string, family: Family, field: string): Part['use'] | null {
	if (family === 'point') {
		const role = pointRole(value);
		return role && { role };
	}
	// Like files, layers of areas are named after anything ("North campus"), and taken for buildings.
	if (family === 'area') return HALLWAY_AREA.test(value) ? { layer: 'hallways' } : BUILDING.test(value) || (field === FOLDER && !BOUNDARY.test(value) && !GROUNDS.test(value)) ? { layer: 'buildings' } : null;
	if (OTHER_LEVEL.test(value)) return { layer: 'differentLevel' };
	if (HALLWAY.test(value) || LINK.test(value)) return { layer: 'routes' };
	return OUTDOOR.test(value) ? { role: 'outdoor' } : null;
}

/**
 * The folders around each folder, innermost first, without those that hold the whole file
 * ("Campus map") and so tell nothing. Null when folders of one name are in different places.
 */
function outerFolders(features: Feature[]): Map<string, string[] | null> {
	const paths = features.map((f) => {
		const { folder, [FOLDER_PATH]: path } = f?.properties ?? {};
		return typeof path === 'string' ? path.split(PATH_SEPARATOR) : typeof folder === 'string' ? [folder] : [];
	});
	let shared = 0;
	while (paths.length && paths.every((path) => path.length > shared + 1 && path[shared] === paths[0]![shared])) shared += 1;
	const outer = new Map<string, string[] | null>();
	for (const path of paths) {
		if (!path.length) continue;
		const around = path.slice(shared, -1).reverse();
		const known = outer.get(path.at(-1)!);
		outer.set(path.at(-1)!, known === undefined || (known && known.join('\n') === around.join('\n')) ? around : null);
	}
	return outer;
}

/** What a folder holds, by its own name or else by the folders around it: "Lot 25" in "Parking". */
function useOfFolder(value: string, family: Family, around: string[]): Part['use'] | null {
	const grounds = [value, ...around].findIndex((name) => GROUNDS.test(name));
	const building = [value, ...around].findIndex((name) => BUILDING.test(name));
	if (family === 'area' && grounds >= 0 && (building < 0 || grounds < building)) return null;
	const own = useOf(value, family, FOLDER);
	// Any area is taken for a building in the end, so a folder around it may know better.
	const better = around.map((name) => useOf(name, family, family === 'area' ? '' : FOLDER)).find((use) => use !== null);
	return family === 'area' && !HALLWAY_AREA.test(value) && !BUILDING.test(value) ? (better ?? own) : (own ?? better ?? null);
}

/** Null when the file is to be taken as a whole. */
export function splitKinds(profile: FileProfile): Split | null {
	if (profile.snapshot || isPlacesFile(profile)) return null;
	const families = new Set(profile.features.map(familyOf));
	families.delete(null);
	const mixed = families.size > 1;
	// Outlines with a `type` ("Residence Hall") are one layer of buildings.
	if (!mixed && families.has('area')) return null;
	for (const name of [...KIND, FOLDER]) {
		const field = profile.fields.find((f) => plain(f.name) === name && f.types.length === 1 && f.types[0] === 'string');
		if (!field) continue;
		const split = splitBy(profile, field.name);
		const uses = new Set(split.parts.map(({ use }) => ('layer' in use ? use.layer : use.role)));
		// A file of one kind needs no filter, except in `kind` and folders: more kinds are likely to be drawn into it.
		if (name === 'kind' || name === FOLDER) {
			if (uses.size) return split;
			continue;
		}
		if (uses.size && mixed) return split;
		// Streets with stairs among them are still one outdoor network.
		uses.delete('outdoor');
		if (uses.size > 1) return split;
	}
	return null;
}

function splitBy(profile: FileProfile, field: string): Split {
	const groups = new Map<string, { use: Part['use']; features: Feature[]; values: Set<string> }>();
	const families = new Map<string, Set<Family | null>>();
	for (const feature of profile.features) {
		const value = feature?.properties?.[field];
		if (typeof value === 'string') families.set(value, (families.get(value) ?? new Set()).add(familyOf(feature)));
	}
	const outer = field.toLowerCase() === FOLDER ? outerFolders(profile.features) : null;
	const left = new Map<string, number>();
	/** Buildings marked with a point each. */
	const marked = new Map<string, number>();
	for (const feature of profile.features) {
		const value = feature?.properties?.[field];
		const text = typeof value === 'string' ? value : '';
		// The filter knows only the value, so one value for lines and points cannot be told apart.
		const own = families.get(text);
		const family = own?.size === 1 ? [...own][0]! : null;
		const use = !text.trim() || !family ? null : outer ? useOfFolder(text, family, outer.get(text) ?? []) : useOf(text, family, field);
		if (!use) {
			if (family === 'point' && BUILDING.test(text)) {
				marked.set(text, (marked.get(text) ?? 0) + 1);
				continue;
			}
			left.set(text, (left.get(text) ?? 0) + 1);
			continue;
		}
		const key = JSON.stringify(use);
		const group = groups.get(key) ?? { use, features: [], values: new Set<string>() };
		group.features.push(feature);
		group.values.add(text);
		groups.set(key, group);
	}
	return {
		parts: [...groups.values()].map(({ use, features, values }) => {
			const geometryTypes: Record<string, number> = {};
			for (const { geometry } of features) geometryTypes[geometry.type] = (geometryTypes[geometry.type] ?? 0) + 1;
			const list = [...values];
			const shown = list.map((v) => `${field} = ${v}`);
			return {
				use,
				profile: { ...profile, features, geometryTypes, fields: profileFields(features), hints: [] },
				where: { [field]: list.length === 1 ? list[0]! : list },
				reason: both(shown.join('、'), shown.join(', '))
			};
		}),
		left: [
			...[...marked].map(([value, count]) =>
				both(
					`${field} = ${value} 的 ${count} 个建筑只有点位，没有轮廓，画不出来；轮廓可以用 fetch 从 OpenStreetMap 抓取（见快速开始）`,
					`the ${count} buildings with ${field} = ${value} are points without an outline and cannot be drawn; fetch gets outlines from OpenStreetMap (see the quick start)`
				)
			),
			...unused(field, left)
		]
	};
}

/** Many small folders are named together. */
function unused(field: string, left: Map<string, number>): Bilingual[] {
	const all = [...left];
	const named = all.filter(([value]) => value.trim());
	const rest = named.length > 12 ? named.slice(10) : [];
	const lines = all.filter((entry) => !rest.includes(entry)).map(([value, count]) => {
		const what = value.trim() ? `${field} = ${value}` : null;
		return what
			? both(`${what} 的 ${count} 个要素认不出是什么，没有用上`, `${count} features with ${what} are of an unknown kind and not used`)
			: both(`${count} 个要素没有填 ${field}，没有用上`, `${count} features have no ${field} and are not used`);
	});
	if (rest.length) {
		const count = rest.reduce((sum, [, n]) => sum + n, 0);
		lines.push(both(`另外 ${rest.length} 种 ${field} 的 ${count} 个要素也没有用上（${rest.slice(0, 3).map(([v]) => v).join('、')} 等）`, `${count} more features with ${rest.length} other values of ${field} are not used either (${rest.slice(0, 3).map(([v]) => v).join(', ')}, …)`));
	}
	return lines;
}

/** Said when a file mixes geometries and nothing tells the kinds apart. */
export function mixedHint(profile: FileProfile): Bilingual | null {
	if (isPlacesFile(profile)) return null;
	const families = new Set(profile.features.map(familyOf));
	families.delete(null);
	if (families.size < 2) return null;
	return both(
		'点、线、面混在一个文件里，又没有字段能区分：加上 kind 字段（hallway、elevator、stairs、entrance），或分成几个文件',
		'points, lines or areas are mixed in one file and no field tells them apart: add a kind field (hallway, elevator, stairs, entrance), or use separate files'
	);
}

/** Values of the second filter that the first one does not let through. */
export function whereMisses(present: Where | undefined, wanted: Where | undefined): boolean {
	if (!present) return Boolean(wanted);
	if (!wanted) return false;
	return Object.entries(present).some(([key, value]) => {
		if (!(key in wanted)) return false;
		const allowed = [value].flat();
		return [wanted[key]!].flat().some((v) => !allowed.includes(v));
	});
}
