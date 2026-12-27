// Compares the names on the map with lists of buildings, for example the school's own.
// It finds buildings the map does not have, and existing names nobody else gives.

import { isDay, nameKey, siteOf } from './sources.ts';

export interface NameList {
	url: string;
	date: string;
	publisher?: string;
	names: string[];
}

export interface MapName {
	osmId: string;
	name: string;
	/** Every current name in the data, the main one included. */
	names: string[];
	m2: number;
}

export interface ListComparison {
	/** Names of the lists found on the map, and all of them. */
	found: number;
	listed: number;
	/** On a list, but no building or place on the map has the name. */
	missing: { name: string; url: string }[];
	/** Named buildings that no list has, or whose name several buildings share. */
	unlisted: { osmId: string; name: string; m2: number; shared?: number }[];
	/** Named buildings that a list has too. */
	agreed: number;
}

export function readNameLists(data: unknown): NameList[] {
	if (!Array.isArray(data)) throw new Error('expected a list of { url, date, names }');
	data.forEach((list, i) => {
		const site = siteOf(String(list?.url ?? ''));
		if (!site || !isDay(list?.date) || !Array.isArray(list?.names) || list.names.some((n: unknown) => typeof n !== 'string')) {
			throw new Error(`entry ${i + 1}: expected { "url": "https://…", "date": "YYYY-MM-DD", "names": ["…"] }`);
		}
		if (site === 'openstreetmap.org') throw new Error(`entry ${i + 1}: the map comes from OpenStreetMap; use another source`);
	});
	return data as NameList[];
}

export function compareLists(lists: NameList[], buildings: MapName[], places: string[]): ListComparison {
	const byKey = new Map<string, Set<string>>();
	for (const b of buildings) for (const name of b.names) byKey.set(nameKey(name), (byKey.get(nameKey(name)) ?? new Set()).add(b.osmId));
	const onMap = new Set([...byKey.keys(), ...places.map(nameKey)]);
	const listed = new Map<string, { name: string; url: string }>();
	for (const list of lists) for (const name of list.names) if (nameKey(name) && !listed.has(nameKey(name))) listed.set(nameKey(name), { name, url: list.url });
	const missing = [...listed].filter(([key]) => !onMap.has(key)).map(([, entry]) => entry);
	const unlisted: ListComparison['unlisted'] = [];
	let agreed = 0;
	for (const b of buildings) {
		const keys = b.names.map(nameKey).filter((key) => listed.has(key));
		if (keys.some((key) => byKey.get(key)!.size === 1)) agreed += 1;
		else unlisted.push({ osmId: b.osmId, name: b.name, m2: b.m2, ...(keys.length ? { shared: byKey.get(keys[0]!)!.size } : {}) });
	}
	unlisted.sort((a, b) => b.m2 - a.m2);
	return { found: listed.size - missing.length, listed: listed.size, missing, unlisted, agreed };
}
