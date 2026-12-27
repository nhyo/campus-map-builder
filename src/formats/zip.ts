// The KML file inside a KMZ, which is an ordinary zip archive.

import { inflateRawSync } from 'node:zlib';
import { JsonFileError } from '../json-file.ts';
import { both } from '../text.ts';

export function unzipKml(zip: Buffer): Buffer {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (end < 0) throw new Error('not a zip archive');
	const count = zip.readUInt16LE(end + 10);
	let at = zip.readUInt32LE(end + 16);
	const found: { name: string; method: number; size: number; start: number }[] = [];
	for (let i = 0; i < count; i += 1) {
		if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip directory');
		const [nameLength, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
		const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
		if (/\.kml$/i.test(name)) found.push({ name, method: zip.readUInt16LE(at + 10), size: zip.readUInt32LE(at + 20), start: zip.readUInt32LE(at + 42) });
		at += 46 + nameLength + extra + comment;
	}
	// The main file is doc.kml by custom; otherwise the first one at the top.
	const main = found.find(({ name }) => name.toLowerCase() === 'doc.kml') ?? found.find(({ name }) => !name.includes('/')) ?? found[0];
	if (!main) throw new JsonFileError('syntax', both('KMZ 里没有 KML 文件', 'there is no KML file in the KMZ'));
	const start = main.start + 30 + zip.readUInt16LE(main.start + 26) + zip.readUInt16LE(main.start + 28);
	const packed = zip.subarray(start, start + main.size);
	if (main.method === 0) return packed;
	if (main.method === 8) return inflateRawSync(packed);
	throw new Error(`zip compression method ${main.method}`);
}
