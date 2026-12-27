// Checks a finished data set: every file against the library's JSON Schemas, then the
// routing data (when there is a manifest) with parseRouteData + validateRouteData.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FeatureCollection } from 'geojson';
import { buildRouteGraph, parseRouteData, validateRouteData, type RawRouteData, type RouteData } from 'umn-campus-map/routing/core';
import { LAYERS, LAYER_FILES, LINE_LAYERS, type Bounds, type LayerName } from '../config/types.ts';
import { BoundsBuilder, expandBounds, insideBounds, positionsOf, type Position } from '../geo/basic.ts';
import { IssueList } from '../report/issues.ts';
import { checkNavigability, navigabilityIssues, type Navigability } from './navigability.ts';
import { createSchemaValidators, type FileSchemaName } from './schemas.ts';
import { DEFAULT_BOUNDS_MARGIN_METERS } from '../display/build.ts';

/** `manifest.files` key -> schema name. */
const ROUTING_SCHEMAS: Record<string, FileSchemaName> = {
	nodes: 'nodes',
	edges: 'edges',
	accessPoints: 'access-points',
	verticalConnectors: 'vertical-connectors',
	segmentAttributes: 'segment-attributes',
	routeStatus: 'route-status',
	outdoorNetwork: 'outdoor-network',
	buildings: 'buildings'
};

export interface DatasetLocation {
	/** Folder with the four display files. */
	displayDir: string;
	/** Folder with manifest.json, if there is routing data. */
	routingDir: string | null;
}

export function locateDataset(dir: string): DatasetLocation {
	// build output (data/display, data/routing), umn-campus-map's package layout
	// (gopher-way/, routing/ — e.g. node_modules/umn-campus-map/dist/data), or one folder.
	const displayDir = [join(dir, 'data', 'display'), join(dir, 'gopher-way')].find((d) => existsSync(d)) ?? dir;
	const routingCandidates = [join(dir, 'data', 'routing'), join(dir, 'routing'), dir];
	const routingDir = routingCandidates.find((d) => existsSync(join(d, 'manifest.json'))) ?? null;
	return { displayDir, routingDir };
}

export interface DatasetValidation {
	issues: IssueList;
	bounds: Bounds | null;
	segmentIds: string[];
	routing: { checked: boolean; networkName?: string; counts?: Record<string, number>; navigability?: Navigability };
}

export interface ValidateDatasetOptions {
	/** Also plan routes between buildings. Skipped when the routing data has errors. */
	navigability?: boolean;
	/** Coordinates must fall in this box. Default: see `automaticBounds`. */
	bounds?: Bounds | null;
}

/** Paths around a campus reach past its buildings, but not this far: anything beyond is taken for a mistake. */
const FARTHEST_ROUTING_METERS = 10_000;

/**
 * The box of a data set that comes without one: the display data, and the routing data near it,
 * plus 300 m. Routing data farther away stays outside, so that wrong coordinates are still found.
 */
function automaticBounds(display: Bounds, data: RouteData | null): Bounds {
	const near = expandBounds(display, FARTHEST_ROUTING_METERS);
	const box = new BoundsBuilder();
	box.add([display.west, display.south]);
	box.add([display.east, display.north]);
	const add = (p: Position) => {
		if (insideBounds(p, near)) box.add(p);
	};
	if (data) {
		for (const { lng, lat } of [...data.nodes, ...data.accessPoints, ...data.verticalConnectors]) add([lng, lat]);
		for (const edge of data.edges) for (const p of positionsOf(edge.geometry)) add(p);
	}
	return expandBounds(box.toBounds()!, DEFAULT_BOUNDS_MARGIN_METERS);
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));

export async function validateDataset(location: DatasetLocation, options: ValidateDatasetOptions = {}): Promise<DatasetValidation> {
	const issues = new IssueList();
	const { validator } = await createSchemaValidators();
	const box = new BoundsBuilder();
	const segmentIds: string[] = [];

	for (const layer of LAYERS) {
		const name = LAYER_FILES[layer];
		const path = join(location.displayDir, name);
		if (!existsSync(path)) {
			issues.add({ code: 'missing-file', severity: 'error', layer, params: { name } });
			continue;
		}
		let data: FeatureCollection;
		try {
			data = (await readJson(path)) as FeatureCollection;
		} catch (error) {
			issues.add({ code: 'input-read', severity: 'error', layer, file: path, params: { reason: (error as Error).message } });
			continue;
		}
		const schema: FileSchemaName = LINE_LAYERS.has(layer) ? 'display-lines' : 'display-areas';
		const validate = validator(schema);
		if (!validate(data)) {
			const errors = (validate.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
			issues.add({ code: 'schema', severity: 'error', layer, file: path, params: { schema: `${schema}.schema.json`, errors } });
		}
		for (const feature of data.features ?? []) {
			for (const p of positionsOf(feature?.geometry as never)) box.add(p);
			const id = feature?.properties?.featureId;
			if (LINE_LAYERS.has(layer) && id !== undefined && id !== null) segmentIds.push(`${layer as LayerName}:${id}`);
		}
	}

	const dataBounds = box.toBounds();
	let bounds = options.bounds ?? (dataBounds && automaticBounds(dataBounds, null));
	const routing: DatasetValidation['routing'] = { checked: false };

	if (location.routingDir) {
		const manifestPath = join(location.routingDir, 'manifest.json');
		const raw: Record<string, unknown> = {};
		let readable = true;
		try {
			raw.manifest = await readJson(manifestPath);
		} catch (error) {
			issues.add({ code: 'input-read', severity: 'error', file: manifestPath, params: { reason: (error as Error).message } });
			readable = false;
		}
		if (readable) {
			const manifestValid = validator('manifest');
			if (!manifestValid(raw.manifest)) {
				const errors = (manifestValid.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
				issues.add({ code: 'schema', severity: 'error', file: manifestPath, params: { schema: 'manifest.schema.json', errors } });
			}
			const files = ((raw.manifest as { files?: Record<string, string> }).files ?? {}) as Record<string, string>;
			for (const [key, name] of Object.entries(files)) {
				const path = join(location.routingDir, name);
				const schema = ROUTING_SCHEMAS[key];
				if (!existsSync(path)) {
					issues.add({ code: 'missing-file', severity: 'error', params: { name } });
					readable = false;
					continue;
				}
				try {
					raw[key] = await readJson(path);
				} catch (error) {
					issues.add({ code: 'input-read', severity: 'error', file: path, params: { reason: (error as Error).message } });
					readable = false;
					continue;
				}
				if (!schema) continue;
				const validate = validator(schema);
				if (!validate(raw[key])) {
					const errors = (validate.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
					issues.add({ code: 'schema', severity: 'error', file: path, params: { schema: `${schema}.schema.json`, errors } });
				}
			}
		}
		if (readable) {
			const manifest = raw.manifest as { thresholdsMeters?: Record<string, number>; network?: { name?: string }; counts?: Record<string, number> };
			const thresholds = manifest.thresholdsMeters ?? {};
			const data = parseRouteData(raw as unknown as RawRouteData);
			if (!options.bounds && dataBounds) bounds = automaticBounds(dataBounds, data);
			const report = validateRouteData(data, {
				bounds: bounds ?? undefined,
				knownSegmentIds: segmentIds,
				maxSchematicLinkMeters: thresholds.entranceOutdoorMeters,
				maxSyntheticLinkMeters: thresholds.syntheticEntranceOutdoorMeters
			});
			for (const [severity, list] of [
				['error', report.errors],
				['warning', report.warnings]
			] as const) {
				const byCheck = new Map<string, typeof list>();
				for (const item of list) byCheck.set(item.check, [...(byCheck.get(item.check) ?? []), item]);
				for (const [check, items] of byCheck) {
					issues.add({
						code: 'route-validation',
						severity,
						params: {
							check,
							count: items.length,
							message: items[0]!.message,
							ids: items.map((i) => i.id).filter(Boolean).slice(0, 20)
						}
					});
				}
			}
			routing.checked = true;
			routing.networkName = manifest.network?.name;
			routing.counts = report.checked;
			if (options.navigability && !issues.hasErrors) {
				routing.navigability = await checkNavigability(buildRouteGraph(data));
				navigabilityIssues(routing.navigability, issues);
			}
		}
	}
	return { issues, bounds, segmentIds: segmentIds.sort(), routing };
}
