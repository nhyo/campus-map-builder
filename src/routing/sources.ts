// Reads the routing source layers: GeoJSON files with their where filters, mapped fields
// and provenance (layer, source name, id, dates).

import { basename, extname } from 'node:path';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { LoadedConfig, LoadedSource } from '../config/load.ts';
import { WGS84_NAMES, matchesWhere } from '../display/build.ts';
import { geometryToWgs84 } from '../geo/china.ts';
import { readMapFile } from '../formats/read.ts';
import { readFailure } from '../json-file.ts';
import { both } from '../text.ts';
import { evaluate, isEmpty, type EvaluationContext } from '../mapping/expression.ts';
import type { IssueList } from '../report/issues.ts';
import { SOURCE_FIELDS, SOURCE_KINDS, type RoutingInputSpec, type SourceKind } from './settings.ts';
import { indexEntry } from '../fetch/source-index.ts';

export interface Provenance {
	source: string;
	sourceLayer: string;
	sourceObjectId: string | number;
	sourceUrl?: string;
	sourceUpdatedAt?: string;
	convertedAt: string;
}

export interface SourceRecord {
	kind: SourceKind;
	/** Id within its layer (OBJECTID by default). */
	objectId: string | number;
	layer: string;
	geometry: Geometry;
	/** Mapped fields (only those with a value). */
	fields: Record<string, unknown>;
	provenance: Provenance;
}

export interface SourceLayerInfo {
	kind: SourceKind;
	layer: string;
	title?: string;
	url?: string;
	where?: string;
	/** Snapshot file, for reading its index.json. */
	file: string;
	featureCount?: number;
	/** Latest edit date: from the input, else the newest `updatedAt` of its features. */
	dataLastEditDate?: string;
}

export type Sources = Record<SourceKind, SourceRecord[]>;

/** Milliseconds or a date string → ISO date, or undefined. */
export function isoDate(value: unknown): string | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
	if (typeof value === 'string' && value.trim()) {
		const time = Date.parse(value);
		if (!Number.isNaN(time)) return new Date(time).toISOString();
	}
	return undefined;
}

export const layerNameOf = (input: RoutingInputSpec): string => input.layer ?? basename(input.file, extname(input.file));

/**
 * `source`, `sourceLayer`, … for a feature of a layer. URL and edit date come from the
 * config, else from the index.json next to the snapshot; a feature's own edit date wins.
 */
export function provenanceOf(input: RoutingInputSpec, objectId: string | number, convertedAt: string, updatedAt?: unknown): Provenance {
	const layer = layerNameOf(input);
	const entry = indexEntry(input.file, layer);
	return {
		source: input.sourceName ?? layer,
		sourceLayer: layer,
		sourceObjectId: objectId,
		sourceUrl: input.url ?? entry?.url,
		sourceUpdatedAt: isoDate(updatedAt) ?? isoDate(input.updatedAt) ?? entry?.updatedAt,
		convertedAt
	};
}

async function readSource(
	kind: SourceKind,
	source: LoadedSource,
	context: EvaluationContext,
	convertedAt: string,
	issues: IssueList,
	layers: SourceLayerInfo[]
): Promise<SourceRecord[]> {
	const out: SourceRecord[] = [];
	const required = SOURCE_FIELDS[kind].required as readonly string[];
	for (const input of source.inputs) {
		const layer = layerNameOf(input);
		let data: Partial<FeatureCollection> & { crs?: { properties?: { name?: string } } };
		try {
			data = (await readMapFile(input.file)) as typeof data;
		} catch (error) {
			issues.add({ code: 'input-read', severity: 'error', layer: `routing.${kind}`, file: input.file, params: { reason: readFailure(error) } });
			continue;
		}
		if (!data || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
			issues.add({ code: 'input-read', severity: 'error', layer: `routing.${kind}`, file: input.file, params: { reason: both('不是 GeoJSON FeatureCollection', 'not a GeoJSON FeatureCollection') } });
			continue;
		}
		const crs = data.crs?.properties?.name;
		if (crs && !WGS84_NAMES.has(crs)) {
			issues.add({ code: 'crs', severity: 'error', layer: `routing.${kind}`, file: input.file, params: { crs } });
			continue;
		}
		const skipped = new Map<string, number[]>();
		const skip = (reason: string, index: number) => skipped.set(reason, [...(skipped.get(reason) ?? []), index]);
		const outside: { index: number }[] = [];
		let count = 0;
		let newest: string | undefined;
		data.features.forEach((feature: Feature, index) => {
			const properties = (feature?.properties ?? {}) as Record<string, unknown>;
			if (!matchesWhere(properties, input.where)) return;
			if (!feature?.geometry) return skip('no geometry', index);
			const geometry = input.crs ? geometryToWgs84(feature.geometry, input.crs) : feature.geometry;
			if (!geometry) return void outside.push({ index });
			const evalInput = { properties, geometry };
			const fields: Record<string, unknown> = {};
			for (const [name, expr] of Object.entries(source.fields)) {
				const { value } = evaluate(expr, evalInput, context);
				if (!isEmpty(value)) fields[name] = typeof value === 'string' ? value.trim() : value;
			}
			const missing = required.find((name) => isEmpty(fields[name]));
			if (missing) return skip(`no ${missing}`, index);
			const rawId = evaluate(source.objectId, evalInput, context).value;
			const objectId = isEmpty(rawId) ? index + 1 : (rawId as string | number);
			count += 1;
			const updated = isoDate(fields.updatedAt);
			if (updated && (!newest || updated > newest)) newest = updated;
			out.push({
				kind,
				objectId,
				layer,
				geometry,
				fields,
				provenance: provenanceOf(input, objectId, convertedAt, fields.updatedAt)
			});
		});
		const at = { layer: `routing.${kind}`, file: input.file };
		if (input.crs && count) issues.add({ code: 'crs-converted', severity: 'info', autoFixed: true, ...at, params: { crs: input.crs, count } });
		if (outside.length) issues.add({ code: 'crs-outside-area', severity: 'error', ...at, features: outside, params: { crs: input.crs } });
		for (const [reason, indexes] of skipped) {
			issues.add({
				code: 'routing-source-skipped',
				severity: 'warning',
				layer: `routing.${kind}`,
				file: input.file,
				features: indexes.map((index) => ({ index })),
				params: { kind, reason, count: indexes.length }
			});
		}
		const entry = indexEntry(input.file, layer);
		layers.push({
			kind,
			layer,
			file: input.file,
			title: input.title ?? entry?.title,
			url: input.url ?? entry?.url,
			where: entry?.where,
			featureCount: entry?.featureCount ?? count,
			dataLastEditDate: isoDate(input.updatedAt) ?? entry?.updatedAt ?? newest
		});
	}
	return out;
}

/**
 * Outlines for the routing build from the finished `buildings` layer, for a config without
 * `routing.sources.footprints`: coordinates, ids and names are the ones on the map.
 */
export function footprintsFromDisplay(loaded: LoadedConfig, features: Feature[], convertedAt: string): { records: SourceRecord[]; layers: SourceLayerInfo[] } {
	const inputs = loaded.config.inputs.buildings ?? [];
	const first = inputs[0];
	if (!first || !features.length) return { records: [], layers: [] };
	// Features of several files are not told apart here: no single file is named as their source.
	const input = inputs.length === 1 ? first : { file: first.file, layer: 'buildings' };
	const records = features.map((feature, index): SourceRecord => {
		const { buildingId, buildingName } = feature.properties as { buildingId: string; buildingName?: string };
		return {
			kind: 'footprints',
			objectId: index + 1,
			layer: layerNameOf(input),
			geometry: feature.geometry,
			fields: { buildingId, ...(isEmpty(buildingName) ? {} : { buildingName }) },
			provenance: provenanceOf(input, index + 1, convertedAt)
		};
	});
	const layers = inputs.map((each): SourceLayerInfo => {
		const layer = layerNameOf(each);
		const entry = indexEntry(each.file, layer);
		return {
			kind: 'footprints',
			layer,
			file: each.file,
			title: each.title ?? entry?.title,
			url: each.url ?? entry?.url,
			where: entry?.where,
			featureCount: entry?.featureCount ?? (inputs.length === 1 ? features.length : undefined),
			dataLastEditDate: entry?.updatedAt
		};
	});
	return { records, layers };
}

export async function readSources(
	loaded: LoadedConfig,
	convertedAt: string,
	issues: IssueList
): Promise<{ sources: Sources; layers: SourceLayerInfo[] }> {
	const sources = Object.fromEntries(SOURCE_KINDS.map((kind) => [kind, []])) as unknown as Sources;
	const layers: SourceLayerInfo[] = [];
	const context: EvaluationContext = { lookups: loaded.lookups };
	for (const kind of SOURCE_KINDS) {
		const source = loaded.routing?.sources[kind];
		if (source) sources[kind] = await readSource(kind, source, context, convertedAt, issues, layers);
	}
	return { sources, layers };
}
