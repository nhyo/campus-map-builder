// The indoor network: segments, split points, nodes, segment edges, shared line ends,
// same-building links, elevators, floor transitions and stairs. Records use the
// routing consumer's in-memory names and are converted to data format 2.x at the
// output boundary.

import type { Feature } from 'geojson';
import type { LayerName } from '../config/types.ts';
import {
	boxGap,
	boxOf,
	coordKey,
	dist,
	distanceToPolygon,
	insidePolygon,
	latLngId,
	lineLength,
	linesOf,
	pointOf,
	pointToLine,
	ringsOf,
	round,
	samples,
	type Box,
	type Coord,
	type Line
} from './geometry.ts';
import { PROJECT_RULES, type RoutingSettings, type SourceKind } from './settings.ts';
import { ROUTING_FORMAT } from './format.ts';
import { isoDate, type Provenance, type SourceRecord, type Sources } from './sources.ts';

/** A node or edge record (library in-memory names; undefined values are dropped on write). */
export type Rec = Record<string, any>;

export interface Segment {
	id: string;
	layer: LayerName;
	objectId: string | number;
	sourceLayer: string;
	sourceName: string;
	sourceUrl?: string;
	buildingId: string;
	floor: string;
	buildingName: string | null;
	lines: Line[];
	createdAt?: string;
	updatedAt?: string;
	environment?: string;
	/** Raw location code of the source feature, when mapped. */
	siteBuildingFloor?: string;
}

export interface ReviewItem {
	kind: string;
	reason: string;
	[key: string]: unknown;
}

/** Shared state of one routing build. */
/** Metres by which one building must be closer to a door than the next, to be the door's own. */
const CLEARLY = 5;

export class Network {
	readonly nodes = new Map<string, Rec>();
	readonly edges: Rec[] = [];
	readonly edgeIds = new Set<string>();
	readonly usedNodeIds = new Set<string>();
	readonly nodeByKey = new Map<string, string>();
	readonly segmentEdges = new Map<string, Rec[]>();
	readonly reviewItems: ReviewItem[] = [];
	readonly verticalConnectors: Rec[] = [];
	readonly accessPoints: Feature[] = [];
	readonly routeStatus: Rec[] = [];
	segmentAttributes: Rec[] = [];
	/** Route (line-end) node ids. */
	routeNodeIds: string[] = [];
	readonly nodesByBuilding = new Map<string, Rec[]>();
	readonly counts: Record<string, number> = {};
	readonly segmentById: Map<string, Segment>;
	readonly segments: Segment[];
	readonly sources: Sources;
	readonly settings: RoutingSettings;
	readonly convertedAt: string;
	/** Name of the network, for descriptive texts. */
	networkName = 'network';
	/** How notes name each source (`noteName`) and the access point id prefix. */
	sourceOptions: Partial<Record<SourceKind, { noteName?: string; idPrefix?: string; note?: string }>> = {};
	/** Field the location code comes from (shown in environmentBasis), if known. */
	locationField?: string;
	environmentByBuildingType: Record<string, string> = {};

	constructor(segments: Segment[], sources: Sources, settings: RoutingSettings, convertedAt: string) {
		this.segments = segments;
		this.sources = sources;
		this.settings = settings;
		this.convertedAt = convertedAt;
		this.segmentById = new Map(segments.map((s) => [s.id, s]));
	}

	get t() {
		return this.settings.thresholds;
	}
	get e() {
		return this.settings.estimates;
	}
	get rules() {
		return this.settings.rules;
	}

	uniqueId(base: string): string {
		let id = base;
		for (let n = 2; this.usedNodeIds.has(id); n += 1) id = `${base}~${n}`;
		this.usedNodeIds.add(id);
		return id;
	}

	addEdge(edge: Rec): Rec {
		if (this.edgeIds.has(edge.id)) throw new Error(`duplicate edge id ${edge.id}`);
		this.edgeIds.add(edge.id);
		this.edges.push(edge);
		return edge;
	}

	/** A straight edge between two existing nodes. */
	connectorEdge(id: string, from: string, to: string, props: Rec): Rec {
		const a = this.nodes.get(from)!;
		const b = this.nodes.get(to)!;
		const coords: Coord[] = [
			[a.lng, a.lat],
			[b.lng, b.lat]
		];
		return this.addEdge({
			id,
			from,
			to,
			geometry: { type: 'LineString', coordinates: coords },
			lengthMeters: round(lineLength(coords), 2),
			crossFloor: Boolean(a.floor && b.floor && a.floor !== b.floor),
			convertedAt: this.convertedAt,
			...props
		});
	}

	/** Open-status fields of the openBothWays rule, or `unknown` when it is off. */
	openStatus(rule: string = PROJECT_RULES.openBothWays): Rec {
		return this.rules.openBothWays
			? { direction: 'both', bidirectional: true, status: 'open', statusSource: rule, temporarilyClosed: false }
			: { direction: 'unknown', status: 'unknown', temporarilyClosed: false };
	}

	/** Same id scheme as the library: `<prefix>:<objectId>`, with the layer when a kind has several. */
	recordId(prefix: string, record: SourceRecord, withLayer = false): string {
		const several = withLayer || new Set(this.sources[record.kind].map((r) => r.layer)).size > 1;
		return several ? `${prefix}:${record.layer}:${record.objectId}` : `${prefix}:${record.objectId}`;
	}

	/** The buildings a door from the data can belong to: those at the door, or else the one that is clearly the closest. */
	buildingsAtDoor(point: Coord): { buildingId: string; name?: string }[] {
		const at = this.footprintsNear(point, this.t.entranceBuildingMeters);
		if (at.length || this.t.entranceNearestMeters <= this.t.entranceBuildingMeters) return at;
		const [closest, ...rest] = this.footprintsNear(point, this.t.entranceNearestMeters + CLEARLY);
		if (!closest || closest.distanceMeters > this.t.entranceNearestMeters) return [];
		const other = rest.find((f) => f.buildingId !== closest.buildingId);
		return other && other.distanceMeters < closest.distanceMeters + CLEARLY ? [] : [closest];
	}

	footprintsNear(point: Coord, max: number): { buildingId: string; name?: string; distanceMeters: number; record: SourceRecord }[] {
		const hits = [];
		for (const record of this.sources.footprints) {
			const d = distanceToPolygon(point, record.geometry as never);
			if (d <= max) {
				hits.push({
					buildingId: String(record.fields.buildingId),
					name: record.fields.buildingName as string | undefined,
					distanceMeters: round(d, 2),
					record
				});
			}
		}
		return hits.sort((a, b) => a.distanceMeters - b.distanceMeters);
	}

	segmentProvenance(segment: Segment): Provenance {
		return {
			source: segment.sourceName,
			sourceLayer: segment.sourceLayer,
			sourceObjectId: segment.objectId,
			sourceUrl: segment.sourceUrl,
			sourceUpdatedAt: segment.updatedAt,
			convertedAt: this.convertedAt
		};
	}
}

/**
 * Source names of the network lines, a shared first word or words written once:
 * "UMN ArcGIS GW_ROUTE / GW_PORTION_DIFFERENT_LEVEL".
 */
function sourceLayersText(segments: Segment[]): string {
	const names = [...new Set(segments.map((s) => s.sourceName))];
	if (names.length < 2) return names[0] ?? '';
	let prefix = names[0]!;
	for (const name of names) while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
	prefix = prefix.slice(0, prefix.lastIndexOf(' ') + 1);
	return prefix + names.map((name) => name.slice(prefix.length)).join(' / ');
}

// ---------------------------------------------------------------------------
// Split points, nodes and segment edges

interface Split {
	position: number;
	coord: Coord;
	reason: string;
}

export function buildSegmentGraph(net: Network): void {
	const { segments, t } = net;
	const splits = new Map<string, Split[]>();
	const partKey = (id: string, part: number) => `${id}#${part}`;
	const addSplit = (id: string, part: number, position: number, coord: Coord, reason: string) => {
		const key = partKey(id, part);
		if (!splits.has(key)) splits.set(key, []);
		const list = splits.get(key)!;
		if (!list.some((entry) => coordKey(entry.coord) === coordKey(coord))) list.push({ position, coord, reason });
	};

	// (a) An endpoint of one line lies exactly on an interior vertex of another line.
	const endpointKeys = new Map<string, Set<string>>();
	for (const segment of segments) {
		for (const line of segment.lines) {
			for (const coord of [line[0]!, line.at(-1)!]) {
				const key = coordKey(coord);
				if (!endpointKeys.has(key)) endpointKeys.set(key, new Set());
				endpointKeys.get(key)!.add(segment.id);
			}
		}
	}
	for (const segment of segments) {
		segment.lines.forEach((line, part) => {
			for (let i = 1; i < line.length - 1; i += 1) {
				const others = endpointKeys.get(coordKey(line[i]!));
				if (others && [...others].some((id) => id !== segment.id)) addSplit(segment.id, part, i, line[i]!, 'shared-vertex');
			}
		});
	}

	// (b) An elevator point lies within the threshold of a line but not of its ends: the
	//     line is cut at the closest point so the elevator can attach there.
	const attachments = new Map<SourceRecord, { segmentId: string; part: number; coord: Coord }[]>();
	for (const elevator of net.sources.elevators) {
		const p = pointOf(elevator.geometry);
		const list: { segmentId: string; part: number; coord: Coord }[] = [];
		attachments.set(elevator, list);
		if (!p) continue;
		for (const segment of segments) {
			segment.lines.forEach((line, part) => {
				const hit = pointToLine(p, line);
				if (hit.distance > t.elevatorAttachMeters) return;
				const ends = [line[0]!, line.at(-1)!].filter((end) => dist(p, end) <= t.elevatorAttachMeters);
				if (ends.length) {
					for (const end of ends) list.push({ segmentId: segment.id, part, coord: end });
					return;
				}
				let coord = hit.point;
				let position = hit.index + hit.t;
				if (hit.t === 0) {
					coord = line[hit.index]!;
					position = hit.index;
				} else if (hit.t === 1) {
					coord = line[hit.index + 1]!;
					position = hit.index + 1;
				}
				coord = [round(coord[0], 10), round(coord[1], 10)];
				addSplit(segment.id, part, position, coord, 'elevator-projection');
				list.push({ segmentId: segment.id, part, coord });
			});
		}
	}

	const nodeFor = (coord: Coord, segment: Segment): string => {
		const key = `${coordKey(coord)}|${segment.buildingId}|${segment.floor}`;
		let id = net.nodeByKey.get(key);
		if (!id) {
			id = net.uniqueId(`node:${segment.buildingId}:${segment.floor}:${latLngId(coord)}`);
			net.nodeByKey.set(key, id);
			net.nodes.set(id, {
				id,
				type: 'junction', // set from the degree once all edges exist
				buildingId: segment.buildingId,
				floor: segment.floor,
				buildingName: undefined,
				lat: coord[1],
				lng: coord[0],
				source: `derived from ${sourceLayersText(segments)} line ends`,
				sourceLayer: segment.sourceLayer,
				sourceObjectId: segment.objectId,
				derivedFrom: [],
				convertedAt: net.convertedAt
			});
		}
		const node = net.nodes.get(id)!;
		if (!node.derivedFrom.includes(segment.id)) node.derivedFrom.push(segment.id);
		return id;
	};

	for (const segment of segments) {
		net.segmentEdges.set(segment.id, []);
		segment.lines.forEach((line, part) => {
			const cuts = (splits.get(partKey(segment.id, part)) ?? []).sort((a, b) => a.position - b.position);
			const pieces: Coord[][] = [];
			let current: Coord[] = [line[0]!];
			let vertex = 1;
			for (const cut of cuts) {
				const whole = Number.isInteger(cut.position);
				const upto = whole ? cut.position : Math.floor(cut.position) + 1;
				for (; vertex < upto; vertex += 1) current.push(line[vertex]!);
				current.push(cut.coord);
				if (whole) vertex = cut.position + 1;
				pieces.push(current);
				current = [cut.coord];
			}
			for (; vertex < line.length; vertex += 1) current.push(line[vertex]!);
			pieces.push(current);

			pieces.forEach((coords, piece) => {
				const from = nodeFor(coords[0]!, segment);
				const to = nodeFor(coords.at(-1)!, segment);
				const edge = net.addEdge({
					id: `edge:${segment.id}/${part}-${piece}`,
					from,
					to,
					segmentId: segment.id,
					buildingId: segment.buildingId,
					floor: segment.floor,
					geometry: { type: 'LineString', coordinates: coords },
					lengthMeters: round(lineLength(coords), 2),
					mode: ROUTING_FORMAT.networkMode,
					differentLevel: segment.layer === 'differentLevel',
					connectionConfidence: 'official',
					connectionMethod: 'official-line-geometry',
					crossFloor: false,
					...net.segmentProvenance(segment)
				});
				net.segmentEdges.get(segment.id)!.push(edge);
			});
		});
	}
	net.routeNodeIds = [...net.nodes.keys()];
	for (const id of net.routeNodeIds) {
		const node = net.nodes.get(id)!;
		if (!net.nodesByBuilding.has(node.buildingId)) net.nodesByBuilding.set(node.buildingId, []);
		net.nodesByBuilding.get(node.buildingId)!.push(node);
	}
	attachElevators(net, attachments);
}

// ---------------------------------------------------------------------------
// Point nodes: elevators, floor-name changes, wayfinding signs

function pointNode(net: Network, id: string, type: string, record: SourceRecord, extra: Rec = {}): Rec {
	const [lng, lat] = pointOf(record.geometry)!;
	net.usedNodeIds.add(id);
	const node = { id, type, lat, lng, ...extra, ...record.provenance };
	net.nodes.set(id, node);
	return node;
}

const elevatorNodesOf = new WeakMap<Network, Map<string, Set<string>>>();
const fncUseOf = new WeakMap<Network, Map<string, string[][]>>();
const accessibleElevatorUseOf = new WeakMap<Network, Set<SourceRecord>>();

function nearestAccessibleElevator(net: Network, point: Coord): { record: SourceRecord; distanceMeters: number } | null {
	let best: { record: SourceRecord; distanceMeters: number } | null = null;
	for (const record of net.sources.accessibleElevators) {
		const p = pointOf(record.geometry);
		if (!p) continue;
		const d = dist(point, p);
		if (d <= net.t.accessibleElevatorMatchMeters && (!best || d < best.distanceMeters)) best = { record, distanceMeters: round(d, 2) };
	}
	return best;
}

function attachElevators(net: Network, attachments: Map<SourceRecord, { segmentId: string; part: number; coord: Coord }[]>): void {
	const used = new Set<SourceRecord>();
	accessibleElevatorUseOf.set(net, used);
	const byNode = new Map<string, Set<string>>();
	elevatorNodesOf.set(net, byNode);
	for (const elevator of net.sources.elevators) {
		if (!pointOf(elevator.geometry)) continue;
		const match = nearestAccessibleElevator(net, pointOf(elevator.geometry)!);
		if (match) used.add(match.record);
		const id = net.recordId('elevator', elevator);
		pointNode(net, id, 'elevator', elevator, {
			buildingId: String(elevator.fields.buildingId),
			floor: String(elevator.fields.floor),
			name: 'Elevator',
			accessible: match ? true : 'unknown',
			accessibleEvidence: match
				? {
						source: match.record.provenance.source,
						sourceObjectId: match.record.objectId,
						type: match.record.fields.device,
						distanceMeters: match.distanceMeters,
						confidence: 'inferred'
					}
				: undefined,
			requiresCard: 'unknown',
			status: net.rules.openBothWays ? 'open' : 'unknown'
		});
		const attached = new Set<string>();
		for (const attachment of attachments.get(elevator) ?? []) {
			const segment = net.segmentById.get(attachment.segmentId)!;
			const nodeId = net.nodeByKey.get(`${coordKey(attachment.coord)}|${segment.buildingId}|${segment.floor}`);
			if (!nodeId || attached.has(nodeId)) continue;
			attached.add(nodeId);
			if (!byNode.has(nodeId)) byNode.set(nodeId, new Set());
			byNode.get(nodeId)!.add(id);
			const distance = dist(attachment.coord, pointOf(elevator.geometry)!);
			net.connectorEdge(`edge:elevator:${String(id).slice('elevator:'.length)}/${nodeId}`, nodeId, id, {
				buildingId: net.nodes.get(id)!.buildingId,
				mode: 'elevator',
				connectionConfidence: 'inferred',
				connectionMethod: `route point within ${net.t.elevatorAttachMeters} m of an official elevator point (${round(distance, 2)} m)`,
				transition: { type: 'elevator', viaNodeId: id },
				...elevator.provenance
			});
		}
		net.nodes.get(id)!.attachedNodeIds = [...attached];
	}
}

export function addPointNodes(net: Network): void {
	for (const record of net.sources.floorNameChanges) {
		if (!pointOf(record.geometry)) continue;
		const name = record.fields.name as string | undefined;
		pointNode(net, net.recordId('floorNameChange', record), 'floor-transition', record, {
			name: `Floor name change (${name ?? 'unnamed area'})`,
			transitionKind: 'floor-name-change',
			requiresVerticalMovement: false,
			officialMeaning: 'Taking elevator not required, route continues on same level',
			mapArea: name
		});
	}
	for (const record of net.sources.wayfinding) {
		const p = pointOf(record.geometry);
		if (!p) continue;
		let nearest: { id: string; d: number } | null = null;
		for (const id of net.routeNodeIds) {
			const node = net.nodes.get(id)!;
			const d = dist(p, [node.lng, node.lat]);
			if (!nearest || d < nearest.d) nearest = { id, d };
		}
		const attached = nearest && nearest.d <= net.t.wayfindingAttachMeters;
		pointNode(net, net.recordId('wayfinding', record), 'wayfinding', record, {
			name: record.fields.name,
			description: record.fields.description,
			attachedNodeId: attached ? nearest!.id : undefined,
			attachConfidence: attached ? 'inferred' : undefined
		});
	}
}

// ---------------------------------------------------------------------------
// Shared line ends between different buildings / floors

function nearestPoint(records: SourceRecord[], point: Coord, max: number): { record: SourceRecord; d: number } | null {
	let best: { record: SourceRecord; d: number } | null = null;
	for (const record of records) {
		const p = pointOf(record.geometry);
		if (!p) continue;
		const d = dist(point, p);
		if (d <= max && (!best || d < best.d)) best = { record, d };
	}
	return best;
}

export function joinSharedEnds(net: Network): void {
	const { t } = net;
	const fncUse = new Map<string, string[][]>();
	fncUseOf.set(net, fncUse);
	const elevatorsAt = elevatorNodesOf.get(net) ?? new Map<string, Set<string>>();
	const at = new Map<string, string[]>();
	for (const id of net.routeNodeIds) {
		const node = net.nodes.get(id)!;
		const key = coordKey([node.lng, node.lat]);
		if (!at.has(key)) at.set(key, []);
		at.get(key)!.push(id);
	}
	const interiorEntrances = net.sources.entrances.filter((e) => e.fields.interiorConnection === true);
	let placeholders = 0;
	for (const [key, ids] of at) {
		if (ids.length < 2) continue;
		const coord = key.split(',').map(Number) as Coord;
		for (let i = 0; i < ids.length; i += 1) {
			for (let j = i + 1; j < ids.length; j += 1) {
				const a = net.nodes.get(ids[i]!)!;
				const b = net.nodes.get(ids[j]!)!;
				const pair = [a.id, b.id].sort() as [string, string];
				if (a.floor === b.floor) {
					const interior = nearestPoint(interiorEntrances, coord, t.entranceNodeMeters);
					net.connectorEdge(`edge:link:${pair[0]}|${pair[1]}`, pair[0], pair[1], {
						mode: 'building-connection',
						connectionConfidence: 'inferred',
						connectionMethod: 'line ends share one digitized vertex (same floor code, different buildings)',
						evidence: interior
							? [
									{
										source: interior.record.provenance.source,
										sourceObjectId: interior.record.objectId,
										note: 'official interior building-to-building accessible connection point nearby',
										distanceMeters: round(interior.d, 2)
									}
								]
							: undefined,
						source: `derived: shared line end in ${sourceLayersText(net.segments)}`,
						sourceLayer: [a.sourceLayer, b.sourceLayer].filter((v, k, all) => all.indexOf(v) === k).join('+'),
						sourceObjectId: `${a.derivedFrom[0]}|${b.derivedFrom[0]}`
					});
					continue;
				}
				// Floor codes differ: only through an explicit transition.
				const fnc = nearestPoint(net.sources.floorNameChanges, coord, t.floorNameChangeMeters);
				if (fnc) {
					const via = net.recordId('floorNameChange', fnc.record);
					for (const end of pair) {
						const id = `edge:transition:${via}/${end}`;
						if (net.edgeIds.has(id)) continue;
						net.connectorEdge(id, end, via, {
							mode: 'floor-transition',
							connectionConfidence: 'inferred',
							connectionMethod: `floor code changes at a shared vertex; official floor-name-change point ${round(fnc.d, 2)} m away`,
							transition: { type: 'floor-name-change', viaNodeId: via, requiresVerticalMovement: false },
							...fnc.record.provenance
						});
					}
					if (!fncUse.has(via)) fncUse.set(via, []);
					fncUse.get(via)!.push(pair);
					continue;
				}
				const viaA = elevatorsAt.get(a.id) ?? new Set();
				const viaB = elevatorsAt.get(b.id) ?? new Set();
				if ([...viaA].some((id) => viaB.has(id))) continue; // already joined by an elevator
				if (a.buildingId === b.buildingId) continue; // joined by the same-building rule
				const reviewBase = {
					between: pair,
					floors: [a.floor, b.floor],
					buildings: [a.buildingId, b.buildingId]
				};
				if (!net.rules.walkFloorCodeChanges) {
					net.reviewItems.push({
						kind: 'floor-transition',
						...reviewBase,
						reason: 'floor code changes at a shared line end with no transition feature nearby; not joined (walkFloorCodeChanges is off)'
					});
					continue;
				}
				const via = `transition:${latLngId(coord)}`;
				if (!net.nodes.has(via)) {
					net.usedNodeIds.add(via);
					net.nodes.set(via, {
						id: via,
						type: 'floor-transition',
						lat: coord[1],
						lng: coord[0],
						transitionKind: 'unknown',
						needsManualReview: true,
						source: 'placeholder: floor code changes at a shared line end with no official transition feature nearby',
						sourceLayer: 'derived',
						convertedAt: net.convertedAt
					});
					placeholders += 1;
				}
				for (const end of pair) {
					const id = `edge:transition:${via}/${end}`;
					if (net.edgeIds.has(id)) continue;
					net.connectorEdge(id, end, via, {
						mode: 'floor-transition',
						connectionConfidence: 'inferred',
						connectionMethod: `${PROJECT_RULES.walkFloorCodeChanges}: floor code changes at a shared vertex; no floor-name-change point, elevator or stairs found nearby`,
						transition: { type: 'unknown', viaNodeId: via },
						needsManualReview: true,
						source: 'placeholder: walked as connected by project rule; how people change floors here is not in the data',
						sourceLayer: 'derived',
						sourceObjectId: `${a.derivedFrom[0]}|${b.derivedFrom[0]}`
					});
				}
				net.reviewItems.push({
					kind: 'floor-transition',
					nodeId: via,
					...reviewBase,
					reason: 'floor code changes at a shared line end; walked as connected by project rule, but how people move between the two floors is not in the data'
				});
			}
		}
	}
	net.counts.placeholderTransitions = placeholders;
}

// ---------------------------------------------------------------------------
// Optional: near line ends joined (snapEndpointsMeters, off by default)

export function snapEndpoints(net: Network): void {
	const max = net.settings.snapEndpointsMeters;
	if (!(max > 0)) return;
	net.counts.snappedEndpoints = 0;
	const degree = degrees(net);
	const ends = net.routeNodeIds.map((id) => net.nodes.get(id)!).filter((n) => (degree.get(n.id) ?? 0) <= 1);
	for (let i = 0; i < ends.length; i += 1) {
		for (let j = i + 1; j < ends.length; j += 1) {
			const a = ends[i]!;
			const b = ends[j]!;
			if (a.floor !== b.floor) continue;
			const d = dist([a.lng, a.lat], [b.lng, b.lat]);
			if (d === 0 || d > max) continue;
			const [from, to] = [a.id, b.id].sort() as [string, string];
			const same = a.buildingId === b.buildingId;
			net.connectorEdge(`edge:snap:${from}|${to}`, from, to, {
				mode: same ? 'hallway' : 'building-connection',
				buildingId: same ? a.buildingId : undefined,
				floor: a.floor,
				connectionConfidence: 'inferred',
				connectionMethod: `line ends ${round(d, 2)} m apart joined (snapEndpointsMeters ${max})`,
				schematicGeometry: true,
				source: 'derived: near line ends joined (snapEndpointsMeters)',
				sourceLayer: 'derived',
				sourceObjectId: `${a.derivedFrom[0]}|${b.derivedFrom[0]}`
			});
			net.counts.snappedEndpoints! += 1;
		}
	}
}

// ---------------------------------------------------------------------------
// Same building, any floor: disconnected parts inside one building are joined at their
// closest pair of route nodes, preferring pairs on the same floor (sameBuildingConnected).

class UnionFind {
	private readonly parent = new Map<string, string>();
	find(id: string): string {
		if (!this.parent.has(id)) this.parent.set(id, id);
		while (this.parent.get(id) !== id) {
			this.parent.set(id, this.parent.get(this.parent.get(id)!)!);
			id = this.parent.get(id)!;
		}
		return id;
	}
	union(a: string, b: string): void {
		this.parent.set(this.find(a), this.find(b));
	}
}

export function joinSameBuilding(net: Network): void {
	net.counts.sameBuildingLinks = 0;
	net.counts.sameBuildingTransitions = 0;
	if (!net.settings.sameBuildingConnected) return;
	const uf = new UnionFind();
	for (const edge of net.edges) if (edge.connectionConfidence !== 'unknown') uf.union(edge.from, edge.to);
	const floorPenalty = net.e.sameBuildingFloorChangeSeconds * net.e.walkingMetersPerSecond;
	for (const [buildingId, list] of net.nodesByBuilding) {
		const pairs: { a: Rec; b: Rec; d: number; cost: number }[] = [];
		for (let i = 0; i < list.length; i += 1) {
			for (let j = i + 1; j < list.length; j += 1) {
				const a = list[i]!;
				const b = list[j]!;
				if (uf.find(a.id) === uf.find(b.id)) continue;
				const d = dist([a.lng, a.lat], [b.lng, b.lat]);
				pairs.push({ a, b, d, cost: d + (a.floor === b.floor ? 0 : floorPenalty) });
			}
		}
		pairs.sort((x, y) => x.cost - y.cost || x.a.id.localeCompare(y.a.id));
		for (const { a, b, d } of pairs) {
			if (uf.find(a.id) === uf.find(b.id)) continue;
			uf.union(a.id, b.id);
			net.counts.sameBuildingLinks += 1;
			const [from, to] = [a.id, b.id].sort() as [string, string];
			const common = {
				buildingId,
				connectionConfidence: 'inferred',
				connectionMethod: `same building (${buildingId}): parts of the network in one building are treated as connected; closest pair of nodes, ${round(d, 1)} m apart`,
				schematicGeometry: true,
				sameBuilding: true,
				source: 'derived: same-building rule (project assumption, not in the official data)',
				sourceLayer: 'derived',
				sourceObjectId: `${a.derivedFrom[0]}|${b.derivedFrom[0]}`
			};
			if (a.floor === b.floor) {
				net.connectorEdge(`edge:same-building:${from}|${to}`, from, to, { ...common, floor: a.floor, mode: 'hallway' });
				continue;
			}
			const mid: Coord = [(a.lng + b.lng) / 2, (a.lat + b.lat) / 2];
			const via = net.uniqueId(`sameBuilding:${buildingId}:${a.floor}-${b.floor}:${latLngId(mid)}`);
			net.nodes.set(via, {
				id: via,
				type: 'floor-transition',
				lat: mid[1],
				lng: mid[0],
				buildingId,
				transitionKind: 'same-building',
				name: `Floor change inside the building (${a.floor} / ${b.floor})`,
				note: 'how to change floors here (stairs or elevator) is not in the data',
				source: common.source,
				sourceLayer: 'derived',
				sourceObjectId: common.sourceObjectId,
				convertedAt: net.convertedAt
			});
			net.counts.sameBuildingTransitions += 1;
			for (const end of [from, to]) {
				net.connectorEdge(`edge:same-building:${via}/${end}`, end, via, {
					...common,
					mode: 'floor-transition',
					transition: { type: 'same-building', viaNodeId: via }
				});
			}
		}
	}
}

export function addInfoLabels(net: Network): void {
	for (const label of net.sources.infoLabels) {
		const p = pointOf(label.geometry);
		if (!p) continue;
		for (const node of net.nodes.values()) {
			if (node.type !== 'elevator' && node.type !== 'floor-transition') continue;
			if (dist(p, [node.lng, node.lat]) <= net.t.infoLabelMeters) {
				node.officialNotes = [...(node.officialNotes ?? []), { text: label.fields.text, source: label.provenance.source, sourceObjectId: label.objectId }];
			}
		}
	}
}

export function degrees(net: Network): Map<string, number> {
	const degree = new Map<string, number>();
	for (const edge of net.edges) {
		degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
		degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
	}
	return degree;
}

export function setRouteNodeTypes(net: Network): void {
	const degree = degrees(net);
	for (const id of net.routeNodeIds) net.nodes.get(id)!.type = (degree.get(id) ?? 0) <= 1 ? 'endpoint' : 'junction';
}

// ---------------------------------------------------------------------------
// Segment attributes and status

function closureFor(net: Network, segment: Segment): { record: SourceRecord; fraction: number } | null {
	let best: { record: SourceRecord; fraction: number } | null = null;
	for (const record of net.sources.closures) {
		let inside = 0;
		let total = 0;
		for (const line of segment.lines) {
			for (const point of samples(line, 1)) {
				total += 1;
				if (insidePolygon(point, record.geometry as never)) inside += 1;
			}
		}
		if (inside > 0) {
			const fraction = round(inside / total, 3);
			if (!best || fraction > best.fraction) best = { record, fraction };
		}
	}
	return best;
}

const STRUCTURES = new Set(['tunnel', 'skyway', 'ramp']);

function structureFor(net: Network, segment: Segment): { type: string | null; structure: string | null; fraction: number; objectIds: (string | number)[] } {
	const counts = new Map<string, number>();
	const structureOf = new Map<string, string>();
	let total = 0;
	const ids = new Set<string | number>();
	for (const line of segment.lines) {
		for (const point of samples(line, 2)) {
			total += 1;
			for (const record of net.sources.structures) {
				let hit = false;
				for (const cl of linesOf(record.geometry)) {
					if (pointToLine(point, cl).distance <= net.t.accessibleConnectionMeters) {
						const type = String(record.fields.type);
						if (record.fields.structure !== undefined) structureOf.set(type, String(record.fields.structure));
						counts.set(type, (counts.get(type) ?? 0) + 1);
						ids.add(record.objectId);
						hit = true;
						break;
					}
				}
				if (hit) continue;
			}
		}
	}
	const [type, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
	return {
		type,
		structure: type === null ? null : (structureOf.get(type) ?? type),
		fraction: total ? round(count / total, 3) : 0,
		objectIds: [...ids].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))))
	};
}

export function addSegmentAttributes(net: Network): void {
	const { t, e, rules } = net;
	const open = rules.openBothWays;
	const textByLabel = new Map<string, string>();
	for (const record of net.sources.closures) {
		if (typeof record.fields.text === 'string' && typeof record.fields.label === 'string') textByLabel.set(record.fields.label, record.fields.text);
	}
	const buildingTypes = new Map<string, string>();
	for (const record of net.sources.footprints) {
		const type = record.fields.buildingType;
		if (typeof type === 'string' && !buildingTypes.has(String(record.fields.buildingId))) buildingTypes.set(String(record.fields.buildingId), type);
	}
	for (const segment of net.segments) {
		const near = net.sources.notAccessible.filter((record) => {
			const p = pointOf(record.geometry);
			return p && segment.lines.some((line) => pointToLine(p, line).distance <= t.nonAdaMeters);
		});
		const structure = structureFor(net, segment);
		const closure = closureFor(net, segment);
		const lengthMeters = round(segment.lines.reduce((sum, line) => sum + lineLength(line), 0), 2);
		const buildingType = buildingTypes.get(segment.buildingId);
		const byType = buildingType !== undefined ? net.environmentByBuildingType[buildingType] : undefined;
		const environment = segment.environment ?? byType ?? 'indoor';
		const accessibilityEvidence: Rec[] = near.map((record) => ({
			source: record.provenance.source,
			sourceObjectId: record.objectId,
			effect: 'not-accessible',
			note: `official "Non-ADA Accessible Connection" point within ${t.nonAdaMeters} m of the line`,
			confidence: 'inferred'
		}));
		const structured = structure.type !== null && structure.fraction >= 0.5;
		if (structured) {
			accessibilityEvidence.push({
				source: net.sources.structures[0]?.provenance.source,
				sourceObjectId: structure.objectIds,
				effect: 'informational',
				note: `${round(structure.fraction * 100, 1)} % of the line runs within ${t.accessibleConnectionMeters} m of an official "${structure.type}" line; this does not make the whole segment accessible`,
				confidence: 'inferred'
			});
		}
		const closureLabel = closure?.record.fields.label as string | undefined;
		const closed = !open && closure !== null && closure.fraction >= t.closureFullFraction;
		// The same closure may be drawn in several sketches; not every one carries the text.
		const closureText = closure ? (closure.record.fields.text as string | undefined) ?? textByLabel.get(closureLabel ?? '') ?? 'Marked as temporarily closed' : undefined;
		const closureNote = closure
			? `${closureText} (${closureLabel ?? 'unnamed'} closure area${net.sourceOptions.closures?.noteName ? ` on ${net.sourceOptions.closures.noteName}` : ''}, ${round(closure.fraction * 100, 1)} % of the segment)${open ? '; ignored by project rule' : ''}`
			: undefined;
		const status = open ? 'open' : closed ? 'closed' : 'unknown';
		net.segmentAttributes.push({
			segmentId: segment.id,
			mode: ROUTING_FORMAT.networkMode,
			differentLevel: segment.layer === 'differentLevel',
			accessible: near.length ? false : 'unknown',
			accessibilityEvidence,
			requiresCard: 'unknown',
			accessRestriction: 'unknown',
			direction: open ? 'both' : 'unknown',
			environment,
			environmentBasis:
				segment.environment !== undefined
					? 'from the environment field of the source data'
					: byType !== undefined
						? `building is a ${buildingType!.toLowerCase()}; whether this part is enclosed is not in the data`
						: `line is drawn on a building floor plan${net.locationField ? ` (${net.locationField})` : ''}; the ${net.networkName} is an indoor tunnel/skyway/building network`,
			environmentConfidence: 'inferred',
			structure: structured && STRUCTURES.has(structure.structure!) ? structure.structure : 'unknown',
			lengthMeters,
			estimatedSpeedMetersPerSecond: e.walkingMetersPerSecond,
			estimatedSeconds: round(lengthMeters / e.walkingMetersPerSecond, 1),
			estimated: true,
			floor: segment.floor,
			buildingId: segment.buildingId,
			buildingName: segment.buildingName ?? undefined,
			siteBuildingFloor: segment.siteBuildingFloor,
			temporarilyClosed: closed,
			partiallyClosed: !open && closure !== null && !closed,
			status,
			statusSource: open ? PROJECT_RULES.openBothWays : closure ? closure.record.provenance.source : undefined,
			officialClosureNote: closureNote,
			edgeIds: net.segmentEdges.get(segment.id)!.map((edge) => edge.id),
			updatedAt: segment.updatedAt,
			sourceCreatedAt: segment.createdAt,
			...net.segmentProvenance(segment)
		});
		net.routeStatus.push({
			targetType: 'segment',
			targetId: segment.id,
			segmentId: segment.id,
			status,
			reason: open ? PROJECT_RULES.openBothWays : closureNote ?? 'no status in the data',
			note: open ? closureNote : undefined,
			source: open ? PROJECT_RULES.openBothWays : closure ? closure.record.provenance.source : 'none',
			updatedAt: net.convertedAt
		});
	}
}

/** Attributes on every edge so far, so a planner reads one record per edge. */
export function addEdgeAttributes(net: Network): void {
	const { e } = net;
	const bySegment = new Map(net.segmentAttributes.map((entry) => [entry.segmentId, entry]));
	for (const edge of net.edges) {
		const attrs = edge.segmentId ? bySegment.get(edge.segmentId) : null;
		const status = net.openStatus();
		if (attrs) {
			Object.assign(edge, {
				accessible: attrs.accessible,
				requiresCard: attrs.requiresCard,
				environment: attrs.environment,
				estimatedSeconds: round(edge.lengthMeters / e.walkingMetersPerSecond, 1),
				...status,
				status: net.rules.openBothWays ? 'open' : attrs.status,
				temporarilyClosed: attrs.temporarilyClosed
			});
			continue;
		}
		Object.assign(edge, { requiresCard: 'unknown', environment: 'indoor', ...status });
		if (edge.mode === 'elevator') {
			edge.accessible = net.nodes.get(edge.to)!.accessible ?? 'unknown';
			edge.estimatedSeconds = e.elevatorFixedSeconds;
		} else if (edge.sameBuilding) {
			edge.accessible = 'unknown';
			edge.estimatedSeconds = round(
				edge.lengthMeters / e.walkingMetersPerSecond + (edge.mode === 'floor-transition' ? e.sameBuildingFloorChangeSeconds / 2 : 0),
				1
			);
		} else if (edge.mode === 'floor-transition') {
			edge.accessible = 'unknown';
			edge.estimatedSeconds = e.floorTransitionSeconds;
		} else {
			edge.accessible = 'unknown';
			edge.estimatedSeconds = edge.schematicGeometry
				? round(edge.lengthMeters / e.walkingMetersPerSecond, 1)
				: e.buildingConnectionSeconds;
		}
		edge.environmentConfidence = 'inferred';
	}
}

// ---------------------------------------------------------------------------
// Vertical connectors

export function addVerticalConnectors(net: Network): void {
	const { t, e } = net;
	const openState = net.rules.openBothWays ? 'open' : 'unknown';
	// Elevators on the network: points of one building at (almost) the same place.
	const clusters: { buildingId: string; nodes: Rec[] }[] = [];
	for (const elevator of net.sources.elevators) {
		const node = net.nodes.get(net.recordId('elevator', elevator));
		if (!node) continue;
		const cluster = clusters.find(
			(c) => c.buildingId === node.buildingId && c.nodes.some((n) => dist([n.lng, n.lat], [node.lng, node.lat]) <= t.elevatorClusterMeters)
		);
		if (cluster) cluster.nodes.push(node);
		else clusters.push({ buildingId: node.buildingId, nodes: [node] });
	}
	const byId = (a: string | number, b: string | number) =>
		typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
	for (const cluster of clusters) {
		const objectIds = cluster.nodes.map((n) => n.sourceObjectId).sort(byId);
		const drawnFloors = [...new Set(cluster.nodes.map((n) => n.floor as string))];
		const attached = cluster.nodes.flatMap((n) => (n.attachedNodeIds ?? []) as string[]);
		const servedFloors = [...new Set(attached.map((id) => net.nodes.get(id)!.floor as string))];
		const floors = [...new Set([...drawnFloors, ...servedFloors])].sort();
		const extra = servedFloors.some((f) => !drawnFloors.includes(f));
		const accessibleMatch = cluster.nodes.find((n) => n.accessible === true);
		const first = cluster.nodes[0]!;
		net.verticalConnectors.push({
			id: `elevator:${first.sourceLayer}:${objectIds[0]}`,
			type: 'elevator',
			buildingId: cluster.buildingId ?? null,
			floors,
			floorsConfidence: extra ? 'inferred' : 'official',
			floorsBasis: `floors the official elevator point(s) are drawn on (${drawnFloors.join(', ')})${
				extra ? ` plus floors of route lines within ${t.elevatorAttachMeters} m` : ''
			}; other floors the elevator serves are not in the data`,
			fromFloor: floors.length === 2 ? floors[0] : undefined,
			toFloor: floors.length === 2 ? floors[1] : undefined,
			nodeIds: cluster.nodes.map((n) => n.id),
			entryNodeIds: [...new Set(attached)],
			networkAttached: attached.length > 0,
			accessible: accessibleMatch ? true : 'unknown',
			accessibleEvidence: accessibleMatch?.accessibleEvidence,
			requiresCard: 'unknown',
			estimatedSeconds: e.elevatorFixedSeconds,
			estimated: true,
			status: openState,
			locationConfidence: 'official',
			sourceObjectIds: objectIds,
			officialNotes: cluster.nodes.flatMap((n) => n.officialNotes ?? []),
			source: first.source,
			sourceLayer: first.sourceLayer,
			sourceObjectId: objectIds[0],
			sourceUrl: first.sourceUrl,
			sourceUpdatedAt: first.sourceUpdatedAt,
			convertedAt: net.convertedAt
		});
	}

	// Accessible elevators not matched to a network elevator: listed with their location.
	const used = accessibleElevatorUseOf.get(net) ?? new Set<SourceRecord>();
	for (const record of net.sources.accessibleElevators) {
		if (used.has(record)) continue;
		const p = pointOf(record.geometry);
		if (!p) continue;
		const footprint = net.footprintsNear(p, t.entranceBuildingMeters)[0];
		net.verticalConnectors.push({
			id: `elevator:${record.layer}:${record.objectId}`,
			type: 'elevator',
			device: record.fields.device,
			buildingId: footprint?.buildingId ?? null,
			buildingConfidence: footprint ? 'inferred' : undefined,
			floors: [],
			floorsBasis: `the ${net.sourceOptions.accessibleElevators?.noteName ?? 'source layer'} does not record floors`,
			nodeIds: [],
			entryNodeIds: [],
			networkAttached: false,
			lat: p[1],
			lng: p[0],
			accessible: true,
			accessibleEvidence: { source: record.provenance.source, sourceObjectId: record.objectId, type: record.fields.device, confidence: 'official' },
			requiresCard: 'unknown',
			estimatedSeconds: e.elevatorFixedSeconds,
			estimated: true,
			status: openState,
			locationConfidence: 'official',
			site: record.fields.site,
			...record.provenance
		});
	}

	// Floor name changes: no vertical movement.
	const fncUse = fncUseOf.get(net) ?? new Map<string, string[][]>();
	for (const record of net.sources.floorNameChanges) {
		const id = net.recordId('floorNameChange', record);
		const node = net.nodes.get(id);
		if (!node) continue;
		const pairs = fncUse.get(id) ?? [];
		const ends = [...new Set(pairs.flat())].map((nodeId) => net.nodes.get(nodeId)!);
		const floors = [...new Set(ends.map((n) => n.floor as string))].sort();
		const buildings = [...new Set(ends.map((n) => n.buildingId as string))];
		net.verticalConnectors.push({
			id: `floor-name-change:${record.layer}:${record.objectId}`,
			type: 'floor-name-change',
			buildingId: buildings.length === 1 ? buildings[0] : null,
			buildingIds: buildings,
			floors,
			fromFloor: floors.length === 2 ? floors[0] : undefined,
			toFloor: floors.length === 2 ? floors[1] : undefined,
			floorsBasis: pairs.length ? `floor codes of the route lines meeting within ${t.floorNameChangeMeters} m` : 'no floor-code change in the route data within the threshold',
			nodeIds: [id],
			entryNodeIds: ends.map((n) => n.id),
			networkAttached: pairs.length > 0,
			requiresVerticalMovement: false,
			officialMeaning: 'Taking elevator not required, route continues on same level',
			accessible: 'unknown',
			requiresCard: 'unknown',
			estimatedSeconds: e.floorTransitionSeconds,
			estimated: true,
			status: openState,
			locationConfidence: 'official',
			mapArea: record.fields.name,
			officialNotes: node.officialNotes,
			...record.provenance
		});
	}

	// Stairs: linework (or points) on one floor. Shows where stairs are, not which floors they join.
	type StairCluster = { buildingId: string; floor: string; box: Box; records: SourceRecord[] };
	const stairClusters: StairCluster[] = [];
	for (const record of net.sources.stairs) {
		const point = pointOf(record.geometry);
		const lines = point ? [[point]] : linesOf(record.geometry);
		if (!lines.length) continue;
		const box = boxOf(lines);
		const buildingId = String(record.fields.buildingId);
		const floor = String(record.fields.floor);
		const joined = stairClusters.filter((c) => c.buildingId === buildingId && c.floor === floor && boxGap(c.box, box) <= t.stairClusterMeters);
		const merged: StairCluster = {
			buildingId,
			floor,
			box: joined.reduce<Box>((acc, c) => [Math.min(acc[0], c.box[0]), Math.min(acc[1], c.box[1]), Math.max(acc[2], c.box[2]), Math.max(acc[3], c.box[3])], box),
			records: [record, ...joined.flatMap((c) => c.records)]
		};
		for (const c of joined) stairClusters.splice(stairClusters.indexOf(c), 1);
		stairClusters.push(merged);
	}
	let dropped = 0;
	for (const cluster of stairClusters) {
		const center: Coord = [(cluster.box[0] + cluster.box[2]) / 2, (cluster.box[1] + cluster.box[3]) / 2];
		const nearRoute = net.segments.some(
			(segment) => segment.buildingId === cluster.buildingId && segment.lines.some((line) => pointToLine(center, line).distance <= t.stairRouteMeters)
		);
		if (!nearRoute) {
			dropped += 1;
			continue;
		}
		const records = cluster.records.sort((a, b) => byId(a.objectId, b.objectId));
		const first = records[0]!;
		net.verticalConnectors.push({
			id: `stairs:${first.layer}:${first.objectId}`,
			type: 'stairs',
			buildingId: cluster.buildingId,
			floors: [cluster.floor],
			floorsBasis: 'stair linework is drawn on this floor; the floors it joins are not in the data',
			nodeIds: [],
			entryNodeIds: [],
			networkAttached: false,
			lat: round(center[1], 9),
			lng: round(center[0], 9),
			accessible: false,
			accessibleBasis: 'stairs',
			requiresCard: 'unknown',
			estimatedSpeedMetersPerSecond: e.stairsMetersPerSecond,
			estimated: true,
			status: openState,
			locationConfidence: 'approximate',
			needsManualReview: true,
			sourceObjectIds: records.map((r) => r.objectId),
			...first.provenance
		});
	}
	net.counts.stairClustersAwayFromRoutes = dropped;
	linkVerticalAllFloors(net);
}

/** verticalAllFloors: each elevator or stairs is joined to the nearest node of every floor of its building. */
function linkVerticalAllFloors(net: Network): void {
	const { t, e } = net;
	const stats = { elevators: 0, stairs: 0, links: 0 };
	if (net.rules.verticalAllFloors) {
		for (const connector of net.verticalConnectors) {
			if (connector.type !== 'elevator' && connector.type !== 'stairs') continue;
			const buildingNodes = net.nodesByBuilding.get(connector.buildingId);
			if (!buildingNodes) continue;
			let hub = (connector.nodeIds as string[]).map((id) => net.nodes.get(id)).find(Boolean);
			if (!hub) {
				const id = connector.id as string;
				net.usedNodeIds.add(id);
				hub = {
					id,
					type: connector.type,
					lat: connector.lat,
					lng: connector.lng,
					buildingId: connector.buildingId,
					floor: connector.type === 'stairs' ? connector.floors[0] : undefined,
					name: connector.type === 'stairs' ? 'Stairs' : connector.device ?? 'Elevator',
					accessible: connector.accessible,
					requiresCard: 'unknown',
					...net.openStatus(),
					direction: undefined,
					bidirectional: undefined,
					temporarilyClosed: undefined,
					source: connector.source,
					sourceLayer: connector.sourceLayer,
					sourceObjectId: connector.sourceObjectId,
					sourceUrl: connector.sourceUrl,
					sourceUpdatedAt: connector.sourceUpdatedAt,
					convertedAt: net.convertedAt
				};
				net.nodes.set(id, hub);
				connector.nodeIds.push(id);
			}
			const point: Coord = [hub.lng, hub.lat];
			const own = new Set(connector.nodeIds as string[]);
			const linked = new Set(
				net.edges.filter((edge) => own.has(edge.from) || own.has(edge.to)).map((edge) => net.nodes.get(own.has(edge.from) ? edge.to : edge.from)?.floor)
			);
			const best = new Map<string, { node: Rec; d: number }>();
			for (const node of buildingNodes) {
				const d = dist(point, [node.lng, node.lat]);
				if (d > t.verticalFloorLinkMeters) continue;
				if (!best.has(node.floor) || d < best.get(node.floor)!.d) best.set(node.floor, { node, d });
			}
			let added = 0;
			for (const [floor, { node, d }] of [...best].sort()) {
				if (linked.has(floor)) continue;
				const id = `edge:${connector.type}:${hub.id}/${node.id}`;
				if (net.edgeIds.has(id)) continue;
				const stairs = connector.type === 'stairs';
				net.connectorEdge(id, node.id, hub.id, {
					buildingId: connector.buildingId,
					mode: connector.type,
					connectionConfidence: 'inferred',
					connectionMethod: `${PROJECT_RULES.verticalAllFloors}: joined to the nearest route node of floor ${floor} (${round(d, 1)} m)`,
					transition: { type: connector.type, viaNodeId: hub.id },
					schematicGeometry: true,
					sameBuilding: true,
					accessible: stairs ? false : hub.accessible ?? 'unknown',
					requiresCard: 'unknown',
					...net.openStatus(),
					environment: 'indoor',
					environmentConfidence: 'inferred',
					// Half of the ride / climb on each of the two edges through the hub.
					estimatedSeconds: round(d / e.walkingMetersPerSecond + (stairs ? e.stairsFixedSeconds : e.elevatorFixedSeconds) / 2, 1),
					estimated: true,
					source: PROJECT_RULES.verticalAllFloors,
					sourceLayer: 'derived',
					sourceObjectId: `${connector.id}|${node.id}`
				});
				connector.entryNodeIds.push(node.id);
				added += 1;
			}
			if (!added) continue;
			stats.links += added;
			stats[connector.type === 'stairs' ? 'stairs' : 'elevators'] += 1;
			connector.networkAttached = true;
			connector.floors = [...new Set([...connector.floors, ...best.keys()])].sort();
			connector.floorsConfidence = 'inferred';
			connector.floorsBasis = `${connector.floorsBasis}; ${PROJECT_RULES.verticalAllFloors}`;
			if (connector.type === 'stairs') connector.needsManualReview = undefined;
		}
	}
	net.counts.verticalConnectorsLinkedByRule = stats.elevators + stats.stairs;
	net.counts.verticalLinksByRule = stats.links;
}

// ---------------------------------------------------------------------------
// Access points

const nearestRouteNode = (net: Network, point: Coord, max: number): { node: Rec; d: number } | null => {
	let best: { node: Rec; d: number } | null = null;
	for (const id of net.routeNodeIds) {
		const node = net.nodes.get(id)!;
		const d = dist(point, [node.lng, node.lat]);
		if (d <= max && (!best || d < best.d)) best = { node, d };
	}
	return best;
};

const triState = (value: unknown): boolean | 'unknown' => (value === true || value === false ? value : 'unknown');

export function addAccessPoints(net: Network): void {
	const { t } = net;
	const openState = net.rules.openBothWays ? 'open' : 'unknown';
	for (const record of net.sources.entrances) {
		const p = pointOf(record.geometry);
		if (!p) continue;
		const footprints = net.buildingsAtDoor(p);
		const interior = record.fields.interiorConnection === true;
		const nearest = nearestRouteNode(net, p, t.entranceNodeMeters);
		net.accessPoints.push({
			type: 'Feature',
			geometry: { type: 'Point', coordinates: p },
			properties: {
				id: net.recordId('entrance', record, true),
				buildingId: footprints[0]?.buildingId ?? null,
				buildingIds: footprints.map((f) => f.buildingId),
				buildingConfidence: footprints.length ? 'inferred' : 'unknown',
				floor: 'unknown',
				type: interior ? 'route-connection' : 'building-entrance',
				name: record.fields.name ?? (interior ? 'Accessible interior building-to-building connection' : 'Accessible exterior entrance'),
				accessible: triState(record.fields.accessible),
				poweredDoor: triState(record.fields.poweredDoor),
				interiorBuildingConnection: triState(record.fields.interiorConnection),
				requiresCard: 'unknown',
				openStatus: openState,
				[ROUTING_FORMAT.connectsToNetwork]: nearest ? true : 'unknown',
				connectedNodeId: nearest?.node.id,
				connectionConfidence: nearest ? 'inferred' : 'unknown',
				connectionDistanceMeters: nearest ? round(nearest.d, 2) : undefined,
				locationConfidence: 'official',
				site: record.fields.site,
				...record.provenance
			}
		});
	}
	for (const record of net.sources.routeConnections) {
		const p = pointOf(record.geometry);
		if (!p) continue;
		const footprints = net.footprintsNear(p, t.entranceBuildingMeters);
		const nearest = nearestRouteNode(net, p, t.entranceNodeMeters);
		const level = record.fields.level as string | undefined;
		net.accessPoints.push({
			type: 'Feature',
			geometry: { type: 'Point', coordinates: p },
			properties: {
				id: `${net.sourceOptions.routeConnections?.idPrefix ?? 'connection'}:${record.layer}:${record.objectId}`,
				buildingId: footprints[0]?.buildingId ?? null,
				buildingIds: footprints.map((f) => f.buildingId),
				buildingConfidence: footprints.length ? 'inferred' : 'unknown',
				floor: 'unknown',
				[ROUTING_FORMAT.networkLevel]: level,
				type: 'route-connection',
				name: record.fields.name ?? `Network connection${level ? ` (${level})` : ''}`,
				accessible: 'unknown',
				requiresCard: 'unknown',
				openStatus: openState,
				[ROUTING_FORMAT.connectsToNetwork]: 'unknown',
				connectedNodeId: nearest?.node.id,
				connectionConfidence: nearest ? 'inferred' : 'unknown',
				connectionDistanceMeters: nearest ? round(nearest.d, 2) : undefined,
				locationConfidence: 'approximate',
				needsManualReview: true,
				note: net.sourceOptions.routeConnections?.note ?? 'a level label of the source layer, not a floor code',
				...record.provenance
			}
		});
	}
	const reason = net.rules.openBothWays ? PROJECT_RULES.openBothWays : 'no status in the data';
	for (const connector of net.verticalConnectors) {
		net.routeStatus.push({ targetType: 'vertical-connector', targetId: connector.id, status: openState, reason, source: net.rules.openBothWays ? reason : 'none', updatedAt: net.convertedAt });
	}
	for (const point of net.accessPoints) {
		net.routeStatus.push({ targetType: 'access-point', targetId: point.properties!.id, status: openState, reason, source: net.rules.openBothWays ? reason : 'none', updatedAt: net.convertedAt });
	}
}

/** Segments from the display line layers. */
export function segmentsFrom(
	collections: Record<'routes' | 'differentLevel', { features: Feature[] }>,
	layerInfo: Record<'routes' | 'differentLevel', { layer: string; sourceName: string; url?: string; updatedAt?: string }>,
	fields: (feature: Feature) => { createdAt?: unknown; updatedAt?: unknown; environment?: unknown; siteBuildingFloor?: unknown }
): Segment[] {
	const out: Segment[] = [];
	for (const layer of ['routes', 'differentLevel'] as const) {
		for (const feature of collections[layer].features) {
			const p = feature.properties!;
			const extra = fields(feature);
			out.push({
				id: `${layer}:${p.featureId}`,
				layer,
				objectId: p.featureId,
				sourceLayer: layerInfo[layer].layer,
				sourceName: layerInfo[layer].sourceName,
				sourceUrl: layerInfo[layer].url,
				buildingId: String(p.buildingId),
				floor: String(p.floor),
				buildingName: (p.buildingName as string | undefined) ?? null,
				lines: linesOf(feature.geometry as never),
				createdAt: isoDate(extra.createdAt),
				updatedAt: isoDate(extra.updatedAt) ?? layerInfo[layer].updatedAt,
				environment: typeof extra.environment === 'string' ? extra.environment : undefined,
				siteBuildingFloor: extra.siteBuildingFloor === undefined || extra.siteBuildingFloor === null ? undefined : String(extra.siteBuildingFloor)
			});
		}
	}
	return out;
}

export { ringsOf };
