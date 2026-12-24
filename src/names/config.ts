// Puts the name table into the config: extra names go before the names of the data, and
// parts of a building take the id of the building they belong to.

import { both, type Bilingual } from '../text.ts';

const usesLookup = (expr: unknown, name: string): boolean =>
	typeof expr === 'object' && expr !== null && (Array.isArray(expr) ? expr.some((e) => usesLookup(e, name)) : (expr as { lookup?: unknown }).lookup === name || Object.values(expr).some((e) => usesLookup(e, name)));

/** `raw` is the config as written, `merged` the same with its preset underneath. */
export function connectNames(raw: Record<string, any>, merged: Record<string, any>, file: string): { config: Record<string, any>; changed: string[]; notes: Bilingual[] } {
	const config = structuredClone(raw);
	const changed: string[] = [];
	const notes: Bilingual[] = [];
	for (const value of ['name', 'partOf'] as const) {
		const table = value === 'name' ? 'names' : 'partOf';
		const spec = { file, key: 'osmId', value };
		const own = merged.lookups?.[table];
		if (own && JSON.stringify(own) !== JSON.stringify(spec)) {
			notes.push(both(`lookups.${table} 已用于别的对照表，未改动`, `lookups.${table} is already another table; left as it is`));
			continue;
		}
		const target = value === 'name' ? 'buildingName' : 'buildingId';
		const current = merged.layers?.buildings?.fields?.[target] ?? merged.fields?.[target];
		if (value === 'partOf' && current !== undefined && !usesLookup(current, table) && current !== 'osmId' && JSON.stringify(current) !== '{"field":"osmId"}') {
			notes.push(both('buildingId 不是 osmId，没有加入归并', 'buildingId is not osmId; parts are not merged'));
			continue;
		}
		if (!own) {
			(config.lookups ??= {})[table] = spec;
			changed.push(`lookups.${table}`);
		}
		if (usesLookup(current, table)) continue;
		const rest = current ?? (value === 'name' ? 'name' : 'osmId');
		config.layers ??= {};
		config.layers.buildings ??= {};
		(config.layers.buildings.fields ??= {})[target] = { firstOf: [{ field: 'osmId', lookup: table }, typeof rest === 'string' ? { field: rest } : rest] };
		changed.push(`layers.buildings.fields.${target}`);
	}
	return { config, changed, notes };
}
