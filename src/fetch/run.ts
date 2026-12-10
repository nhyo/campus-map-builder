// `fetch`: downloads the sources listed in the config's `fetch` section into one folder,
// in the layout of umn-campus-map's data/sources:
//   <out>/arcgis/<name>.geojson  ArcGIS layers and web map sketches, as returned
//   <out>/arcgis/index.json      what was fetched: URL, filter, count, fields, edit dates
//   <out>/osm/ways.json          OpenStreetMap snapshot
// Nothing is interpreted. With `only`, the other entries of index.json are kept.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fetchArcgisLayer, type ArcgisLayerSpec } from './arcgis.ts';
import type { HttpOptions } from './http.ts';
import { fetchOverpass, type OverpassSpec } from './overpass.ts';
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

/** Every source name the config lists, in order. */
export function sourceNames(config: FetchConfig): string[] {
	return [
		...(config.arcgis?.layers ?? []).map((l) => l.name),
		...(config.webMapSketches ?? []).map((s) => s.name),
		...(config.overpass ? [config.overpass.name ?? OSM_NAME] : [])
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
	const old: ArcgisIndex | null = partial && existsSync(indexPath) ? JSON.parse(await readFile(indexPath, 'utf8')) : null;
	const metas = new Map<string, Record<string, unknown> & { name: string }>();

	const record = async (name: string, file: string, count: number, text: string, meta?: Record<string, unknown> & { name: string }) => {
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
			await record(spec.name, join(arcgisDir, `${spec.name}.geojson`), meta.featureCount, `${JSON.stringify(collection)}\n`, meta as never);
		} catch (error) {
			result.failed.push({ name: spec.name, error: (error as Error).message });
		}
	}
	if (config.overpass && wanted(config.overpass.name ?? OSM_NAME)) {
		const name = config.overpass.name ?? OSM_NAME;
		progress?.start(name);
		try {
			const snapshot = await fetchOverpass(config.overpass, retrievedAt, http(name));
			await record(name, join(outDir, config.overpass.path ?? join('osm', 'ways.json')), snapshot.ways.length, `${JSON.stringify(snapshot)}\n`);
		} catch (error) {
			result.failed.push({ name, error: (error as Error).message });
		}
	}

	if (hasArcgis && metas.size) {
		const index: ArcgisIndex = old ?? {
			retrievedAt,
			...(config.arcgis ? { organization: config.arcgis.baseUrl } : {}),
			...config.arcgis?.index,
			layers: []
		};
		// Keep the config's order; sources not fetched this time keep their old entries.
		const before = new Map(index.layers.map((layer) => [layer.name, layer]));
		index.layers = names.filter((name) => name !== (config.overpass?.name ?? OSM_NAME)).flatMap((name) => metas.get(name) ?? before.get(name) ?? []);
		await writeAtomic(indexPath, `${JSON.stringify(index, null, '\t')}\n`);
		result.indexPath = indexPath;
	}
	return result;
}
