// index.json next to a fetched snapshot (written by `fetch`, same format as
// umn-campus-map's data/sources/arcgis/index.json): what each layer is, where it came
// from, when it was last edited and when it was fetched. The build reads it for
// provenance; a file without an index simply has less provenance.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SourceLayerEntry {
	name: string;
	title?: string;
	url?: string;
	where?: string;
	featureCount?: number;
	/** The layer's own edit date (ArcGIS), or the web map's modified time for sketches. */
	updatedAt?: string;
	/** When this layer was fetched: its own time (partial fetch) or the index's. */
	retrievedAt?: string;
	/** Position in the index, for listing layers in the same order. */
	order: number;
}

const cache = new Map<string, Map<string, SourceLayerEntry> | null>();

function readIndex(folder: string): Map<string, SourceLayerEntry> | null {
	if (cache.has(folder)) return cache.get(folder)!;
	const path = join(folder, 'index.json');
	let table: Map<string, SourceLayerEntry> | null = null;
	if (existsSync(path)) {
		try {
			const index = JSON.parse(readFileSync(path, 'utf8')) as { retrievedAt?: string; layers?: Record<string, any>[] };
			table = new Map(
				(index.layers ?? []).map((layer, order) => [
					String(layer.name),
					{
						name: String(layer.name),
						title: layer.title,
						url: layer.url,
						where: layer.where,
						featureCount: layer.featureCount,
						updatedAt: layer.dataLastEditDate ?? layer.webMapModified ?? undefined,
						retrievedAt: layer.retrievedAt ?? index.retrievedAt,
						order
					}
				])
			);
		} catch {
			table = null; // an unreadable index is ignored: provenance is optional
		}
	}
	cache.set(folder, table);
	return table;
}

/** The index entry of a layer whose snapshot is `file`. */
export function indexEntry(file: string, layer: string): SourceLayerEntry | undefined {
	return readIndex(dirname(file))?.get(layer) ?? undefined;
}

/** When the index next to `file` was written (the whole fetch, not one layer). */
export function indexRetrievedAt(file: string): string | undefined {
	const path = join(dirname(file), 'index.json');
	if (!existsSync(path)) return undefined;
	try {
		return (JSON.parse(readFileSync(path, 'utf8')) as { retrievedAt?: string }).retrievedAt;
	} catch {
		return undefined;
	}
}

/** For tests: forget cached indexes. */
export function clearIndexCache(): void {
	cache.clear();
}
