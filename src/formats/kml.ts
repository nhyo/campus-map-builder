// KML placemarks as features: name, description and extended data become properties, and the
// innermost folder (a layer in Google My Maps) the property `folder`. In a folder within
// others, `folderPath` holds all of them.

import type { Feature, Geometry, Position } from 'geojson';
import { JsonFileError } from '../json-file.ts';
import { both } from '../text.ts';
import type { MapData } from './read.ts';
import { decodeText, encodingLabel } from './text.ts';

interface Element {
	name: string;
	attributes: Record<string, string>;
	children: Element[];
	text: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plainText = (text: string) =>
	text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
		if (name) return ENTITIES[name] ?? whole;
		const code = hex ? parseInt(hex, 16) : Number(decimal);
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

/** Element names lose their prefix (`kml:Placemark`). Knows as much XML as map programs write. */
function parseXml(text: string): Element {
	const root: Element = { name: '', attributes: {}, children: [], text: '' };
	const open = [root];
	const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<(\/?)([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/gi;
	let at = 0;
	for (let m = token.exec(text); m; m = token.exec(text)) {
		if (m.index !== at) throw new Error(`not valid XML at position ${at}`);
		at = token.lastIndex;
		const top = open[open.length - 1]!;
		if (m[1] !== undefined) top.text += m[1];
		else if (m[6] !== undefined) top.text += plainText(m[6]);
		else if (m[3] !== undefined) {
			const name = m[3].replace(/^.*:/, '');
			if (m[2]) {
				if (open.length < 2 || top.name !== name) throw new Error(`</${m[3]}> does not close <${top.name}>`);
				open.pop();
				continue;
			}
			const attributes: Record<string, string> = {};
			for (const [, key, , a, b] of m[4]!.matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attributes[key!] = plainText(a ?? b ?? '');
			const element: Element = { name, attributes, children: [], text: '' };
			top.children.push(element);
			if (!m[5]) open.push(element);
		}
	}
	if (at !== text.length) throw new Error(`not valid XML at position ${at}`);
	if (open.length > 1) throw new Error(`<${open[open.length - 1]!.name}> is not closed`);
	return root;
}

const child = (element: Element | undefined, name: string) => element?.children.find((c) => c.name === name);
const childText = (element: Element | undefined, name: string) => child(element, name)?.text.trim() ?? '';

/** Heights are left out: the map is flat. */
function positions(element: Element | undefined): Position[] {
	return childText(element, 'coordinates')
		.replace(/\s*,\s*/g, ',')
		.split(/\s+/)
		.filter(Boolean)
		.map((tuple) => tuple.split(',').slice(0, 2).map(Number));
}

const closed = (ring: Position[]) => {
	const [first, last] = [ring[0], ring[ring.length - 1]];
	return first && last && (first[0] !== last[0] || first[1] !== last[1]) ? [...ring, first] : ring;
};

type Simple = { type: 'Point'; coordinates: Position } | { type: 'LineString'; coordinates: Position[] } | { type: 'Polygon'; coordinates: Position[][] };

function geometries(element: Element): Simple[] {
	switch (element.name) {
		case 'Point': {
			const [point] = positions(element);
			return point ? [{ type: 'Point', coordinates: point }] : [];
		}
		case 'LineString':
		case 'LinearRing': {
			const line = positions(element);
			return line.length ? [{ type: 'LineString', coordinates: line }] : [];
		}
		case 'Track': {
			const line = element.children.filter((c) => c.name === 'coord').map((c) => c.text.trim().split(/\s+/).slice(0, 2).map(Number));
			return line.length ? [{ type: 'LineString', coordinates: line }] : [];
		}
		case 'Polygon': {
			const rings = (name: string) => element.children.filter((c) => c.name === name).flatMap((c) => c.children.filter((r) => r.name === 'LinearRing').map((r) => closed(positions(r))));
			const [outer] = rings('outerBoundaryIs');
			return outer?.length ? [{ type: 'Polygon', coordinates: [outer, ...rings('innerBoundaryIs')] }] : [];
		}
		case 'MultiGeometry':
		case 'MultiTrack':
			return element.children.flatMap(geometries);
		default:
			return [];
	}
}

/** One geometry per kind: a building drawn as several areas stays one feature. */
function joined(parts: Simple[]): (Geometry | null)[] {
	const kinds = [...new Set(parts.map((p) => p.type))];
	if (!kinds.length) return [null];
	return kinds.map((type) => {
		const own = parts.filter((p) => p.type === type);
		return own.length === 1 ? own[0]! : ({ type: `Multi${type}`, coordinates: own.map((p) => p.coordinates) } as Geometry);
	});
}

function propertiesOf(placemark: Element, folders: string[]): Record<string, string> {
	const properties: Record<string, string> = {};
	for (const name of ['name', 'description']) {
		const value = childText(placemark, name);
		if (value) properties[name] = value;
	}
	if (folders.length) properties.folder = folders.at(-1)!;
	if (folders.length > 1) properties[FOLDER_PATH] = folders.join(PATH_SEPARATOR);
	const extended = child(placemark, 'ExtendedData');
	const set = (name: string | undefined, value: string) => {
		if (name) properties[name] = value.trim();
	};
	for (const element of extended?.children ?? []) {
		if (element.name === 'Data') set(element.attributes.name, child(element, 'value')?.text ?? '');
		if (element.name === 'SchemaData') for (const data of element.children) if (data.name === 'SimpleData') set(data.attributes.name, data.text);
	}
	if (placemark.attributes.id && properties.id === undefined) properties.id = placemark.attributes.id;
	return properties;
}

export const FOLDER_PATH = 'folderPath';
export const PATH_SEPARATOR = ' / ';

export function readKml(bytes: Uint8Array): MapData {
	const declared = /^[^<]*<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(Buffer.from(bytes.subarray(0, 200)).toString('latin1'))?.[1];
	const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
	const root = parseXml(decodeText(bytes, utf16 ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : ((declared && encodingLabel(declared)) ?? undefined)).replace(/^\ufeff/, ''));
	const features: Feature[] = [];
	let links = 0;
	const walk = (element: Element, folders: string[]) => {
		for (const c of element.children) {
			if (c.name === 'Placemark') {
				const properties = propertiesOf(c, folders);
				for (const geometry of joined(c.children.flatMap(geometries))) features.push({ type: 'Feature', properties: { ...properties }, geometry: geometry as Geometry });
			} else {
				if (c.name === 'NetworkLink') links += 1;
				const own = c.name === 'Folder' ? childText(c, 'name') : '';
				walk(c, own ? [...folders, own] : folders);
			}
		}
	};
	if (!child(root, 'kml') && !root.children.some((c) => ['Document', 'Folder', 'Placemark'].includes(c.name))) throw new JsonFileError('syntax', both('不是 KML 文件', 'not a KML file'));
	walk(root, []);
	if (!features.length && links) {
		throw new JsonFileError('syntax', both('这个 KML 只有一个指向网上地图的链接，没有数据；导出时不要选“随网络链接保持更新”', 'this KML only links to a map on the web and holds no data; when exporting, do not choose to keep it up to date with a network link'));
	}
	return { type: 'FeatureCollection', features };
}
