import type { ExpressionInput } from '../mapping/expression.ts';
import type { RoutingConfig } from '../routing/settings.ts';
import type { FetchConfig } from '../fetch/run.ts';
import type { SourceCrs } from '../geo/china.ts';

/** The four display layers consumed by a campus map application. */
export const LAYERS = ['buildings', 'hallways', 'routes', 'differentLevel'] as const;
export type LayerName = (typeof LAYERS)[number];

/** Output file of each layer. */
export const LAYER_FILES: Record<LayerName, string> = {
	buildings: 'buildings.geojson',
	hallways: 'hallways.geojson',
	routes: 'routes.geojson',
	differentLevel: 'different-level.geojson'
};

export const LINE_LAYERS: ReadonlySet<LayerName> = new Set(['routes', 'differentLevel']);

/** Target properties a mapping can fill. */
export const TARGET_FIELDS = ['buildingId', 'floor', 'buildingName', 'featureId', 'floorName', 'floorOrder'] as const;
export type TargetField = (typeof TARGET_FIELDS)[number];
export type FieldMap = Partial<Record<TargetField, ExpressionInput>>;

export type Scalar = string | number | boolean | null;

export interface InputSpec {
	/** GeoJSON file, relative to the config file (after `${VAR}` substitution). */
	file: string;
	/** Keep only features whose properties equal these values (an array means any of them). */
	where?: Record<string, Scalar | Scalar[]>;
	/** The file's coordinates are shifted: convert them to WGS 84 (default: they are WGS 84). */
	crs?: SourceCrs;
	/** Provenance written to the routing data: layer name (default: file name), source text, URL, title. */
	layer?: string;
	sourceName?: string;
	url?: string;
	title?: string;
}

export interface FloorEntry {
	name?: string;
	order?: number;
}

export interface FloorTable {
	/** For codes not listed below: `name` may use `{code}` and, for numeric codes, `{n}`. */
	default?: { name?: string; numericOnly?: boolean };
	codes?: Record<string, FloorEntry>;
	byBuilding?: Record<string, Record<string, FloorEntry>>;
}

export type LookupSpec =
	| { file: string; key?: string; value?: string }
	| { values: Record<string, Scalar> };

export interface Bounds {
	south: number;
	west: number;
	north: number;
	east: number;
}

export interface BuilderConfig {
	$schema?: string;
	/** Built-in preset merged under this file, for example `umn`. */
	preset?: string | null;
	/** Values for `${NAME}` in file paths; `--var NAME=value` overrides them. */
	vars?: Record<string, string>;
	network: { name: string };
	/** `auto`: the data's extent plus `boundsMarginMeters`. */
	bounds?: 'auto' | Bounds;
	boundsMarginMeters?: number;
	inputs: Partial<Record<LayerName, InputSpec[]>>;
	fields?: FieldMap;
	layers?: Partial<Record<LayerName, { fields?: FieldMap }>>;
	floors?: FloorTable;
	lookups?: Record<string, LookupSpec>;
	/** Keep the source properties next to the mapped ones (default true). */
	keepSourceProperties?: boolean;
	normalize?: {
		/** Drop repeated consecutive positions in lines and rings (default true). */
		dropDuplicatePoints?: boolean;
		/** Swap [lat, lng] to [lng, lat] when a layer is clearly the wrong way round (default false). */
		fixAxisOrder?: boolean;
	};
	routing?: RoutingConfig;
	/** Sources the `fetch` command downloads. */
	fetch?: FetchConfig;
	site?: SiteSettings;
	output?: { dir?: string };
}

export type Localized = string | Record<string, string>;

export interface SiteSettings {
	title?: Localized;
	networkName?: string;
	defaultLocale?: 'zh-CN' | 'en';
	labels?: Record<string, Record<string, unknown>>;
	theme?: Record<string, unknown>;
	tiles?: { url?: string; attribution?: string; maxNativeZoom?: number };
	bounds?: 'auto' | Bounds | null;
	center?: 'auto' | [number, number];
	initialZoom?: number;
	minZoom?: number;
	maxZoom?: number;
	controls?: Partial<Record<'legend' | 'zoom' | 'modeToggle' | 'modeBadge', boolean>>;
	/** Show the network layer when the page opens (default true). */
	startInNetworkMode?: boolean;
	/** Version of the routing/display runtime the site installs. */
	libraryVersion?: string;
}
