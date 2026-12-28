// Display data: reads the input layers, maps their properties, normalises geometry,
// checks the result and returns the four FeatureCollections of data format 2.x
// (buildings, hallways, routes, different-level) with a list of issues.

import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { LayerFields, LoadedConfig } from '../config/load.ts';
import { LAYERS, LINE_LAYERS, type Bounds, type FloorEntry, type LayerName, type Scalar } from '../config/types.ts';
import { BoundsBuilder, expandBounds, insideBounds, positionsOf, type Position } from '../geo/basic.ts';
import { geometryToWgs84, type SourceCrs } from '../geo/china.ts';
import { readMapFile } from '../formats/read.ts';
import { readFailure } from '../json-file.ts';
import { evaluate, isEmpty, type EvaluationContext, type Expression } from '../mapping/expression.ts';
import { IssueList, type FeatureRef, type IssueCode, type Severity } from '../report/issues.ts';
import { both, closest } from '../text.ts';
import { createSchemaValidators } from '../validate/schemas.ts';

export const DEFAULT_BOUNDS_MARGIN_METERS = 300;
const UNSPECIFIED_FLOOR = 'unspecified';
const NEUTRAL_KEYS = ['buildingId', 'floor', 'buildingName', 'featureId', 'floorName', 'floorOrder'] as const;
export const WGS84_NAMES = new Set([
	'urn:ogc:def:crs:OGC:1.3:CRS84',
	'urn:ogc:def:crs:OGC::CRS84',
	'EPSG:4326',
	'urn:ogc:def:crs:EPSG::4326',
	'urn:ogc:def:crs:EPSG:4326'
]);

export interface LayerStats {
	files: number;
	input: number;
	output: number;
	skipped: number;
}

export interface DisplayBuildResult {
	collections: Record<LayerName, FeatureCollection>;
	issues: IssueList;
	/** The bounds the data is checked against: the config's, or the data's extent plus a margin. */
	bounds: Bounds | null;
	/** Extent of the output features. */
	dataBounds: Bounds | null;
	stats: Record<LayerName, LayerStats>;
	/** `routes:<featureId>` / `differentLevel:<featureId>` of every output line. */
	segmentIds: string[];
}

interface SourceFeature {
	file: string;
	index: number;
	feature: Feature;
	crs?: SourceCrs;
}

const GEOMETRY_TYPES: Record<LayerName, string[]> = {
	buildings: ['Polygon', 'MultiPolygon'],
	hallways: ['Polygon', 'MultiPolygon'],
	routes: ['LineString', 'MultiLineString'],
	differentLevel: ['LineString', 'MultiLineString']
};

/** Collects per-feature problems so each kind appears once per file, with its features. */
class Grouped {
	private groups = new Map<string, { code: IssueCode; severity: Severity; layer: LayerName; file?: string; features: FeatureRef[]; samples: unknown[]; params: Record<string, unknown>; autoFixed?: boolean }>();
	add(code: IssueCode, severity: Severity, layer: LayerName, file: string | undefined, ref: FeatureRef | null, sample?: unknown, params: Record<string, unknown> = {}, autoFixed?: boolean) {
		const key = `${code}|${layer}|${file ?? ''}|${JSON.stringify(params)}`;
		let group = this.groups.get(key);
		if (!group) {
			group = { code, severity, layer, file, features: [], samples: [], params, autoFixed };
			this.groups.set(key, group);
		}
		if (ref) group.features.push(ref);
		if (sample !== undefined && group.samples.length < 20 && !group.samples.some((s) => JSON.stringify(s) === JSON.stringify(sample))) {
			group.samples.push(sample);
		}
	}
	flush(issues: IssueList) {
		for (const g of this.groups.values()) {
			issues.add({
				code: g.code,
				severity: g.severity,
				layer: g.layer,
				file: g.file,
				features: g.features.length ? g.features : undefined,
				params: { ...g.params, samples: g.samples, count: g.features.length },
				autoFixed: g.autoFixed
			});
		}
	}
}

/** Field names an expression reads, to show the source values when it fails. */
function fieldsOf(expr: Expression | null | undefined, out = new Set<string>()): Set<string> {
	if (!expr) return out;
	if (expr.field) out.add(expr.field);
	for (const branch of expr.firstOf ?? []) fieldsOf(branch as Expression, out);
	return out;
}

function sourceSample(expr: Expression | null | undefined, properties: Record<string, unknown> | null): Record<string, unknown> {
	const sample: Record<string, unknown> = {};
	for (const field of fieldsOf(expr)) sample[field] = properties?.[field] ?? null;
	return sample;
}

export function matchesWhere(properties: Record<string, unknown> | null, where: Record<string, Scalar | Scalar[]> | undefined): boolean {
	if (!where) return true;
	return Object.entries(where).every(([key, wanted]) => {
		const value = properties?.[key] ?? null;
		return Array.isArray(wanted) ? wanted.includes(value as Scalar) : value === wanted;
	});
}

interface GeometryFixes {
	duplicates: number;
	closedRings: number;
	extraDimensions: number;
}

type NormalizeResult = { geometry: Geometry } | { problem: 'coordinate-invalid' | 'geometry-degenerate' };

function normalizeGeometry(geometry: Geometry, dropDuplicates: boolean, fixes: GeometryFixes): NormalizeResult {
	let invalid = false;
	const position = (p: unknown): Position => {
		if (!Array.isArray(p) || p.length < 2) {
			invalid = true;
			return [0, 0];
		}
		const [lng, lat] = p as number[];
		if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng!) > 180 || Math.abs(lat!) > 90) invalid = true;
		if (p.length > 3) {
			fixes.extraDimensions += 1;
			return p.slice(0, 3) as Position;
		}
		return [...(p as number[])];
	};
	const line = (coords: unknown, ring: boolean): Position[] | null => {
		if (!Array.isArray(coords)) {
			invalid = true;
			return null;
		}
		let out = coords.map(position);
		if (dropDuplicates) {
			const kept: Position[] = [];
			for (const p of out) {
				const last = kept.at(-1);
				if (last && last[0] === p[0] && last[1] === p[1] && last[2] === p[2]) fixes.duplicates += 1;
				else kept.push(p);
			}
			out = kept;
		}
		if (ring) {
			const first = out[0];
			const last = out.at(-1);
			if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
				out.push([...first]);
				fixes.closedRings += 1;
			}
			return out.length >= 4 ? out : null;
		}
		const distinct = new Set(out.map((p) => `${p[0]},${p[1]}`));
		return distinct.size >= 2 ? out : null;
	};
	let result: Geometry | null = null;
	switch (geometry.type) {
		case 'LineString': {
			const coords = line(geometry.coordinates, false);
			result = coords ? { type: 'LineString', coordinates: coords } : null;
			break;
		}
		case 'MultiLineString': {
			const parts = geometry.coordinates.map((c) => line(c, false));
			result = parts.every(Boolean) && parts.length ? { type: 'MultiLineString', coordinates: parts as Position[][] } : null;
			break;
		}
		case 'Polygon': {
			const rings = geometry.coordinates.map((r) => line(r, true));
			result = rings.every(Boolean) && rings.length ? { type: 'Polygon', coordinates: rings as Position[][] } : null;
			break;
		}
		case 'MultiPolygon': {
			const polygons = geometry.coordinates.map((poly) => poly.map((r) => line(r, true)));
			result =
				polygons.length && polygons.every((poly) => poly.length && poly.every(Boolean))
					? { type: 'MultiPolygon', coordinates: polygons as Position[][][] }
					: null;
			break;
		}
		default:
			return { problem: 'geometry-degenerate' };
	}
	if (invalid) return { problem: 'coordinate-invalid' };
	return result ? { geometry: result } : { problem: 'geometry-degenerate' };
}

/**
 * A layer looks like [lat, lng] when every position is valid the other way round and
 * either (with bounds from the config) only the swapped positions fit the bounds, or
 * (without) some "latitude" is beyond ±90.
 */
function looksSwapped(sources: SourceFeature[], bounds: Bounds | null): boolean {
	let any = false;
	let evidence = false;
	let allInside = true;
	for (const { feature } of sources) {
		for (const p of positionsOf(feature?.geometry as never)) {
			const [x, y] = p as [number, number];
			if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 90 || Math.abs(y) > 180) return false;
			any = true;
			if (bounds) {
				if (!insideBounds([y, x], bounds)) return false;
				if (!insideBounds(p, bounds)) allInside = false;
			} else if (Math.abs(y) > 90) {
				evidence = true;
			}
		}
	}
	return any && (bounds ? !allInside : evidence);
}

function swapAxes(geometry: Geometry): Geometry {
	const walk = (node: unknown): unknown =>
		Array.isArray(node) && typeof node[0] === 'number' ? [node[1], node[0], ...node.slice(2)] : Array.isArray(node) ? node.map(walk) : node;
	return { ...geometry, coordinates: walk((geometry as { coordinates: unknown }).coordinates) } as Geometry;
}

function floorDefaults(loaded: LoadedConfig, buildingId: string, floor: string): FloorEntry {
	const table = loaded.config.floors;
	if (!table) return {};
	const entry = table.byBuilding?.[buildingId]?.[floor] ?? table.codes?.[floor];
	if (entry) return entry;
	const template = table.default?.name;
	if (!template || floor === UNSPECIFIED_FLOOR) return {};
	const numeric = /^\d+$/.test(floor);
	if (table.default?.numericOnly && !numeric) return {};
	return { name: template.replaceAll('{code}', floor).replaceAll('{n}', numeric ? String(Number(floor)) : floor) };
}

const asText = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;

async function readLayerFiles(loaded: LoadedConfig, layer: LayerName, grouped: Grouped, stats: LayerStats): Promise<SourceFeature[]> {
	const out: SourceFeature[] = [];
	for (const input of loaded.config.inputs[layer] ?? []) {
		stats.files += 1;
		let data: unknown;
		try {
			data = await readMapFile(input.file);
		} catch (error) {
			grouped.add('input-read', 'error', layer, input.file, null, undefined, { reason: readFailure(error) });
			continue;
		}
		const fc = data as Partial<FeatureCollection> & { crs?: { properties?: { name?: string } }; convertedFrom?: string };
		if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
			grouped.add('input-read', 'error', layer, input.file, null, undefined, { reason: both('不是 GeoJSON FeatureCollection', 'not a GeoJSON FeatureCollection') });
			continue;
		}
		const crs = fc.crs?.properties?.name;
		if (crs && !WGS84_NAMES.has(crs)) {
			grouped.add('crs', 'error', layer, input.file, null, undefined, { crs });
			continue;
		}
		fc.features.forEach((feature, index) => {
			stats.input += 1;
			if (matchesWhere((feature?.properties ?? null) as Record<string, unknown> | null, input.where)) {
				out.push({ file: input.file, index, feature, crs: input.crs });
				if (fc.convertedFrom && feature?.geometry) grouped.add('crs-converted', 'info', layer, input.file, { index }, undefined, { crs: fc.convertedFrom }, true);
			} else {
				stats.input -= 1;
			}
		});
	}
	return out;
}

/**
 * Floors traced one above the other have lines of the same shape, so ids generated from the
 * geometry collide. Lines on another floor than the first get their building and floor added; the same line twice on
 * one floor stays a duplicate.
 */
function separateFloors(features: Feature[]): void {
	const firstPlace = new Map<string | number, string>();
	for (const { properties } of features) {
		const p = properties as { featureId: string | number; buildingId: string; floor: string };
		const place = `${p.buildingId}-${p.floor}`;
		const first = firstPlace.get(p.featureId);
		if (first === undefined) firstPlace.set(p.featureId, place);
		else if (first !== place) p.featureId = `${p.featureId}-${place}`;
	}
}

export async function buildDisplayData(loaded: LoadedConfig): Promise<DisplayBuildResult> {
	const issues = new IssueList();
	const grouped = new Grouped();
	const context: EvaluationContext = { lookups: loaded.lookups };
	const keepSource = loaded.config.keepSourceProperties ?? true;
	const dropDuplicates = loaded.config.normalize?.dropDuplicatePoints ?? true;
	const fixAxisOrder = loaded.config.normalize?.fixAxisOrder ?? false;
	const configBounds = typeof loaded.config.bounds === 'object' ? loaded.config.bounds : null;

	const collections = {} as Record<LayerName, FeatureCollection>;
	const stats = {} as Record<LayerName, LayerStats>;
	const origin = new WeakMap<Feature, SourceFeature>();

	for (const layer of LAYERS) {
		stats[layer] = { files: 0, input: 0, output: 0, skipped: 0 };
		collections[layer] = { type: 'FeatureCollection', features: [] };
		if (!loaded.layers.includes(layer)) continue;
		let sources = await readLayerFiles(loaded, layer, grouped, stats[layer]);
		if (looksSwapped(sources, configBounds)) {
			issues.add({ code: 'axis-order', severity: fixAxisOrder ? 'warning' : 'error', autoFixed: fixAxisOrder, layer, params: { fixed: fixAxisOrder } });
			if (!fixAxisOrder) {
				stats[layer].skipped += sources.length;
				sources = [];
			} else {
				sources = sources.map((s) => ({ ...s, feature: { ...s.feature, geometry: swapAxes(s.feature.geometry) } }));
			}
		}
		// After the axis check: a swapped position would be shifted by the wrong amount.
		sources = sources.flatMap((source) => {
			const { crs, feature, file, index } = source;
			// Geometry that is missing or of the wrong type is reported below.
			if (!crs || !feature?.geometry || !GEOMETRY_TYPES[layer].includes(feature.geometry.type)) return [source];
			const geometry = geometryToWgs84(feature.geometry, crs);
			if (geometry) {
				grouped.add('crs-converted', 'info', layer, file, { index }, undefined, { crs }, true);
				return [{ ...source, feature: { ...feature, geometry } }];
			}
			stats[layer].skipped += 1;
			grouped.add('crs-outside-area', 'error', layer, file, { index }, undefined, { crs });
			return [];
		});
		const fields: LayerFields = loaded.fields[layer];
		const isLine = LINE_LAYERS.has(layer);
		const fixes: GeometryFixes = { duplicates: 0, closedRings: 0, extraDimensions: 0 };
		const branchUse = new Map<string, { count: number; samples: unknown[] }>();
		const defaultUse = new Map<string, { count: number; value: unknown }>();
		let generatedIds = 0;
		// Tables of buildings often have rows without a place on the map; a layer of nothing else is a mistake.
		const anyPlaced = sources.some(({ feature }) => feature?.geometry);

		for (const source of sources) {
			const { feature, file, index } = source;
			const properties = (feature?.properties ?? null) as Record<string, unknown> | null;
			const ref: FeatureRef = { index };
			const skip = (code: IssueCode, sample?: unknown, params?: Record<string, unknown>) => {
				stats[layer].skipped += 1;
				grouped.add(code, 'error', layer, file, ref, sample, params);
			};
			if (!feature?.geometry) {
				stats[layer].skipped += 1;
				grouped.add('geometry-missing', anyPlaced ? 'warning' : 'error', layer, file, ref);
				continue;
			}
			if (!GEOMETRY_TYPES[layer].includes(feature.geometry.type)) {
				skip('geometry-type', undefined, { type: feature.geometry.type, expected: GEOMETRY_TYPES[layer].join(' / ') });
				continue;
			}
			const normalized = normalizeGeometry(feature.geometry, dropDuplicates, fixes);
			if ('problem' in normalized) {
				skip(normalized.problem);
				continue;
			}

			const evaluated: Record<string, unknown> = {};
			for (const target of NEUTRAL_KEYS) {
				if (target === 'featureId' && !isLine) continue;
				const expr = fields[target];
				if (!expr) continue;
				const result = evaluate(expr, { properties, geometry: feature.geometry }, context);
				evaluated[target] = result.value;
				if (result.branch[0]) {
					const key = `${target}|${result.branch[0] + 1}`;
					const use = branchUse.get(key) ?? { count: 0, samples: [] };
					use.count += 1;
					if (use.samples.length < 3 && !isEmpty(result.value) && !use.samples.includes(result.value)) use.samples.push(result.value);
					branchUse.set(key, use);
				}
				if (result.usedDefault) {
					const use = defaultUse.get(target) ?? { count: 0, value: result.value };
					use.count += 1;
					defaultUse.set(target, use);
				}
				if (expr.generate && !isEmpty(result.value)) generatedIds += 1;
			}

			const buildingId = asText(evaluated.buildingId)?.trim();
			if (!buildingId) {
				skip('missing-building-id', sourceSample(fields.buildingId, properties));
				continue;
			}
			const floor = asText(evaluated.floor)?.trim();
			if (!floor) {
				skip('missing-floor', sourceSample(fields.floor, properties));
				continue;
			}
			let featureId: string | number | undefined;
			if (isLine) {
				const raw = evaluated.featureId;
				if (typeof raw === 'number' && Number.isInteger(raw)) featureId = raw;
				else if (!isEmpty(raw)) featureId = asText(raw)?.trim() || undefined;
				if (featureId === undefined) {
					skip('missing-feature-id', sourceSample(fields.featureId, properties));
					continue;
				}
				ref.featureId = featureId;
			}
			const out: Record<string, unknown> = { buildingId, floor };
			const name = asText(evaluated.buildingName)?.trim();
			if (name) out.buildingName = name;
			if (featureId !== undefined) out.featureId = featureId;
			const defaults = floorDefaults(loaded, buildingId, floor);
			const floorName = asText(evaluated.floorName)?.trim() || defaults.name;
			if (floorName) out.floorName = floorName;
			let floorOrder: unknown = isEmpty(evaluated.floorOrder) ? defaults.order : evaluated.floorOrder;
			if (typeof floorOrder === 'string' && floorOrder.trim() !== '' && Number.isFinite(Number(floorOrder))) floorOrder = Number(floorOrder);
			if (typeof floorOrder === 'number' && Number.isFinite(floorOrder)) out.floorOrder = floorOrder;
			else if (floorOrder !== undefined) {
				grouped.add('invalid-value', 'warning', layer, file, ref, floorOrder, { field: 'floorOrder', rule: 'a number' });
			}
			if (keepSource && properties) {
				for (const [key, value] of Object.entries(properties)) if (!(key in out) && !NEUTRAL_KEYS.includes(key as never)) out[key] = value;
			}
			const result: Feature = { type: 'Feature', geometry: normalized.geometry, properties: out };
			if (feature.id !== undefined) result.id = feature.id;
			origin.set(result, source);
			collections[layer].features.push(result);
		}

		// A mapping whose source fields occur nowhere in the layer: most likely a misspelt name.
		if (sources.length) {
			const present = new Set<string>();
			for (const { feature } of sources) for (const key of Object.keys(feature?.properties ?? {})) present.add(key);
			for (const target of NEUTRAL_KEYS) {
				if (target === 'featureId' && !isLine) continue;
				const wanted = [...fieldsOf(fields[target])];
				if (!wanted.length || wanted.some((name) => present.has(name) || present.has(name.split('.')[0]!))) continue;
				issues.add({
					code: 'field-not-found',
					severity: 'warning',
					layer,
					params: { field: target, wanted, hint: closest(wanted[0]!, present), available: [...present].sort() }
				});
			}
		}

		if (fixes.duplicates) grouped.add('duplicate-points', 'info', layer, undefined, null, undefined, { count: fixes.duplicates }, true);
		if (fixes.closedRings) grouped.add('ring-closed', 'warning', layer, undefined, null, undefined, { count: fixes.closedRings }, true);
		if (fixes.extraDimensions) grouped.add('extra-dimensions', 'info', layer, undefined, null, undefined, { count: fixes.extraDimensions }, true);
		for (const [key, use] of branchUse) {
			const [field, branch] = key.split('|');
			issues.add({ code: 'fallback-rule-used', severity: 'info', layer, params: { field, branch: Number(branch), count: use.count, samples: use.samples } });
		}
		for (const [field, use] of defaultUse) {
			issues.add({ code: 'default-used', severity: 'info', layer, params: { field, count: use.count, value: use.value } });
		}
		if (generatedIds) issues.add({ code: 'generated-feature-id', severity: 'warning', layer, params: { count: generatedIds } });
		if (!collections[layer].features.length && !stats[layer].skipped) {
			issues.add({ code: 'empty-layer', severity: 'warning', layer });
		}
		stats[layer].output = collections[layer].features.length;
	}

	// Bounds (only checkable against bounds from the config).
	if (configBounds) {
		const fmt = `${configBounds.south}, ${configBounds.west} – ${configBounds.north}, ${configBounds.east}`;
		for (const layer of LAYERS) {
			const outside = collections[layer].features.filter((f) => [...positionsOf(f.geometry as never)].some((p) => !insideBounds(p, configBounds)));
			for (const f of outside) {
				const src = origin.get(f)!;
				grouped.add('out-of-bounds', 'error', layer, src.file, { index: src.index, featureId: (f.properties as { featureId?: string | number }).featureId }, undefined, { bounds: fmt });
			}
		}
	}

	for (const layer of LAYERS) if (LINE_LAYERS.has(layer) && loaded.fields[layer]?.featureId?.generate) separateFloors(collections[layer].features);

	// Duplicate line ids (compared as segment ids: 5 and "5" collide).
	const segmentIds: string[] = [];
	for (const layer of LAYERS) {
		if (!LINE_LAYERS.has(layer)) continue;
		const byId = new Map<string, Feature[]>();
		for (const f of collections[layer].features) {
			const id = `${layer}:${(f.properties as { featureId: string | number }).featureId}`;
			byId.set(id, [...(byId.get(id) ?? []), f]);
		}
		for (const [id, list] of byId) {
			segmentIds.push(id);
			if (list.length < 2) continue;
			const files = new Set(list.map((f) => origin.get(f)!.file));
			issues.add({
				code: 'duplicate-feature-id',
				severity: 'error',
				layer,
				file: [...files].join(', '),
				features: list.map((f) => ({ index: origin.get(f)!.index, featureId: (f.properties as { featureId: string | number }).featureId })),
				params: { featureId: (list[0]!.properties as { featureId: unknown }).featureId, segmentId: id }
			});
		}
	}

	// Names and floor metadata across all layers.
	const names = new Map<string, Map<string, number>>();
	const floorMeta = new Map<string, { floorName: Set<string>; floorOrder: Set<number> }>();
	const areaFloors = new Set<string>();
	const lineFloors = new Set<string>();
	const box = new BoundsBuilder();
	for (const layer of LAYERS) {
		for (const f of collections[layer].features) {
			const p = f.properties as Record<string, unknown>;
			const id = p.buildingId as string;
			if (typeof p.buildingName === 'string') {
				const counts = names.get(id) ?? new Map<string, number>();
				counts.set(p.buildingName, (counts.get(p.buildingName) ?? 0) + 1);
				names.set(id, counts);
			}
			const floorKey = `${id}\u0000${p.floor}`;
			const meta = floorMeta.get(floorKey) ?? { floorName: new Set(), floorOrder: new Set() };
			if (typeof p.floorName === 'string') meta.floorName.add(p.floorName);
			if (typeof p.floorOrder === 'number') meta.floorOrder.add(p.floorOrder);
			floorMeta.set(floorKey, meta);
			(LINE_LAYERS.has(layer) ? lineFloors : areaFloors).add(floorKey);
			for (const position of positionsOf(f.geometry as never)) box.add(position);
		}
	}
	for (const [buildingId, counts] of names) {
		if (counts.size < 2) continue;
		const list = [...counts].map(([name, count]) => `${JSON.stringify(name)} ×${count}`).join(', ');
		issues.add({ code: 'building-name-conflict', severity: 'warning', params: { buildingId, names: list } });
	}
	for (const [key, meta] of floorMeta) {
		const [buildingId, floor] = key.split('\u0000');
		for (const field of ['floorName', 'floorOrder'] as const) {
			if (meta[field].size > 1) {
				issues.add({ code: 'floor-meta-conflict', severity: 'warning', params: { buildingId, floor, field, values: [...meta[field]].map((v) => JSON.stringify(v)).join(', ') } });
			}
		}
	}
	const onlyLines = [...lineFloors].filter((key) => !areaFloors.has(key)).sort();
	if (onlyLines.length && (loaded.layers.includes('buildings') || loaded.layers.includes('hallways'))) {
		issues.add({ code: 'floor-only-lines', severity: 'info', params: { count: onlyLines.length, samples: onlyLines.map((k) => k.replace('\u0000', ' / ')) } });
	}

	grouped.flush(issues);

	// Structure: the library's JSON Schemas.
	const { validator } = await createSchemaValidators();
	for (const layer of LAYERS) {
		const schema = LINE_LAYERS.has(layer) ? 'display-lines' : 'display-areas';
		const validate = validator(schema);
		if (!validate(collections[layer])) {
			const errors = (validate.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
			issues.add({ code: 'schema', severity: 'error', layer, params: { schema: `${schema}.schema.json`, errors } });
		}
	}

	const dataBounds = box.toBounds();
	const bounds = configBounds ?? (dataBounds ? expandBounds(dataBounds, loaded.config.boundsMarginMeters ?? DEFAULT_BOUNDS_MARGIN_METERS) : null);
	return { collections, issues, bounds, dataBounds, stats, segmentIds: segmentIds.sort() };
}
