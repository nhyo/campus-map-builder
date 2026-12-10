// Sketch layers drawn in an ArcGIS Online web map (for UMN: temporary closures, a
// rectangle and a text label per closure). Their coordinates are Web Mercator.

import type { Feature, FeatureCollection } from 'geojson';
import { checkArcgisAnswer } from './arcgis.ts';
import { requestJson, type HttpOptions } from './http.ts';

export interface WebMapSketchSpec {
	/** File name and layer name. */
	name: string;
	/** Web map item id. */
	item: string;
	/** Sketch layers whose title matches this (case-insensitive regular expression). */
	titleMatches: string;
	/** Title written to index.json. */
	title?: string;
	/** Portal (default https://www.arcgis.com). */
	portal?: string;
}

export interface WebMapSketchMeta {
	name: string;
	title: string;
	url: string;
	webMapTitle?: string;
	webMapModified: string | null;
	featureCount: number;
	retrievedAt?: string;
}

/** Web Mercator (EPSG:3857) → WGS 84, rounded to 9 decimals. */
export function webMercatorToWgs84([x, y]: number[]): [number, number] {
	const lng = (x! / 6378137) * (180 / Math.PI);
	const lat = (2 * Math.atan(Math.exp(y! / 6378137)) - Math.PI / 2) * (180 / Math.PI);
	return [Number(lng.toFixed(9)), Number(lat.toFixed(9))];
}

interface SketchFeature {
	attributes?: { title?: unknown };
	symbol?: { text?: string };
	geometry?: { rings?: number[][][] };
}

/** Polygons of the matching sketch layers, each with the text of its label (`<title> Text`). */
export function sketchFeatures(data: { operationalLayers?: any[] }, titleMatches: string): Feature[] {
	const pattern = new RegExp(titleMatches, 'i');
	const features: Feature[] = [];
	for (const layer of data.operationalLayers ?? []) {
		if (!pattern.test(layer.title ?? '') || !layer.featureCollection || layer.visibility === false) continue;
		const subs = (layer.featureCollection.layers ?? []) as { featureSet?: { features?: SketchFeature[] } }[];
		const texts = new Map<string, string>();
		for (const sub of subs) {
			for (const feature of sub.featureSet?.features ?? []) {
				const text = feature.symbol?.text;
				const title = String(feature.attributes?.title ?? '');
				if (text) texts.set(title.replace(/\s*Text$/i, ''), text.replace(/\s+/g, ' ').trim());
			}
		}
		for (const sub of subs) {
			for (const feature of sub.featureSet?.features ?? []) {
				const rings = feature.geometry?.rings;
				if (!rings) continue;
				const title = String(feature.attributes?.title ?? '');
				const label = title.replace(/\s*Rectangle$/i, '');
				features.push({
					type: 'Feature',
					properties: { webMapLayer: layer.title, title, label, text: texts.get(label) ?? null },
					geometry: { type: 'Polygon', coordinates: rings.map((ring) => ring.map(webMercatorToWgs84)) }
				});
			}
		}
	}
	return features;
}

export async function fetchWebMapSketches(spec: WebMapSketchSpec, http: HttpOptions = {}): Promise<{ meta: WebMapSketchMeta; collection: FeatureCollection }> {
	const itemUrl = `${(spec.portal ?? 'https://www.arcgis.com').replace(/\/+$/, '')}/sharing/rest/content/items/${spec.item}`;
	const item = await requestJson<Record<string, any>>(`${itemUrl}?f=json`, { label: spec.name, method: 'GET' }, http, checkArcgisAnswer);
	const data = await requestJson<{ operationalLayers?: any[] }>(`${itemUrl}/data?f=json`, { label: `${spec.name} (web map data)`, method: 'GET' }, http, checkArcgisAnswer);
	const features = sketchFeatures(data, spec.titleMatches);
	return {
		meta: {
			name: spec.name,
			title: spec.title ?? `Sketch layers matching /${spec.titleMatches}/ in the web map "${item.title ?? spec.item}"`,
			url: itemUrl,
			webMapTitle: item.title,
			webMapModified: typeof item.modified === 'number' ? new Date(item.modified).toISOString() : null,
			featureCount: features.length
		},
		collection: { type: 'FeatureCollection', features }
	};
}
