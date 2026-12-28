// Routing settings: project rules, thresholds, estimates and source layers.

import type { ExpressionInput } from '../mapping/expression.ts';
import type { InputSpec } from '../config/types.ts';

/**
 * The eight project rules, in the order of the library's `manifest.projectRules`. When a
 * switch is on, its text is written to the manifest word for word.
 */
export const PROJECT_RULES = {
	openBothWays: 'project rule: every connection is open in both directions (no live status is used)',
	entranceAllFloors: 'project rule: an entrance leads to every floor of its building, in and out, with no card or door checks',
	walkFloorCodeChanges: 'project rule: floor-code changes are walked as connected',
	joinGaps: 'project rule: line ends closer than the gap threshold are joined',
	verticalAllFloors: 'project rule: elevators and stairs serve every floor of their building',
	syntheticEntrances: 'project rule: building without a mapped entrance, entered where its footprint is closest to an outdoor way',
	outdoorUnrestricted: 'project rule: outdoor ways have no restrictions (anyone may walk them)',
	unknownAccessibilityAllowed:
		'project rule: accessibility that is unknown counts as accessible by default (planner option allowUnknownAccessibility)'
} as const;
export type ProjectRule = keyof typeof PROJECT_RULES;
export const PROJECT_RULE_NAMES = Object.keys(PROJECT_RULES) as ProjectRule[];

/** Matching thresholds in metres. Every association made with them is 'inferred'. */
export const DEFAULT_THRESHOLDS = {
	elevatorAttachMeters: 3,
	floorNameChangeMeters: 5,
	nonAdaMeters: 2,
	accessibleElevatorMatchMeters: 6,
	elevatorClusterMeters: 4,
	entranceNodeMeters: 5,
	entranceBuildingMeters: 3,
	/** Doors marked by hand on aerial photos are often some metres off: one further out than that still belongs to a building, if no other is about as close. */
	entranceNearestMeters: 15,
	accessibleConnectionMeters: 4,
	stairClusterMeters: 2,
	stairRouteMeters: 10,
	/** Share of a segment inside a closure area from which it counts as closed. */
	closureFullFraction: 0.5,
	/** Disconnected parts closer than this are joined (joinGaps). */
	gapCandidateMeters: 5,
	/** How far an entrance may be from the outdoor way vertex it is joined to. */
	entranceOutdoorMeters: 40,
	/** How far a building without an entrance may be from the outdoor way it is joined to. */
	syntheticEntranceOutdoorMeters: 200,
	/** How far an elevator or stairs may be from the floor node it is joined to (verticalAllFloors). */
	verticalFloorLinkMeters: 100,
	wayfindingAttachMeters: 3,
	infoLabelMeters: 10
};
export type Thresholds = typeof DEFAULT_THRESHOLDS;

/** Time estimates. None of these are official figures. */
export const DEFAULT_ESTIMATES = {
	walkingMetersPerSecond: 1.2,
	stairsMetersPerSecond: 0.6,
	stairsFixedSeconds: 30,
	elevatorFixedSeconds: 45,
	floorTransitionSeconds: 5,
	sameBuildingFloorChangeSeconds: 60,
	entranceFloorChangeSeconds: 120,
	buildingConnectionSeconds: 0
};
export type Estimates = typeof DEFAULT_ESTIMATES;

/** Source layers the routing build can use, and the fields each one maps. */
export const SOURCE_FIELDS = {
	/** Elevator points on the network, drawn per floor. */
	elevators: { required: ['buildingId', 'floor'], optional: ['updatedAt'] },
	/** Elevators known to be accessible: mark nearby network elevators; the rest are listed by location. */
	accessibleElevators: { required: [], optional: ['device', 'site', 'updatedAt'] },
	/** Points where the floor code changes without vertical movement. */
	floorNameChanges: { required: [], optional: ['name', 'updatedAt'] },
	/** Points marking a connection that is not accessible. */
	notAccessible: { required: [], optional: ['updatedAt'] },
	/** Stair linework or points on one floor. */
	stairs: { required: ['buildingId', 'floor'], optional: ['updatedAt'] },
	/** Building entrances (points). */
	entrances: { required: [], optional: ['accessible', 'poweredDoor', 'interiorConnection', 'name', 'site', 'updatedAt'] },
	/** Other points where people join the network (listed as access points). */
	routeConnections: { required: [], optional: ['name', 'level', 'updatedAt'] },
	/** Building outlines (one per building, any floor). */
	footprints: { required: ['buildingId'], optional: ['buildingName', 'buildingType', 'updatedAt'] },
	/** Areas marked as closed; kept as notes when openBothWays is on. */
	closures: { required: [], optional: ['label', 'text'] },
	/** Notes shown at nearby elevators and floor transitions. */
	infoLabels: { required: ['text'], optional: [] },
	/** Wayfinding signs. */
	wayfinding: { required: [], optional: ['name', 'description', 'updatedAt'] },
	/** Lines saying what a part of the network is: `type` as the data says it, `structure` tunnel, skyway or ramp. */
	structures: { required: ['type'], optional: ['structure'] }
} as const;
export type SourceKind = keyof typeof SOURCE_FIELDS;
export const SOURCE_KINDS = Object.keys(SOURCE_FIELDS) as SourceKind[];

export interface RoutingInputSpec extends InputSpec {
	/** Layer name in ids and provenance (default: the file name without extension). */
	layer?: string;
	/** `source` text on records (default: the layer name). */
	sourceName?: string;
	url?: string;
	title?: string;
	/** When the source data was last edited (ISO date). */
	updatedAt?: string;
}

export interface SourceSpec {
	inputs: RoutingInputSpec[];
	fields?: Record<string, ExpressionInput>;
	/** Id of a feature in its layer (default: OBJECTID, else the position in the file, from 1). */
	objectId?: ExpressionInput;
	/** How notes name this source, e.g. "the official web map" (closures), "accessibility map" (accessibleElevators). */
	noteName?: string;
	/** routeConnections: first part of the access point ids (default "connection"). */
	idPrefix?: string;
	/** routeConnections: note written on every access point of this source. */
	note?: string;
}

export type OutdoorSpec =
	| { source: 'none' }
	| { source: 'osm-snapshot'; file: string }
	| { source: 'geojson'; file: string; where?: InputSpec['where']; crs?: InputSpec['crs']; name?: string; license?: string };

export interface RoutingConfig {
	sources?: Partial<Record<SourceKind, SourceSpec>>;
	/** Fields read from the display line features (routes, differentLevel). */
	segments?: { fields?: Partial<Record<'createdAt' | 'updatedAt' | 'environment' | 'siteBuildingFloor', ExpressionInput>> };
	/** Building types (footprints.buildingType) whose segments get this environment, e.g. { "Parking Structure": "unknown" }. */
	environmentByBuildingType?: Record<string, 'indoor' | 'outdoor' | 'mixed' | 'unknown'>;
	/** Longitude degrees to metres: at the local latitude (default) or at one fixed latitude. */
	projection?: { referenceLatitude?: number | null };
	outdoor?: OutdoorSpec;
	projectRules?: Partial<Record<ProjectRule, boolean>>;
	/** Join disconnected parts inside one building (default true). Not written to the manifest. */
	sameBuildingConnected?: boolean;
	/** Join line ends closer than this (0 = off, the default). Joins are 'inferred'. */
	snapEndpointsMeters?: number;
	thresholdsMeters?: Partial<Thresholds>;
	estimates?: Partial<Estimates>;
	manifest?: {
		sourceName?: string;
		coverage?: string[];
		staleAfterSeconds?: number;
		staleNote?: string;
	};
}

export interface RoutingSettings {
	rules: Record<ProjectRule, boolean>;
	sameBuildingConnected: boolean;
	snapEndpointsMeters: number;
	thresholds: Thresholds;
	estimates: Estimates;
}

export function routingSettings(config: RoutingConfig | undefined): RoutingSettings {
	const rules = Object.fromEntries(PROJECT_RULE_NAMES.map((name) => [name, config?.projectRules?.[name] ?? true])) as Record<ProjectRule, boolean>;
	return {
		rules,
		sameBuildingConnected: config?.sameBuildingConnected ?? true,
		snapEndpointsMeters: config?.snapEndpointsMeters ?? 0,
		thresholds: { ...DEFAULT_THRESHOLDS, ...config?.thresholdsMeters },
		estimates: { ...DEFAULT_ESTIMATES, ...config?.estimates }
	};
}

/** Texts for `manifest.projectRules`: the rules that are on, in the library's order. */
export function manifestRules(settings: RoutingSettings): string[] {
	return PROJECT_RULE_NAMES.filter((name) => settings.rules[name]).map((name) => PROJECT_RULES[name]);
}
