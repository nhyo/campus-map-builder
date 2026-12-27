import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

/** Portable metadata format for a generated builder data set. */
export const BUILD_FORMAT = 'campus-map-builder/build@1' as const;

/** Returns a slash-separated path only when it is inside the metadata base. */
export function portablePath(baseDir: string, path: string): string | null {
	const value = relative(baseDir, path).replaceAll('\\', '/');
	if (!value || value === '.' || value.startsWith('../') || isAbsolute(value)) return value === '.' ? '.' : null;
	return value;
}

/**
 * Gives an input snapshot a portable logical name even when the snapshot lives
 * outside the configuration directory. The original absolute path is never returned.
 */
export function logicalPath(baseDir: string, path: string): string {
	const portable = portablePath(baseDir, path);
	if (portable) return portable;
	const normalized = path.replaceAll('\\', '/');
	const match = normalized.match(/(?:^|\/)(sources|raw)(\/.*)$/i);
	return match ? `${match[1]}${match[2]}` : `external/${basename(path)}`;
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
	return existsSync(index) ? logicalPath(baseDir, index) : null;
}

export interface FileHash {
	/** Portable name, see logicalPath. */
	file: string;
	/** SHA-256 of the file's bytes, in hex. */
	sha256: string;
}

/** Hashes of input files, sorted by name. A file that cannot be read is left out; the report says why. */
export async function hashFiles(baseDir: string, paths: Iterable<string>): Promise<FileHash[]> {
	const hashes: FileHash[] = [];
	for (const path of new Set(paths)) {
		const bytes = await readFile(path).catch(() => null);
		if (bytes) hashes.push({ file: logicalPath(baseDir, path), sha256: createHash('sha256').update(bytes).digest('hex') });
	}
	return hashes.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}
