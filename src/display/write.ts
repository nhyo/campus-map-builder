import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FeatureCollection } from 'geojson';
import { LAYERS, LAYER_FILES, type LayerName } from '../config/types.ts';

/** Writes the four display files (compact JSON, one trailing newline). Returns their paths. */
export async function writeDisplayData(dir: string, collections: Record<LayerName, FeatureCollection>): Promise<string[]> {
	await mkdir(dir, { recursive: true });
	const paths: string[] = [];
	for (const layer of LAYERS) {
		const path = join(dir, LAYER_FILES[layer]);
		await writeFile(path, `${JSON.stringify(collections[layer])}\n`);
		paths.push(path);
	}
	return paths;
}
