// ArcGIS FeatureServer layers: the layer's description (fields, page size, edit dates),
// then every feature in WGS 84, page by page. Features are kept exactly as returned.

import type { FeatureCollection } from 'geojson';
import { requestJson, type HttpOptions } from './http.ts';

export interface ArcgisLayerSpec {
	/** File name and the layer name used in provenance. */
	name: string;
	service: string;
	layer: number;
	/** Server-side filter (default 1=1). */
	where?: string;
	/** Fields to keep (default *). */
	outFields?: string;
}

export interface ArcgisLayerMeta {
	name: string;
	title?: string;
	url: string;
	geometryType?: string;
	where: string;
	outFields: string;
	featureCount: number;
	dataLastEditDate: string | null;
	schemaLastEditDate: string | null;
	fields: { name: string; type: string; codedValues?: string[] }[];
	retrievedAt?: string;
}

const iso = (ms: unknown) => (typeof ms === 'number' ? new Date(ms).toISOString() : null);

/** ArcGIS answers some errors as HTTP 200 with `{ error: { code, message } }`. */
export function checkArcgisAnswer(json: unknown): void {
	const error = (json as { error?: { code?: number; message?: string; details?: string[] } } | null)?.error;
	if (error) throw new Error(`${error.code ?? ''} ${error.message ?? ''}${error.details?.length ? ` (${error.details.join('; ')})` : ''}`.trim());
}

export async function fetchArcgisLayer(baseUrl: string, spec: ArcgisLayerSpec, http: HttpOptions = {}): Promise<{ meta: ArcgisLayerMeta; collection: FeatureCollection }> {
	const url = `${baseUrl.replace(/\/+$/, '')}/${spec.service}/FeatureServer/${spec.layer}`;
	const label = spec.name;
	const meta = await requestJson<Record<string, any>>(`${url}?f=json`, { label, method: 'GET' }, http, checkArcgisAnswer);
	const features: FeatureCollection['features'] = [];
	const pageSize = Number(meta.maxRecordCount) || 1000;
	for (let offset = 0; ; offset += pageSize) {
		const body = new URLSearchParams({
			where: spec.where ?? '1=1',
			outFields: spec.outFields ?? '*',
			outSR: '4326',
			orderByFields: 'OBJECTID',
			resultOffset: String(offset),
			resultRecordCount: String(pageSize),
			f: 'geojson'
		});
		const page = await requestJson<Record<string, any>>(`${url}/query`, { label: `${label} (features from ${offset})`, method: 'POST', body }, http, checkArcgisAnswer);
		if (!Array.isArray(page.features)) throw new Error(`${label}: ${url}/query answered without features`);
		features.push(...page.features);
		const more = page.exceededTransferLimit || page.properties?.exceededTransferLimit;
		if (!more || page.features.length === 0) break;
	}
	return {
		meta: {
			name: spec.name,
			title: meta.name,
			url,
			geometryType: meta.geometryType,
			where: spec.where ?? '1=1',
			outFields: spec.outFields ?? '*',
			featureCount: features.length,
			dataLastEditDate: iso(meta.editingInfo?.dataLastEditDate),
			schemaLastEditDate: iso(meta.editingInfo?.schemaLastEditDate),
			fields: ((meta.fields ?? []) as any[]).map((field) => ({
				name: field.name,
				type: field.type,
				codedValues: field.domain?.codedValues?.map((value: { name: string }) => value.name)
			}))
		},
		collection: { type: 'FeatureCollection', features }
	};
}
