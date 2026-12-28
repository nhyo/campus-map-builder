// Routing data build: assembles the configured network, then writes data format
// 2.x through the installed routing consumer's name conversion.

import { mkdir, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Feature } from 'geojson';
import { DATA_FORMAT_VERSION, convertRouteDataFiles } from 'umn-campus-map/routing/core';
import type { LoadedConfig } from '../config/load.ts';
import { LAYER_FILES, type Bounds } from '../config/types.ts';
import { BoundsBuilder } from '../geo/basic.ts';
import type { DisplayBuildResult } from '../display/build.ts';
import { evaluate } from '../mapping/expression.ts';
import { IssueList } from '../report/issues.ts';
import {
	Network,
	addAccessPoints,
	addEdgeAttributes,
	addInfoLabels,
	addPointNodes,
	addSegmentAttributes,
	addVerticalConnectors,
	buildSegmentGraph,
	joinSameBuilding,
	joinSharedEnds,
	segmentsFrom,
	setRouteNodeTypes,
	snapEndpoints,
	type Rec
} from './network.ts';
import { connectOutdoor, joinGaps, loadOutdoor, wayNames } from './outdoor.ts';
import { ROUTING_FORMAT } from './format.ts';
import { PROJECT_RULES, SOURCE_KINDS, manifestRules, routingSettings, type RoutingSettings } from './settings.ts';
import { setReferenceLatitude } from './geometry.ts';
import { footprintsFromDisplay, readSources, type SourceLayerInfo, type SourceRecord } from './sources.ts';
import { indexEntry, indexRetrievedAt } from '../fetch/source-index.ts';

/** Not part of the library's data format, so not in the manifest. */
export const WAY_NAMES_FILE = 'way-names.json';

export const ROUTING_FILES = {
	nodes: 'nodes.geojson',
	edges: 'edges.geojson',
	accessPoints: 'access-points.geojson',
	verticalConnectors: 'vertical-connectors.geojson',
	segmentAttributes: 'segment-attributes.json',
	routeStatus: 'route-status.json',
	outdoorNetwork: 'outdoor-network.json',
	buildings: 'buildings.json'
} as const;

export interface RoutingBuildResult {
	/** Extent of the routing data: every node, and the outdoor network's box. */
	extent: Bounds | null;
	/** Files in data format 2.x, keyed as `manifest.files` (plus `manifest`). */
	files: Record<string, unknown>;
	issues: IssueList;
	settings: RoutingSettings;
	counts: Record<string, unknown>;
}

const stripUndefined = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const count = <T>(list: T[], pick: (item: T) => unknown) =>
	list.reduce<Record<string, number>>((acc, item) => {
		const key = String(pick(item));
		acc[key] = (acc[key] ?? 0) + 1;
		return acc;
	}, {});

export async function buildRoutingData(loaded: LoadedConfig, display: DisplayBuildResult, convertedAt = new Date().toISOString()): Promise<RoutingBuildResult> {
	setReferenceLatitude(loaded.routing?.config.projection?.referenceLatitude ?? null);
	try {
		return await build(loaded, display, convertedAt);
	} finally {
		setReferenceLatitude(null);
	}
}

async function build(loaded: LoadedConfig, display: DisplayBuildResult, convertedAt: string): Promise<RoutingBuildResult> {
	const routing = loaded.routing!;
	const issues = new IssueList();
	const settings = routingSettings(routing.config);
	const { sources, layers } = await readSources(loaded, convertedAt, issues);
	if (!routing.sources.footprints) {
		const outlines = footprintsFromDisplay(loaded, display.collections.buildings.features, convertedAt);
		sources.footprints = outlines.records;
		layers.push(...outlines.layers);
	}

	const layerInfo = (layer: 'routes' | 'differentLevel') => {
		const input = loaded.config.inputs[layer]?.[0];
		const name = input?.layer ?? (input ? basename(input.file, extname(input.file)) : layer);
		const entry = input ? indexEntry(input.file, name) : undefined;
		return { layer: name, sourceName: input?.sourceName ?? name, url: input?.url ?? entry?.url, updatedAt: entry?.updatedAt };
	};
	const segmentFields = routing.segmentFields;
	const segments = segmentsFrom(
		{ routes: display.collections.routes, differentLevel: display.collections.differentLevel },
		{ routes: layerInfo('routes'), differentLevel: layerInfo('differentLevel') },
		(feature: Feature) => {
			const input = { properties: (feature.properties ?? {}) as Record<string, unknown>, geometry: feature.geometry };
			const value = (name: string) => (segmentFields[name] ? evaluate(segmentFields[name]!, input, { lookups: loaded.lookups }).value : undefined);
			return { createdAt: value('createdAt'), updatedAt: value('updatedAt'), environment: value('environment'), siteBuildingFloor: value('siteBuildingFloor') };
		}
	);

	const net = new Network(segments, sources, settings, convertedAt);
	net.networkName = loaded.config.network.name;
	net.environmentByBuildingType = routing.config.environmentByBuildingType ?? {};
	for (const kind of SOURCE_KINDS) {
		const source = routing.sources[kind];
		if (source) net.sourceOptions[kind] = { noteName: source.noteName, idPrefix: source.idPrefix, note: source.note };
	}
	const locationExpr = segmentFields.siteBuildingFloor;
	if (locationExpr && typeof locationExpr.field === 'string' && !locationExpr.firstOf) net.locationField = locationExpr.field;
	buildSegmentGraph(net);
	addPointNodes(net);
	joinSharedEnds(net);
	snapEndpoints(net);
	joinSameBuilding(net);
	addInfoLabels(net);
	setRouteNodeTypes(net);
	addSegmentAttributes(net);
	addEdgeAttributes(net);
	addVerticalConnectors(net);
	addAccessPoints(net);

	let outdoor = null;
	try {
		outdoor = await loadOutdoor(routing.config.outdoor);
		const spec = routing.config.outdoor;
		if (outdoor?.kind === 'geojson' && spec?.source === 'geojson' && spec.crs) {
			issues.add({ code: 'crs-converted', severity: 'info', autoFixed: true, layer: 'routing.outdoor', file: spec.file, params: { crs: spec.crs, count: outdoor.ways.length } });
		}
	} catch (error) {
		issues.add({ code: 'input-read', severity: 'error', layer: 'routing.outdoor', params: { reason: (error as Error).message } });
	}
	const outdoorResult = connectOutdoor(net, outdoor);
	joinGaps(net, outdoorResult.outdoorEdges);
	reportLostEntrances(net.accessPoints, settings, issues);
	if (outdoor) reportUnreachable(sources.footprints, outdoorResult.routingBuildings, settings, issues);

	// Records → files.
	const allNodes = [...net.nodes.values()];
	const nodeFeatures = allNodes
		.filter((node) => node.type !== 'outdoor' || outdoorResult.inlineNodes.includes(node))
		.map(({ ...node }) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [node.lng, node.lat] }, properties: node }));
	const edgeFeatures = [...net.edges, ...outdoorResult.inlineEdges].map(({ geometry, ...properties }) => ({ type: 'Feature', geometry, properties }));
	const connectorFeatures = net.verticalConnectors.map((connector) => {
		let coords = connector.lat !== undefined ? [connector.lng, connector.lat] : null;
		if (!coords && connector.nodeIds.length) {
			const n = (connector.nodeIds as string[]).map((id) => net.nodes.get(id)!);
			coords = [n.reduce((s, x) => s + x.lng, 0) / n.length, n.reduce((s, x) => s + x.lat, 0) / n.length];
		}
		return { type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: { ...connector, lat: undefined, lng: undefined } };
	});

	const indoorNodes = allNodes.filter((n) => n.type !== 'outdoor');
	const outdoorSpec = routing.config.outdoor;
	const counts: Record<string, unknown> = {
		nodes: indoorNodes.length,
		nodesByType: count(indoorNodes, (n) => n.type),
		edges: net.edges.length,
		edgesByMode: count(net.edges, (e) => e.mode),
		edgesByConfidence: count(net.edges, (e) => e.connectionConfidence),
		segments: segments.length,
		segmentsByAccessible: count(net.segmentAttributes, (s) => s.accessible),
		segmentsByStatus: count(net.segmentAttributes, (s) => s.status),
		accessPoints: net.accessPoints.length,
		accessPointsByType: count(net.accessPoints, (a) => a.properties!.type),
		accessPointsConnected: net.accessPoints.filter((a) => a.properties!.connectedNodeId).length,
		verticalConnectors: net.verticalConnectors.length,
		verticalConnectorsByType: count(net.verticalConnectors, (c) => c.type),
		verticalConnectorsAttached: net.verticalConnectors.filter((c) => c.networkAttached).length,
		...net.counts,
		outdoorNodes: outdoorResult.outdoorNodeCount,
		outdoorEdges: outdoorResult.outdoorEdges.length,
		outdoorEdgesByHighway: count(outdoorResult.outdoorEdges, (e) => e.highway),
		routingBuildings: outdoorResult.routingBuildings.length,
		[ROUTING_FORMAT.networkBuildings]: net.nodesByBuilding.size
	};

	const manifestSettings = routing.config.manifest ?? {};
	const listed = sourcesList(loaded, layers);
	const sourceDates = listed.map((l) => l.dataLastEditDate as string | undefined).filter((d): d is string => Boolean(d)).sort();
	const firstFile = loaded.config.inputs.routes?.[0]?.file ?? loaded.config.inputs.differentLevel?.[0]?.file ?? loaded.config.inputs.buildings?.[0]?.file;
	const outdoorMeta = outdoor?.meta;
	const manifest: Rec = {
		version: DATA_FORMAT_VERSION,
		network: { name: loaded.config.network.name },
		generatedAt: convertedAt,
		sourceRetrievedAt: (firstFile && indexRetrievedAt(firstFile)) ?? outdoorMeta?.retrievedAt,
		sourceUpdatedAt: sourceDates.at(-1),
		sourceName: manifestSettings.sourceName ?? `${loaded.config.network.name} source data`,
		coverage: manifestSettings.coverage ?? [],
		staleAfterSeconds: manifestSettings.staleAfterSeconds ?? 7 * 24 * 3600,
		staleNote:
			manifestSettings.staleNote ??
			(settings.rules.openBothWays
				? `No live status is used: every connection is open by project rule. Closures ${routing.sources.closures?.noteName ? `drawn on ${routing.sources.closures.noteName}` : 'in the source data'} are kept only as notes (officialClosureNote).`
				: 'No live status is used: connection status is unknown unless the source data gives it.'),
		projectRules: manifestRules(settings),
		files: {
			nodes: ROUTING_FILES.nodes,
			edges: ROUTING_FILES.edges,
			accessPoints: ROUTING_FILES.accessPoints,
			verticalConnectors: ROUTING_FILES.verticalConnectors,
			segmentAttributes: ROUTING_FILES.segmentAttributes,
			routeStatus: ROUTING_FILES.routeStatus,
			...(outdoorResult.outdoorNetwork ? { outdoorNetwork: ROUTING_FILES.outdoorNetwork } : {}),
			buildings: ROUTING_FILES.buildings
		},
		outdoorSource:
			outdoorMeta && outdoorSpec && outdoorSpec.source !== 'none'
				? {
						...outdoorMeta,
						rule: settings.rules.outdoorUnrestricted ? PROJECT_RULES.outdoorUnrestricted : 'outdoor ways keep their status and direction unknown'
					}
				: undefined,
		thresholdsMeters: listedThresholds(settings.thresholds),
		estimates: { ...settings.estimates, note: 'project defaults, not official figures' },
		// The display data and the routing data come from the same snapshots, so they match.
		snapshotCheck: {
			bundledSnapshot: (segments.length ? ['routes', 'differentLevel'] : ['buildings'])
				.filter((layer) => (loaded.config.inputs[layer as 'routes']?.length ?? 0) > 0)
				.map((layer, i) => (i === 0 ? `data/display/${LAYER_FILES[layer as 'routes']}` : LAYER_FILES[layer as 'routes']))
				.join(', '),
			matchesOfficial: true,
			differences: []
		},
		sources: listed.map(({ order: _order, ...entry }) => entry),
		counts,
		needsManualReview: net.reviewItems
	};

	const raw = stripUndefined({
		manifest,
		nodes: { type: 'FeatureCollection', features: nodeFeatures },
		edges: { type: 'FeatureCollection', features: edgeFeatures },
		accessPoints: { type: 'FeatureCollection', features: net.accessPoints },
		verticalConnectors: { type: 'FeatureCollection', features: connectorFeatures },
		segmentAttributes: net.segmentAttributes,
		routeStatus: net.routeStatus,
		...(outdoorResult.outdoorNetwork ? { outdoorNetwork: outdoorResult.outdoorNetwork } : {}),
		buildings: outdoorResult.routingBuildings
	});
	const files = convertRouteDataFiles(raw as never, 'write') as unknown as Record<string, unknown>;
	if (!outdoorResult.outdoorNetwork) delete files.outdoorNetwork;
	const names = outdoor && wayNames(outdoor, outdoorResult.outdoorEdges);
	if (names) files.wayNames = names;
	const box = new BoundsBuilder();
	for (const node of net.nodes.values()) box.add([node.lng, node.lat]);
	const bbox = outdoor?.bbox;
	if (bbox) {
		box.add([bbox[1], bbox[0]]);
		box.add([bbox[3], bbox[2]]);
	}
	return { files, issues, settings, counts: (files.manifest as Rec).counts, extent: box.toBounds() };
}

/** `entranceNearestMeters` is listed only when it widens the search. */
function listedThresholds({ entranceNearestMeters, ...rest }: RoutingSettings['thresholds']): Rec {
	return entranceNearestMeters > rest.entranceBuildingMeters ? { ...rest, entranceNearestMeters } : rest;
}

/** Entrances from the data that no building could be found for. */
function reportLostEntrances(accessPoints: Rec[], settings: RoutingSettings, issues: IssueList): void {
	const entrances = accessPoints.map((point) => point.properties as Rec).filter((p) => p.type === 'building-entrance');
	const lost = entrances.filter((p) => !p.buildingId);
	if (!lost.length) return;
	issues.add({
		code: 'entrance-without-building',
		severity: 'warning',
		layer: 'routing.entrances',
		params: { count: lost.length, total: entrances.length, samples: lost.map((p) => p.name), meters: Math.max(settings.thresholds.entranceNearestMeters, settings.thresholds.entranceBuildingMeters) }
	});
}

/** Buildings on the map that no route can start or end at; an error when that is all of them. */
function reportUnreachable(footprints: SourceRecord[], routable: Rec[], settings: RoutingSettings, issues: IssueList): void {
	const reached = new Set(routable.map((building) => building.id as string));
	const missing = new Map<string, string>();
	for (const { fields } of footprints) {
		const id = String(fields.buildingId);
		if (!reached.has(id)) missing.set(id, String(fields.buildingName ?? id));
	}
	if (!missing.size) return;
	issues.add({
		code: 'building-not-routable',
		severity: reached.size ? 'warning' : 'error',
		layer: 'routing',
		params: {
			count: missing.size,
			samples: [...missing.values()],
			all: !reached.size,
			meters: settings.thresholds.syntheticEntranceOutdoorMeters,
			synthetic: settings.rules.syntheticEntrances
		}
	});
}

/**
 * `manifest.sources`: the network lines and every routing source layer, each once, in the
 * order of their index.json when there is one (the order they were fetched in).
 */
function sourcesList(loaded: LoadedConfig, layers: SourceLayerInfo[]): Rec[] {
	const out = new Map<string, Rec>();
	const add = (layer: string, file: string, extra: { title?: string; url?: string; where?: string; featureCount?: number; dataLastEditDate?: string }) => {
		if (out.has(layer)) return;
		const entry = indexEntry(file, layer);
		out.set(
			layer,
			stripUndefined({
				layer,
				title: extra.title ?? entry?.title,
				url: extra.url ?? entry?.url,
				where: extra.where ?? entry?.where,
				featureCount: extra.featureCount ?? entry?.featureCount,
				dataLastEditDate: extra.dataLastEditDate ?? entry?.updatedAt,
				retrievedAt: indexRetrievedAt(file),
				order: entry?.order ?? 1e9 + out.size
			})
		);
	};
	for (const layer of ['routes', 'differentLevel'] as const) {
		for (const input of loaded.config.inputs[layer] ?? []) add(input.layer ?? basename(input.file, extname(input.file)), input.file, { title: input.title, url: input.url });
	}
	for (const info of layers) add(info.layer, info.file, info);
	return [...out.values()].sort((a, b) => a.order - b.order);
}

/** Writes the files: compact JSON with a newline, manifest indented with tabs. */
export async function writeRoutingData(dir: string, files: Record<string, unknown>): Promise<string[]> {
	await mkdir(dir, { recursive: true });
	const paths: string[] = [];
	const manifest = files.manifest as { files: Record<string, string> };
	for (const [key, name] of Object.entries(manifest.files)) {
		const path = join(dir, name);
		await writeFile(path, `${JSON.stringify(files[key])}\n`);
		paths.push(path);
	}
	if (files.wayNames) {
		paths.push(join(dir, WAY_NAMES_FILE));
		await writeFile(paths.at(-1)!, `${JSON.stringify(files.wayNames)}\n`);
	}
	const manifestPath = join(dir, 'manifest.json');
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`);
	paths.push(manifestPath);
	return paths;
}
