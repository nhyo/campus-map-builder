// `fetch`: downloads the sources listed in the config's `fetch` section into one folder,
// in the layout of umn-campus-map's data/sources:
//   <out>/arcgis/<name>.geojson  ArcGIS layers and web map sketches, as returned
//   <out>/arcgis/index.json      what was fetched: URL, filter, count, fields, edit dates
//   <out>/osm/ways.json          OpenStreetMap ways and entrances
//   <out>/osm/buildings.geojson  OpenStreetMap building outlines (overpass.buildings)
//   <out>/osm/places.geojson     named places around them (overpass.places)
// Nothing is interpreted. A source that fails keeps its old file and its old entry in
// index.json, and so do the sources left out with `only`.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fetchArcgisLayer, type ArcgisLayerSpec } from './arcgis.ts';
import type { HttpOptions } from './http.ts';
import { fetchOsmBuildings } from './osm-buildings.ts';
import { fetchOsmPlaces } from './osm-places.ts';
import { fetchOverpass, resolveArea, type OverpassSpec, type ResolvedArea } from './overpass.ts';
import { fetchWebMapSketches, type WebMapSketchSpec } from './webmap.ts';

export interface FetchConfig {
	arcgis?: {
		baseUrl: string;
		layers: ArcgisLayerSpec[];
		/** Extra keys written at the top of index.json (for example the web map's page). */
		index?: Record<string, string>;
	};
	webMapSketches?: WebMapSketchSpec[];
	overpass?: OverpassSpec & { name?: string };
}

export interface ArcgisIndex {
	retrievedAt: string;
	organization?: string;
	layers: (Record<string, unknown> & { name: string })[];
	[key: string]: unknown;
}

export const OSM_NAME = 'osm';

/** Source names of the OpenStreetMap downloads: the ways, and buildings and places if wanted. */
export function osmNames(overpass: NonNullable<FetchConfig['overpass']>): { ways: string; buildings: string | null; places: string | null } {
	const ways = overpass.name ?? OSM_NAME;
	return { ways, buildings: overpass.buildings ? `${ways}-buildings` : null, places: overpass.places ? `${ways}-places` : null };
}

/** Every source name the config lists, in order. */
export function sourceNames(config: FetchConfig): string[] {
	return [
		...(config.arcgis?.layers ?? []).map((l) => l.name),
		...(config.webMapSketches ?? []).map((s) => s.name),
		...(config.overpass ? Object.values(osmNames(config.overpass)).filter((name) => name !== null) : [])
	];
}

export interface FetchProgress {
	start(name: string): void;
	done(name: string, count: number, detail?: string): void;
	retry(name: string, info: { attempt: number; waitMs: number; reason: string }): void;
}

export interface FetchResult {
	fetched: { name: string; file: string; count: number }[];
	failed: { name: string; error: string }[];
	indexPath: string | null;
}

/** Writes through a temporary file so a failed download never leaves half a file. */
async function writeAtomic(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.part`;
	await writeFile(temp, text);
	await rename(temp, path);
}

/** Number of features (or OSM ways) in an earlier snapshot; 0 when there is none to protect. */
async function snapshotCount(path: string): Promise<number> {
	if (!existsSync(path)) return 0;
	try {
		const data = JSON.parse(await readFile(path, 'utf8')) as { features?: unknown[]; ways?: unknown[] };
		return (data.features ?? data.ways)?.length ?? 0;
	} catch {
		return 0;
	}
}

/** The index of an earlier fetch. A full fetch replaces an unreadable one; a partial one must not lose its entries. */
async function readOldIndex(path: string, partial: boolean): Promise<ArcgisIndex | null> {
	if (!existsSync(path)) return null;
	try {
		const index = JSON.parse(await readFile(path, 'utf8')) as ArcgisIndex;
		if (!Array.isArray(index?.layers)) throw new Error('it has no "layers" list');
		return index;
	} catch (error) {
		if (partial) throw new Error(`${path} cannot be read (${(error as Error).message}); fetch without --only to write it again`);
		return null;
	}
}

export async function runFetch(
	config: FetchConfig,
	outDir: string,
	options: { only?: string[]; now?: string; http?: HttpOptions; progress?: FetchProgress } = {}
): Promise<FetchResult> {
	const retrievedAt = options.now ?? new Date().toISOString();
	const names = sourceNames(config);
	const unknown = (options.only ?? []).filter((name) => !names.includes(name));
	if (unknown.length) throw new Error(`--only: unknown source(s) ${unknown.join(', ')}; the config lists ${names.join(', ')}`);
	const wanted = (name: string) => !options.only?.length || options.only.includes(name);
	const progress = options.progress;
	const http = (name: string): HttpOptions => ({ ...options.http, onRetry: (info) => progress?.retry(name, info) });
	const result: FetchResult = { fetched: [], failed: [], indexPath: null };

	const arcgisDir = join(outDir, 'arcgis');
	const indexPath = join(arcgisDir, 'index.json');
	const hasArcgis = (config.arcgis?.layers.length ?? 0) + (config.webMapSketches?.length ?? 0) > 0;
	const partial = Boolean(options.only?.length);
	const old = await readOldIndex(indexPath, partial);
	const metas = new Map<string, Record<string, unknown> & { name: string }>();

	const record = async (name: string, file: string, count: number, text: string, meta?: Record<string, unknown> & { name: string }, mayBecomeEmpty = false) => {
		if (count === 0 && !mayBecomeEmpty) {
			const before = await snapshotCount(file);
			if (before) throw new Error(`${name}: the answer has no features, but the snapshot has ${before}; the snapshot was kept. If the source really is empty now, delete ${file} and fetch again`);
		}
		await writeAtomic(file, text);
		if (meta) metas.set(name, partial ? { ...meta, retrievedAt } : meta);
		result.fetched.push({ name, file, count });
		progress?.done(name, count);
	};

	for (const spec of config.arcgis?.layers ?? []) {
		if (!wanted(spec.name)) continue;
		progress?.start(spec.name);
		try {
			const { meta, collection } = await fetchArcgisLayer(config.arcgis!.baseUrl, spec, http(spec.name));
			await record(spec.name, join(arcgisDir, `${spec.name}.geojson`), meta.featureCount, `${JSON.stringify(collection)}\n`, meta as never);
		} catch (error) {
			result.failed.push({ name: spec.name, error: (error as Error).message });
		}
	}
	for (const spec of config.webMapSketches ?? []) {
		if (!wanted(spec.name)) continue;
		progress?.start(spec.name);
		try {
			const { meta, collection } = await fetchWebMapSketches(spec, http(spec.name));
			// Sketches come and go: no closures left is a normal answer.
			await record(spec.name, join(arcgisDir, `${spec.name}.geojson`), meta.featureCount, `${JSON.stringify(collection)}\n`, meta as never, true);
		} catch (error) {
			result.failed.push({ name: spec.name, error: (error as Error).message });
		}
	}
	if (config.overpass) {
		const spec = config.overpass;
		const { ways, buildings, places } = osmNames(spec);
		// The campus outline is downloaded once, by whichever source comes first.
		let area: ResolvedArea | undefined;
		const osm = async (name: string, download: (area: ResolvedArea) => Promise<{ path: string; count: number; data: unknown }>) => {
			progress?.start(name);
			try {
				area ??= await resolveArea(spec, http(name));
				const { path, count, data } = await download(area);
				await record(name, join(outDir, path), count, `${JSON.stringify(data)}\n`);
			} catch (error) {
				result.failed.push({ name, error: (error as Error).message });
			}
		};
		if (wanted(ways)) {
			await osm(ways, async (where) => {
				const data = await fetchOverpass(spec, where, retrievedAt, http(ways));
				return { path: spec.path ?? join('osm', 'ways.json'), count: data.ways.length, data };
			});
		}
		if (buildings && wanted(buildings)) {
			await osm(buildings, async (where) => {
				const data = await fetchOsmBuildings(spec, where, retrievedAt, http(buildings));
				const path = typeof spec.buildings === 'object' ? spec.buildings.path : undefined;
				return { path: path ?? join('osm', 'buildings.geojson'), count: data.features.length, data };
			});
		}
		if (places && wanted(places)) {
			await osm(places, async (where) => {
				const data = await fetchOsmPlaces(spec, where, retrievedAt, http(places));
				const path = typeof spec.places === 'object' ? spec.places.path : undefined;
				return { path: path ?? join('osm', 'places.geojson'), count: data.features.length, data };
			});
		}
	}

	if (hasArcgis && metas.size) {
		const index: ArcgisIndex = partial && old ? old : {
			retrievedAt,
			...(config.arcgis ? { organization: config.arcgis.baseUrl } : {}),
			...config.arcgis?.index,
			layers: []
		};
		// Keep the config's order. Sources not fetched this time keep their old entries; under
		// a new index date, an entry kept for its old file needs the date of its own fetch.
		const kept = (old?.layers ?? []).filter((layer) => partial || existsSync(join(arcgisDir, `${layer.name}.geojson`)));
		const before = new Map(kept.map((layer) => [layer.name, partial ? layer : { ...layer, retrievedAt: layer.retrievedAt ?? old!.retrievedAt }]));
		index.layers = names.flatMap((name) => metas.get(name) ?? before.get(name) ?? []);
		await writeAtomic(indexPath, `${JSON.stringify(index, null, '\t')}\n`);
		result.indexPath = indexPath;
	}
	return result;
}
