// The outdoor network (an OpenStreetMap snapshot or the user's own GeoJSON lines),
// building entrances that join it to the indoor network, and gaps between
// disconnected indoor parts.

import { ConfigError } from '../config/load.ts';
import { geometryToWgs84 } from '../geo/china.ts';
import { readMapFile } from '../formats/read.ts';
import { readFailure } from '../json-file.ts';
import { both } from '../text.ts';
import type { Feature, FeatureCollection } from 'geojson';
import { matchesWhere } from '../display/build.ts';
import { coordKey, dist, encodePolyline, latLngId, lineLength, linesOf, mPerDegLng, ringsOf, round, samples, type Coord } from './geometry.ts';
import type { Network, Rec } from './network.ts';
import { PROJECT_RULES, type OutdoorSpec } from './settings.ts';
import { ROUTING_FORMAT } from './format.ts';
import { isoDate } from './sources.ts';

/** OSM snapshot format consumed by the routing input adapter. */
export interface OsmSnapshot {
	source: string;
	license: string;
	endpoint?: string;
	/** [south, west, north, east] */
	bbox: [number, number, number, number];
	excludedHighway?: string[];
	osmBase?: string | null;
	retrievedAt?: string;
	nodes: Record<string, [number, number]>;
	ways: { id: number; nodes: number[]; tags: Record<string, string> }[];
	entrances: { id: number; entrance: string; wheelchair?: string; name?: string }[];
}

export interface OutdoorWays {
	kind: 'osm' | 'geojson';
	vertices: Map<string, Coord>;
	ways: { id: string; nodes: string[]; highway: string; name?: string }[];
	entrances: { id: string; point: Coord; entrance: string; wheelchair?: string; name?: string }[];
	/** Only positions inside this box are used: [south, west, north, east]. */
	bbox: [number, number, number, number] | null;
	meta: { source: string; license: string; endpoint?: string; excludedHighway?: string[]; osmBase?: string | null; retrievedAt?: string; bbox?: number[] };
}

const wayName = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * Street names of the ways in use, for the site's directions: way ids by name. Its own file,
 * since the library's formats have no place for names; the manifest does not list it.
 */
export function wayNames(outdoor: OutdoorWays, edges: Rec[]): { format: string; names: Record<string, string[]> } | null {
	const used = new Set(edges.map((edge) => String(edge.wayId)));
	const names: Record<string, string[]> = {};
	for (const { id, name } of outdoor.ways) if (name && used.has(id)) (names[name] ??= []).push(id);
	return Object.keys(names).length ? { format: 'campus-map-builder/way-names@1', names } : null;
}

export async function loadOutdoor(spec: OutdoorSpec | undefined): Promise<OutdoorWays | null> {
	if (!spec || spec.source === 'none') return null;
	const problem = (zh: string, en: string) => new ConfigError([both(`routing.outdoor.file：${spec.file}：${zh}`, `routing.outdoor.file: ${spec.file}: ${en}`)]);
	let data: any;
	try {
		data = await readMapFile(spec.file);
	} catch (error) {
		const reason = readFailure(error);
		throw problem(reason['zh-CN'], reason.en);
	}
	if (spec.source === 'osm-snapshot') {
		const osm = data as OsmSnapshot;
		if (!osm || typeof osm.nodes !== 'object' || !Array.isArray(osm.ways)) throw problem('不是 OSM 快照（要有 nodes 和 ways，由 fetch 生成）', 'not an OSM snapshot (nodes and ways, as fetch writes it)');
		return {
			kind: 'osm',
			vertices: new Map(Object.entries(osm.nodes).map(([id, c]) => [id, c as Coord])),
			ways: osm.ways.map((w) => ({ id: String(w.id), nodes: w.nodes.map(String), highway: w.tags?.highway ?? 'path', name: wayName(w.tags?.name) })),
			entrances: (osm.entrances ?? [])
				.filter((e) => osm.nodes[String(e.id)])
				.map((e) => ({ id: String(e.id), point: osm.nodes[String(e.id)] as Coord, entrance: e.entrance, wheelchair: e.wheelchair, name: e.name })),
			bbox: Array.isArray(osm.bbox) && osm.bbox.length === 4 ? osm.bbox : null,
			meta: {
				source: osm.source,
				license: osm.license,
				endpoint: osm.endpoint,
				bbox: osm.bbox,
				excludedHighway: osm.excludedHighway,
				osmBase: osm.osmBase ?? null,
				retrievedAt: isoDate(osm.retrievedAt)
			}
		};
	}
	// GeoJSON lines: vertices are positions; lines meet where they share a position.
	const fc = data as FeatureCollection;
	if (!fc || fc.type !== 'FeatureCollection') throw problem('不是 GeoJSON FeatureCollection', 'not a GeoJSON FeatureCollection');
	const vertices = new Map<string, Coord>();
	const idOf = new Map<string, string>();
	const vertex = (c: number[]): string => {
		const coord: Coord = [c[0]!, c[1]!];
		const key = coordKey(coord);
		let id = idOf.get(key);
		if (!id) {
			id = String(idOf.size + 1);
			idOf.set(key, id);
			vertices.set(id, coord);
		}
		return id;
	};
	const ways: OutdoorWays['ways'] = [];
	fc.features.forEach((feature: Feature, index) => {
		if (!matchesWhere((feature.properties ?? {}) as Record<string, unknown>, spec.where)) return;
		const geometry = spec.crs && feature.geometry ? geometryToWgs84(feature.geometry, spec.crs) : feature.geometry;
		if (spec.crs && feature.geometry && !geometry) {
			throw problem(`第 ${index + 1} 个要素不在 ${spec.crs} 适用的中国范围内，请核对 routing.outdoor.crs`, `feature ${index + 1} is outside the area of China that ${spec.crs} covers; check routing.outdoor.crs`);
		}
		linesOf(geometry as never).forEach((line, part) => {
			if (line.length < 2) return;
			const p = feature.properties ?? {};
			ways.push({ id: `${p.id ?? feature.id ?? index + 1}${part ? `-${part}` : ''}`, nodes: line.map(vertex), highway: String(p.highway ?? 'path'), name: wayName(p.name) });
		});
	});
	return {
		kind: 'geojson',
		vertices,
		ways,
		entrances: [],
		bbox: null,
		meta: { source: spec.name ?? 'outdoor paths (GeoJSON)', license: spec.license ?? 'see the data source' }
	};
}

// ---------------------------------------------------------------------------

interface EntranceCandidate {
	id: string;
	point: Coord;
	accessible: boolean | 'unknown';
	name: string;
	synthetic?: boolean;
	poweredDoor?: boolean | 'unknown';
	osmEntrance?: string;
	accessPointId?: string;
	provenance: Rec;
}

const EXCLUDED_ENTRANCE = new Set(['emergency', 'exit', 'staircase', 'no']);

export interface OutdoorResult {
	/** Compact outdoor-network.json (OSM), or null. */
	outdoorNetwork: Rec | null;
	/** Outdoor edges and nodes for edges/nodes.geojson (GeoJSON source). */
	inlineNodes: Rec[];
	inlineEdges: Rec[];
	outdoorNodeCount: number;
	outdoorEdges: Rec[];
	routingBuildings: Rec[];
}

/** Entrances, the outdoor network and the buildings table. */
export function connectOutdoor(net: Network, outdoor: OutdoorWays | null): OutdoorResult {
	const { t, e, rules } = net;
	const outdoorRule = rules.outdoorUnrestricted;
	const inside = ([lng, lat]: Coord) => !outdoor?.bbox || (lat >= outdoor.bbox[0] && lat <= outdoor.bbox[2] && lng >= outdoor.bbox[1] && lng <= outdoor.bbox[3]);
	const coordOf = (id: string) => outdoor!.vertices.get(id)!;

	// Graph vertices: way ends, positions shared by several ways, and entrance vertices.
	const useCount = new Map<string, number>();
	const vertexIds = new Set<string>();
	const grid = new Map<string, string[]>();
	const CELL = 0.0005;
	const cellKey = (lng: number, lat: number) => `${Math.floor(lng / CELL)},${Math.floor(lat / CELL)}`;
	if (outdoor) {
		for (const way of outdoor.ways) for (const id of way.nodes) useCount.set(id, (useCount.get(id) ?? 0) + 1);
		for (const way of outdoor.ways) {
			vertexIds.add(way.nodes[0]!);
			vertexIds.add(way.nodes.at(-1)!);
			for (const id of way.nodes) if (useCount.get(id)! > 1) vertexIds.add(id);
		}
		for (const id of useCount.keys()) {
			const c = outdoor.vertices.get(id);
			if (!c || !inside(c)) continue;
			const key = cellKey(c[0], c[1]);
			if (!grid.has(key)) grid.set(key, []);
			grid.get(key)!.push(id);
		}
	}
	const nearestWayVertex = (point: Coord, max: number): { id: string; d: number } | null => {
		if (!outdoor) return null;
		const [cx, cy] = [Math.floor(point[0] / CELL), Math.floor(point[1] / CELL)];
		const reachX = Math.ceil(max / (CELL * mPerDegLng(point[1]))) + 1;
		const reachY = Math.ceil(max / (CELL * 111_195)) + 1;
		let best: { id: string; d: number } | null = null;
		for (let dx = -reachX; dx <= reachX; dx += 1) {
			for (let dy = -reachY; dy <= reachY; dy += 1) {
				for (const id of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
					const d = dist(point, coordOf(id));
					if (d <= max && (!best || d < best.d)) best = { id, d };
				}
			}
		}
		return best;
	};

	// Entrance candidates: mapped entrances (not interior connections) and OSM entrances.
	const candidates: EntranceCandidate[] = [];
	for (const record of net.sources.entrances) {
		if (record.fields.interiorConnection === true) continue;
		const point = record.geometry.type === 'Point' ? (record.geometry.coordinates as Coord) : null;
		if (!point) continue;
		const accessible = record.fields.accessible;
		candidates.push({
			id: net.recordId('entrance:official', record),
			point,
			accessible: accessible === true || accessible === false ? accessible : 'unknown',
			accessPointId: net.recordId('entrance', record, true),
			name: (record.fields.name as string | undefined) ?? (accessible === true ? 'Accessible exterior entrance' : 'Entrance'),
			poweredDoor: record.fields.poweredDoor === true || record.fields.poweredDoor === false ? (record.fields.poweredDoor as boolean) : 'unknown',
			provenance: record.provenance
		});
	}
	for (const entrance of outdoor?.entrances ?? []) {
		if (EXCLUDED_ENTRANCE.has(entrance.entrance)) continue;
		if (candidates.some((c) => c.id.startsWith('entrance:official:') && dist(c.point, entrance.point) <= 2)) continue;
		candidates.push({
			id: `entrance:osm:${entrance.id}`,
			point: entrance.point,
			accessible: entrance.wheelchair === 'yes' ? true : entrance.wheelchair === 'no' ? false : 'unknown',
			name: entrance.name ?? `Entrance (${entrance.entrance})`,
			osmEntrance: entrance.entrance,
			provenance: {
				source: 'OpenStreetMap',
				sourceLayer: 'osm:entrance',
				sourceObjectId: Number(entrance.id),
				sourceUrl: `https://www.openstreetmap.org/node/${entrance.id}`,
				sourceUpdatedAt: outdoor?.meta.osmBase ?? undefined,
				convertedAt: net.convertedAt
			}
		});
	}

	const stats = { candidates: candidates.length, linked: 0, outdoorOnly: 0, noOutdoorWay: 0, synthetic: 0 };
	const floorLinks = (buildingId: string, point: Coord) => {
		const best = new Map<string, { node: Rec; d: number }>();
		for (const node of net.nodesByBuilding.get(buildingId) ?? []) {
			const d = dist(point, [node.lng, node.lat]);
			const key = node.floor ?? '';
			if (!best.has(key) || d < best.get(key)!.d) best.set(key, { node, d });
		}
		const sorted = [...best.values()].sort((a, b) => a.d - b.d);
		return rules.entranceAllFloors ? sorted : sorted.slice(0, 1);
	};
	const entranceBuildings = new Map<string, string | null>();
	const links: { candidate: EntranceCandidate; buildingId: string; buildingName?: string | null; outdoor: { id: string; d: number } | null; indoor: { node: Rec; d: number }[] }[] = [];
	for (const candidate of candidates) {
		// OpenStreetMap has its entrances on the outlines.
		const near = candidate.osmEntrance ? net.footprintsNear(candidate.point, t.entranceBuildingMeters) : net.buildingsAtDoor(candidate.point);
		const footprint = near.find((f) => net.nodesByBuilding.has(f.buildingId)) ?? near[0];
		if (!footprint) continue;
		const way = nearestWayVertex(candidate.point, t.entranceOutdoorMeters);
		if (outdoor && !way) {
			stats.noOutdoorWay += 1;
			continue;
		}
		const indoor = floorLinks(footprint.buildingId, candidate.point);
		if (!outdoor && !indoor.length) continue; // without outdoor ways an entrance only matters indoors
		if (way) vertexIds.add(way.id);
		entranceBuildings.set(footprint.buildingId, footprint.name ?? null);
		links.push({ candidate, buildingId: footprint.buildingId, buildingName: footprint.name, outdoor: way, indoor });
	}

	// Buildings without a mapped entrance (syntheticEntrances).
	const footprintsByBuilding = new Map<string, typeof net.sources.footprints>();
	for (const record of net.sources.footprints) {
		const id = String(record.fields.buildingId);
		if (!footprintsByBuilding.has(id)) footprintsByBuilding.set(id, []);
		footprintsByBuilding.get(id)!.push(record);
	}
	if (rules.syntheticEntrances && outdoor) {
		for (const buildingId of [...new Set([...footprintsByBuilding.keys(), ...net.nodesByBuilding.keys()])].sort()) {
			if (entranceBuildings.has(buildingId)) continue;
			const footprint = footprintsByBuilding.get(buildingId);
			const routeNodes = net.nodesByBuilding.get(buildingId) ?? [];
			const points: Coord[] = footprint
				? footprint.flatMap((f) => ringsOf(f.geometry as never).flatMap((polygon) => samples(polygon[0]!, 2)))
				: routeNodes.map((node) => [node.lng, node.lat] as Coord);
			let best: { point: Coord; outdoor: { id: string; d: number } } | null = null;
			for (const point of points) {
				const way = nearestWayVertex(point, t.syntheticEntranceOutdoorMeters);
				if (way && (!best || way.d < best.outdoor.d)) best = { point, outdoor: way };
			}
			if (!best) {
				stats.noOutdoorWay += 1;
				continue;
			}
			const record = footprint?.[0];
			const name =
				(record?.fields.buildingName as string | undefined) ??
				net.segments.find((s) => s.buildingId === buildingId && s.buildingName)?.buildingName ??
				buildingId.replace(/^name:/, '');
			stats.synthetic += 1;
			vertexIds.add(best.outdoor.id);
			entranceBuildings.set(buildingId, name);
			links.push({
				candidate: {
					id: `entrance:building:${buildingId}`,
					point: best.point,
					accessible: 'unknown',
					name: 'Building (no mapped entrance)',
					synthetic: true,
					provenance: {
						source: PROJECT_RULES.syntheticEntrances,
						sourceLayer: record ? record.layer : 'derived',
						sourceObjectId: record?.objectId ?? buildingId,
						sourceUrl: record?.provenance.sourceUrl,
						convertedAt: net.convertedAt
					}
				},
				buildingId,
				buildingName: name,
				outdoor: best.outdoor,
				indoor: floorLinks(buildingId, best.point)
			});
		}
	}

	// Cut the ways at the graph vertices.
	const outdoorEdges: Rec[] = [];
	const outdoorNodeIds = new Set<string>();
	const outdoorKeys = new Set<string>();
	const nodeIdOf = (id: string) => (outdoor!.kind === 'osm' ? `osm:${id}` : `outdoor:${id}`);
	const outdoorNode = (id: string): string => {
		const nodeId = nodeIdOf(id);
		if (!outdoorNodeIds.has(nodeId)) {
			const [lng, lat] = coordOf(id);
			outdoorNodeIds.add(nodeId);
			net.usedNodeIds.add(nodeId);
			net.nodes.set(nodeId, { id: nodeId, type: 'outdoor', lat, lng, sourceObjectId: outdoor!.kind === 'osm' ? Number(id) : id });
		}
		return nodeId;
	};
	const status = outdoorRule
		? { direction: 'both', bidirectional: true, status: 'open', statusSource: PROJECT_RULES.outdoorUnrestricted, temporarilyClosed: false }
		: { direction: 'unknown', status: 'unknown', temporarilyClosed: false };
	for (const way of outdoor?.ways ?? []) {
		const runs: string[][] = [];
		let run: string[] = [];
		for (const id of way.nodes) {
			const c = outdoor!.vertices.get(id);
			if (c && inside(c)) run.push(id);
			else {
				if (run.length >= 2) runs.push(run);
				run = [];
			}
		}
		if (run.length >= 2) runs.push(run);
		const pieces: string[][] = [];
		for (const ids of runs) {
			let current = [ids[0]!];
			for (let i = 1; i < ids.length; i += 1) {
				current.push(ids[i]!);
				if (vertexIds.has(ids[i]!) && i < ids.length - 1) {
					pieces.push(current);
					current = [ids[i]!];
				}
			}
			pieces.push(current);
		}
		// A closed piece (ring) is cut in the middle so no edge starts and ends at one node.
		const split = pieces.flatMap((piece) => {
			if (piece[0] !== piece.at(-1)) return [piece];
			if (piece.length < 4) return [];
			const mid = Math.floor(piece.length / 2);
			vertexIds.add(piece[mid]!);
			return [piece.slice(0, mid + 1), piece.slice(mid)];
		});
		split.forEach((piece, k) => {
			if (piece[0] === piece.at(-1)) return;
			const coords = piece.map(coordOf);
			const lengthMeters = round(lineLength(coords), 2);
			const from = outdoorNode(piece[0]!);
			const to = outdoorNode(piece.at(-1)!);
			const key = `${[from, to].sort().join('|')}|${lengthMeters.toFixed(1)}`;
			if (outdoorKeys.has(key)) return; // the same connection drawn twice
			outdoorKeys.add(key);
			const steps = way.highway === 'steps';
			outdoorEdges.push({
				id: `edge:${outdoor!.kind === 'osm' ? 'osm' : 'outdoor'}:${way.id}/${k}`,
				wayId: way.id,
				piece: k,
				from,
				to,
				geometry: { type: 'LineString', coordinates: coords.map(([x, y]) => [round(x, 7), round(y, 7)]) },
				lengthMeters,
				highway: way.highway,
				accessible: steps ? false : outdoor!.kind === 'osm' ? true : 'unknown',
				estimatedSeconds: round(lengthMeters / (steps ? e.stairsMetersPerSecond : e.walkingMetersPerSecond), 1),
				sourceObjectId: outdoor!.kind === 'osm' ? Number(way.id) : way.id
			});
		});
	}

	// Entrance nodes and their links.
	const buildingsWithEntrance = new Set<string>();
	for (const { candidate, buildingId, buildingName, outdoor: way, indoor } of links) {
		if (!net.nodes.has(candidate.id)) {
			net.usedNodeIds.add(candidate.id);
			net.nodes.set(candidate.id, {
				id: candidate.id,
				type: 'entrance',
				lat: candidate.point[1],
				lng: candidate.point[0],
				buildingId,
				buildingName: buildingName ?? undefined,
				[ROUTING_FORMAT.onNetwork]: indoor.length > 0,
				name: candidate.name,
				synthetic: candidate.synthetic,
				accessible: candidate.accessible,
				poweredDoor: candidate.poweredDoor,
				osmEntrance: candidate.osmEntrance,
				accessPointId: candidate.accessPointId,
				requiresCard: rules.entranceAllFloors ? false : 'unknown',
				status: rules.openBothWays ? 'open' : 'unknown',
				statusSource: rules.entranceAllFloors ? PROJECT_RULES.entranceAllFloors : undefined,
				...candidate.provenance
			});
		}
		if (indoor.length) {
			buildingsWithEntrance.add(buildingId);
			if (!candidate.synthetic) stats.linked += 1;
		} else if (!candidate.synthetic) {
			stats.outdoorOnly += 1;
		}
		if (way) {
			const outdoorId = outdoorNode(way.id);
			net.connectorEdge(`edge:entrance:${candidate.id}/outdoor`, candidate.id, outdoorId, {
				mode: 'outdoor-connection',
				connectionConfidence: 'inferred',
				connectionMethod: candidate.synthetic
					? `${PROJECT_RULES.syntheticEntrances} (${round(way.d, 1)} m to the nearest outdoor way vertex)`
					: `entrance joined to the nearest outdoor way vertex (${round(way.d, 1)} m)`,
				schematicGeometry: true,
				accessible: outdoorRule ? true : 'unknown',
				requiresCard: outdoorRule ? false : 'unknown',
				...status,
				environment: 'outdoor',
				estimatedSeconds: round(way.d / e.walkingMetersPerSecond, 1),
				source: `derived: entrance to ${outdoor!.kind === 'osm' ? 'OpenStreetMap way' : 'outdoor path'}`,
				sourceLayer: 'derived',
				sourceObjectId: `${candidate.provenance.sourceObjectId}|${way.id}`
			});
		}
		// The floor of an entrance is not in the data: its nearest floor is the entrance
		// level; other floors add an estimated floor change inside the building.
		indoor.forEach(({ node, d }, index) => {
			const floorChange = index === 0 ? 0 : e.entranceFloorChangeSeconds;
			net.connectorEdge(`edge:entrance:${candidate.id}/indoor:${node.floor ?? 'none'}`, candidate.id, node.id, {
				buildingId,
				mode: 'entrance-connection',
				connectionConfidence: 'inferred',
				connectionMethod: rules.entranceAllFloors
					? `${PROJECT_RULES.entranceAllFloors}: joined to the nearest route node of floor ${node.floor ?? '?'} of ${buildingId} (${round(d, 1)} m)`
					: `joined to the nearest route node of ${buildingId} (${round(d, 1)} m); the floor of the entrance is not in the data`,
				schematicGeometry: true,
				sameBuilding: true,
				accessible: candidate.accessible === false ? false : 'unknown',
				requiresCard: rules.entranceAllFloors ? false : 'unknown',
				...net.openStatus(PROJECT_RULES.entranceAllFloors),
				environment: 'mixed',
				environmentConfidence: 'inferred',
				estimatedSeconds: round(d / e.walkingMetersPerSecond + floorChange, 1),
				entranceLevel: index === 0,
				needsManualReview: rules.entranceAllFloors ? undefined : true,
				source: candidate.synthetic ? PROJECT_RULES.syntheticEntrances : `derived: entrance to ${net.networkName} (project rule)`,
				sourceLayer: 'derived',
				sourceObjectId: `${candidate.provenance.sourceObjectId}|${node.id}`
			});
		});
	}
	for (const point of net.accessPoints) {
		const node = [...net.nodes.values()].find((n) => n.type === 'entrance' && n.accessPointId === point.properties!.id);
		if (node) point.properties!.graphNodeId = node.id;
	}
	const without = [...net.nodesByBuilding.keys()].filter((id) => !buildingsWithEntrance.has(id)).sort();
	if (without.length) {
		net.reviewItems.push({
			kind: 'building-without-entrance',
			buildings: without,
			reason: 'no entrance, and no outdoor way within the synthetic-entrance distance, so their indoor network has no link to outdoor ways'
		});
	}
	Object.assign(net.counts, {
		entranceCandidates: stats.candidates,
		entrancesLinked: stats.linked,
		entrancesWithoutOutdoorWay: stats.noOutdoorWay,
		entrancesOutdoorOnly: stats.outdoorOnly,
		entrancesSynthetic: stats.synthetic,
		[ROUTING_FORMAT.networkBuildingsWithEntrance]: buildingsWithEntrance.size
	});

	// Output forms of the outdoor network.
	let outdoorNetwork: Rec | null = null;
	const inlineNodes: Rec[] = [];
	const inlineEdges: Rec[] = [];
	if (outdoor?.kind === 'osm') {
		const provenance = { source: 'OpenStreetMap (© OpenStreetMap contributors, ODbL)', sourceUpdatedAt: outdoor.meta.osmBase ?? undefined, convertedAt: net.convertedAt };
		const highways = [...new Set(outdoorEdges.map((edge) => edge.highway as string))].sort();
		outdoorNetwork = {
			format: ROUTING_FORMAT.outdoorNetwork,
			columns: ['wayId', 'piece', 'fromOsmNodeId', 'toOsmNodeId', 'highwayIndex', 'lengthCentimetres', 'polyline6'],
			highways,
			speeds: { walkingMetersPerSecond: e.walkingMetersPerSecond, stairsMetersPerSecond: e.stairsMetersPerSecond },
			nodeDefaults: { type: 'outdoor', sourceLayer: 'osm:node', ...provenance },
			edgeDefaults: {
				mode: 'outdoor',
				connectionConfidence: 'inferred',
				connectionMethod: 'OpenStreetMap way; joined to other ways only at shared OSM nodes',
				crossFloor: false,
				requiresCard: outdoorRule ? false : 'unknown',
				...status,
				environment: 'outdoor',
				sourceLayer: 'osm:highway',
				...provenance
			},
			edges: outdoorEdges.map((edge) => [
				Number(edge.wayId),
				edge.piece,
				Number(String(edge.from).slice(4)),
				Number(String(edge.to).slice(4)),
				highways.indexOf(edge.highway),
				Math.round(edge.lengthMeters * 100),
				encodePolyline(edge.geometry.coordinates)
			])
		};
	} else if (outdoor) {
		for (const id of outdoorNodeIds) {
			const node = net.nodes.get(id)!;
			Object.assign(node, { sourceLayer: 'outdoor', source: outdoor.meta.source, convertedAt: net.convertedAt });
			inlineNodes.push(node);
		}
		for (const edge of outdoorEdges) {
			const { wayId, piece, highway, ...rest } = edge;
			inlineEdges.push({
				...rest,
				mode: 'outdoor',
				highway,
				connectionConfidence: 'inferred',
				connectionMethod: 'outdoor path; joined to other paths only at shared positions',
				crossFloor: false,
				requiresCard: outdoorRule ? false : 'unknown',
				...status,
				environment: 'outdoor',
				source: outdoor.meta.source,
				sourceLayer: 'outdoor',
				convertedAt: net.convertedAt
			});
		}
	}

	// Buildings a route can start or end at.
	const segmentName = new Map(net.segments.filter((s) => s.buildingName).map((s) => [s.buildingId, s.buildingName!]));
	const entranceNodesOf = new Map<string, string[]>();
	for (const node of net.nodes.values()) {
		if (node.type !== 'entrance') continue;
		if (!entranceNodesOf.has(node.buildingId)) entranceNodesOf.set(node.buildingId, []);
		entranceNodesOf.get(node.buildingId)!.push(node.id);
	}
	const routingBuildings = [...new Set([...net.nodesByBuilding.keys(), ...entranceBuildings.keys()])].sort().map((id) => {
		const record = footprintsByBuilding.get(id)?.[0];
		const ring: Coord[] = record
			? (ringsOf(record.geometry as never)[0]?.[0] ?? [])
			: (net.nodesByBuilding.get(id) ?? []).map((n) => [n.lng, n.lat] as Coord);
		const xs = ring.map((c) => c[0]);
		const ys = ring.map((c) => c[1]);
		return {
			id,
			name: entranceBuildings.get(id) ?? (record?.fields.buildingName as string | undefined) ?? segmentName.get(id) ?? id.replace(/^name:/, ''),
			site: /^\d\d-/.test(id) ? id.slice(0, 2) : null,
			[ROUTING_FORMAT.onNetwork]: net.nodesByBuilding.has(id),
			labelPoint: xs.length ? [round((Math.min(...xs) + Math.max(...xs)) / 2, 6), round((Math.min(...ys) + Math.max(...ys)) / 2, 6)] : null,
			entranceNodeIds: entranceNodesOf.get(id) ?? [],
			source: record ? record.provenance.source : net.segments[0]?.sourceName,
			sourceLayer: record ? record.layer : net.segments[0]?.sourceLayer,
			sourceObjectId: record?.objectId ?? id,
			convertedAt: net.convertedAt
		};
	});
	return { outdoorNetwork, inlineNodes, inlineEdges, outdoorNodeCount: outdoorNodeIds.size, outdoorEdges, routingBuildings };
}


// ---------------------------------------------------------------------------
// Gaps between disconnected indoor parts (joinGaps).

export function joinGaps(net: Network, outdoorEdges: Rec[]): void {
	const parent = new Map<string, string>();
	const find = (id: string): string => {
		if (!parent.has(id)) parent.set(id, id);
		while (parent.get(id) !== id) {
			parent.set(id, parent.get(parent.get(id)!)!);
			id = parent.get(id)!;
		}
		return id;
	};
	const union = (a: string, b: string) => parent.set(find(a), find(b));
	// Gaps are looked for in the indoor network only.
	const isIndoor = (edge: Rec) => edge.mode !== 'outdoor-connection' && edge.mode !== 'outdoor';
	for (const edge of net.edges) if (isIndoor(edge)) union(edge.from, edge.to);
	const list = net.routeNodeIds.map((id) => net.nodes.get(id)!);
	const candidates = new Map<string, Rec>();
	for (let i = 0; i < list.length; i += 1) {
		for (let j = i + 1; j < list.length; j += 1) {
			const a = list[i]!;
			const b = list[j]!;
			const ca = find(a.id);
			const cb = find(b.id);
			if (ca === cb) continue;
			const d = dist([a.lng, a.lat], [b.lng, b.lat]);
			if (d > net.t.gapCandidateMeters) continue;
			const key = [ca, cb].sort().join('|');
			const current = candidates.get(key);
			if (!current || d < current.distanceMeters) {
				candidates.set(key, {
					kind: 'connection-candidate',
					between: [a.id, b.id],
					floors: [a.floor, b.floor],
					buildings: [a.buildingId, b.buildingId],
					distanceMeters: round(d, 2),
					reason: net.rules.joinGaps
						? 'line ends of two disconnected parts of the network lie close together but do not share a vertex; joined by project rule'
						: 'line ends of two disconnected parts of the network lie close together but do not share a vertex; not joined (joinGaps is off)'
				});
			}
		}
	}
	let joined = 0;
	for (const gap of [...candidates.values()].sort((x, y) => x.distanceMeters - y.distanceMeters)) {
		const [a, b] = (gap.between as string[]).map((id) => net.nodes.get(id)!) as [Rec, Rec];
		if (!net.rules.joinGaps) {
			net.reviewItems.push(gap as never);
			continue;
		}
		if (find(a.id) === find(b.id)) continue;
		if (a.floor !== b.floor && !net.rules.walkFloorCodeChanges) {
			// Joining across a floor-code change is walking it as connected: not without that rule.
			net.reviewItems.push({ ...(gap as Rec), kind: String(gap.kind), reason: 'line ends of two disconnected parts lie close together, on different floor codes; not joined (walkFloorCodeChanges is off)' });
			continue;
		}
		const sameBuilding = a.buildingId === b.buildingId;
		const gapEdge = (id: string, from: string, to: string, props: Rec) =>
			net.connectorEdge(id, from, to, {
				connectionConfidence: 'inferred',
				connectionMethod: `${PROJECT_RULES.joinGaps} (${gap.distanceMeters} m apart)`,
				schematicGeometry: true,
				accessible: 'unknown',
				requiresCard: 'unknown',
				...net.openStatus(),
				environment: 'indoor',
				estimatedSeconds: round(gap.distanceMeters / 2 / net.e.walkingMetersPerSecond, 1),
				source: PROJECT_RULES.joinGaps,
				sourceLayer: 'derived',
				sourceObjectId: `${a.id}|${b.id}`,
				...props
			});
		if (a.floor === b.floor) {
			gapEdge(`edge:gap:${a.id}/${b.id}`, a.id, b.id, {
				buildingId: sameBuilding ? a.buildingId : undefined,
				mode: sameBuilding ? 'hallway' : 'building-connection',
				floor: a.floor,
				sameBuilding: sameBuilding || undefined,
				estimatedSeconds: round(gap.distanceMeters / net.e.walkingMetersPerSecond, 1)
			});
		} else {
			const coord: Coord = [(a.lng + b.lng) / 2, (a.lat + b.lat) / 2];
			const via = `transition:gap:${latLngId(coord)}`;
			net.usedNodeIds.add(via);
			net.nodes.set(via, {
				id: via,
				type: 'floor-transition',
				lat: coord[1],
				lng: coord[0],
				buildingId: sameBuilding ? a.buildingId : undefined,
				transitionKind: 'unknown',
				source: `${PROJECT_RULES.joinGaps}; floor codes differ (${a.floor} / ${b.floor})`,
				sourceLayer: 'derived',
				convertedAt: net.convertedAt
			});
			for (const end of [a, b]) {
				gapEdge(`edge:gap:${via}/${end.id}`, end.id, via, {
					buildingId: end.buildingId,
					mode: 'floor-transition',
					transition: { type: 'unknown', viaNodeId: via }
				});
			}
		}
		union(a.id, b.id);
		joined += 1;
	}
	const indoorComponents = new Set(list.map((node) => find(node.id))).size;
	for (const edge of [...net.edges.filter((edge) => !isIndoor(edge)), ...outdoorEdges]) union(edge.from, edge.to);
	Object.assign(net.counts, {
		networkComponents: new Set(list.map((node) => find(node.id))).size,
		connectionCandidates: candidates.size,
		joinedGaps: joined,
		indoorNetworkComponents: indoorComponents
	});
}
