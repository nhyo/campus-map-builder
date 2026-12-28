// Zip archives: KMZ files, and map data packed for download (the files of a Shapefile nearly always are).

import { inflateRawSync } from 'node:zlib';
import { JsonFileError } from '../json-file.ts';
import { both } from '../text.ts';
import { decodeText } from './text.ts';

export interface ZipEntry {
	/** Path in the archive. */
	name: string;
	read: () => Buffer;
}

export function zipEntries(zip: Buffer): ZipEntry[] {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (end < 0) throw new Error('not a zip archive');
	const count = zip.readUInt16LE(end + 10);
	let at = zip.readUInt32LE(end + 16);
	const entries: ZipEntry[] = [];
	for (let i = 0; i < count; i += 1) {
		if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip directory');
		const [nameLength, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
		const [encrypted, method, size, header] = [zip.readUInt16LE(at + 8) & 1, zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 42)];
		const name = decodeText(zip.subarray(at + 46, at + 46 + nameLength)).replaceAll('\\', '/');
		const read = () => {
			if (encrypted) throw new JsonFileError('syntax', both('压缩包有密码，先解压', 'the archive has a password; unpack it first'));
			const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
			const packed = zip.subarray(start, start + size);
			if (method === 0) return packed;
			if (method === 8) return inflateRawSync(packed);
			throw new Error(`zip compression method ${method}`);
		};
		entries.push({ name, read });
		at += 46 + nameLength + extra + comment;
	}
	// What a Mac adds: a "._" twin of every file.
	return entries.filter(({ name }) => !name.endsWith('/') && !/(^|\/)(__MACOSX\/|\._)/.test(name));
}

export function unzipKml(zip: Buffer): Buffer {
	const found = zipEntries(zip).filter(({ name }) => /\.kml$/i.test(name));
	// The main file is doc.kml by custom; otherwise the first one at the top.
	const main = found.find(({ name }) => name.toLowerCase() === 'doc.kml') ?? found.find(({ name }) => !name.includes('/')) ?? found[0];
	if (!main) throw new JsonFileError('syntax', both('KMZ 里没有 KML 文件', 'there is no KML file in the KMZ'));
	return main.read();
}

/** The one map file in an archive. `kind` "table" of the error: nothing is broken, the archive is just of no use as it is. */
export function mapFileIn(entries: ZipEntry[], formats: ReadonlySet<string>): ZipEntry {
	const typeOf = (name: string) => /\.[^./]+$/.exec(name)?.[0].toLowerCase() ?? '';
	const maps = entries.filter(({ name }) => typeOf(name) !== '.zip' && (typeOf(name) === '.geojson' || formats.has(typeOf(name))));
	if (maps.length === 1) return maps[0]!;
	if (!maps.length) throw new JsonFileError('table', both('压缩包里没有能读的地图文件', 'the archive holds no map file that can be read'));
	const shown = maps.slice(0, 5).map(({ name }) => name);
	const more = maps.length > 5;
	throw new JsonFileError(
		'table',
		both(`压缩包里有 ${maps.length} 个地图文件（${shown.join('、')}${more ? ' 等' : ''}），先解压`, `the archive holds ${maps.length} map files (${shown.join(', ')}${more ? ', …' : ''}); unpack it first`)
	);
}
