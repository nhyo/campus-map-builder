// Files that hold several kinds of things, told apart by a field: hallway lines, elevator
// and stairs points drawn in one file (docs: indoor-lines). Each kind is handled like a file
// of its own, and the config picks it out again with `where`.

import type { Feature } from 'geojson';
import type { InputSpec, LayerName } from '../config/types.ts';
import { both, type Bilingual } from '../text.ts';
import { profileFields, type FileProfile } from './profile.ts';
import { OUTDOOR, pointRole, type PointRole } from './routing.ts';
import { HALLWAY, OTHER_LEVEL, isPlacesFile, plain } from './suggest.ts';

export type Where = NonNullable<InputSpec['where']>;

export interface Part {
	use: { layer: LayerName } | { role: PointRole };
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
const LINK = /skyway|tunnel|bridge|link|indoor|连廊|连桥|地道|室内/i;
const BUILDING = /building|outline|footprint|建筑|楼栋|楼宇/i;

type Family = 'area' | 'line' | 'point';
const familyOf = (feature: Feature): Family | null => {
	const type = feature?.geometry?.type ?? '';
	return type.endsWith('Polygon') ? 'area' : type.endsWith('LineString') ? 'line' : type === 'Point' ? 'point' : null;
};

function useOf(value: string, family: Family): Part['use'] | 'outdoor' | null {
	if (family === 'point') {
		const role = pointRole(value);
		return role && { role };
	}
	if (family === 'area') return HALLWAY.test(value) ? { layer: 'hallways' } : BUILDING.test(value) ? { layer: 'buildings' } : null;
	if (OTHER_LEVEL.test(value)) return { layer: 'differentLevel' };
	if (HALLWAY.test(value) || LINK.test(value)) return { layer: 'routes' };
	return OUTDOOR.test(value) ? 'outdoor' : null;
}

/** Null when the file is to be taken as a whole. */
export function splitKinds(profile: FileProfile): Split | null {
	if (profile.snapshot || isPlacesFile(profile)) return null;
	const families = new Set(profile.features.map(familyOf));
	families.delete(null);
	const mixed = families.size > 1;
	// Outlines with a `type` ("Residence Hall") are one layer of buildings.
	if (!mixed && families.has('area')) return null;
	for (const name of KIND) {
		const field = profile.fields.find((f) => plain(f.name) === name && f.types.length === 1 && f.types[0] === 'string');
		if (!field) continue;
		const split = splitBy(profile, field.name);
		const uses = new Set(split.parts.map(({ use }) => JSON.stringify(use)));
		// A file of one kind needs no filter, except in `kind`: more kinds are likely to be drawn into it.
		if (uses.size && (mixed || uses.size > 1 || name === 'kind')) return split;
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
	const left = new Map<string, { count: number; outdoor: boolean }>();
	for (const feature of profile.features) {
		const value = feature?.properties?.[field];
		const text = typeof value === 'string' ? value : '';
		// The filter knows only the value, so one value for lines and points cannot be told apart.
		const own = families.get(text);
		const family = own?.size === 1 ? [...own][0]! : null;
		const use = text.trim() && family ? useOf(text, family) : null;
		if (!use || use === 'outdoor') {
			const entry = left.get(text) ?? { count: 0, outdoor: use === 'outdoor' };
			entry.count += 1;
			left.set(text, entry);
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
		left: [...left].map(([value, { count, outdoor }]) => {
			const what = value.trim() ? `${field} = ${value}` : null;
			if (outdoor) return both(`${what} 的 ${count} 个要素像室外道路，没有用上：室外道路要单独存一个文件`, `${count} features with ${what} look like outdoor paths and are not used: outdoor paths need a file of their own`);
			return what
				? both(`${what} 的 ${count} 个要素认不出是什么，没有用上`, `${count} features with ${what} are of an unknown kind and not used`)
				: both(`${count} 个要素没有填 ${field}，没有用上`, `${count} features have no ${field} and are not used`);
		})
	};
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
