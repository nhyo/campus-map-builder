import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';

/** Portable metadata format for a generated builder data set. */
export const BUILD_FORMAT = 'campus-map-builder/build@1' as const;

/** Returns a slash-separated path only when it is inside the metadata base. */
export function portablePath(baseDir: string, path: string): string | null {
	const value = relative(baseDir, path).replaceAll('\\', '/');
	if (!value || value === '.' || value.startsWith('../') || isAbsolute(value)) return value === '.' ? '.' : null;
	return value;
}

/** Lists files below a generated artifact directory in stable order. */
export async function listArtifactFiles(root: string): Promise<string[]> {
	const files: string[] = [];
	async function visit(dir: string, prefix: string): Promise<void> {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const path = join(dir, entry.name);
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await visit(path, rel);
			else if (entry.isFile()) files.push(rel.replaceAll('\\', '/'));
		}
	}
	await visit(root, '');
	return files;
}

/** Finds an index next to an input snapshot without ever returning an absolute path. */
export function portableSiblingIndex(baseDir: string, inputFile: string): string | null {
	const index = join(dirname(inputFile), 'index.json');
	return existsSync(index) ? portablePath(baseDir, index) : null;
}
