// UMN display data, against the data bundled with the installed umn-campus-map release.
//
// Needs the umn-campus-map repository for the ArcGIS snapshots (not copied into this
// project): UMN_CAMPUS_MAP_REPO=E:/DESK/umn-campus-map npm test
//
// 1. routes / different-level: END-TO-END. Built from the ArcGIS layers GW_ROUTE and
//    GW_PORTION_DIFFERENT_LEVEL with the umn preset.
// 2. buildings / hallways: CODE-SPLITTING RULES ONLY, not end to end. The ArcGIS
//    services have no per-floor building outlines or hallway areas; the input here is
//    the library's own files with buildingId, floor, buildingName and featureId removed.
//    This shows the preset splits SITE_BUILDING_FLOOR as the library does; it does not
//    show these two layers can be made from raw data.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Feature, FeatureCollection } from 'geojson';
import { resolveConfig } from '../../src/config/load.ts';
import type { LayerName } from '../../src/config/types.ts';
import { buildDisplayData, type DisplayBuildResult } from '../../src/display/build.ts';

const repo = process.env.UMN_CAMPUS_MAP_REPO;
const arcgis = repo ? join(repo, 'data', 'sources', 'arcgis') : '';
const skip = !repo
	? 'UMN_CAMPUS_MAP_REPO is not set (path of the umn-campus-map repository)'
	: !existsSync(join(arcgis, 'GW_ROUTE.geojson'))
		? `no ArcGIS snapshots in ${arcgis}`
		: false;

const NEUTRAL = ['buildingId', 'floor', 'buildingName', 'featureId'] as const;

async function bundled(name: string): Promise<FeatureCollection> {
	const url = new URL(import.meta.resolve(`umn-campus-map/data/gopher-way/${name}.geojson`));
	return JSON.parse(await readFile(url, 'utf8'));
}

const pick = (f: Feature) => Object.fromEntries(NEUTRAL.filter((k) => f.properties?.[k] !== undefined).map((k) => [k, f.properties![k]]));

describe('UMN display data', { skip }, () => {
	let dir: string;
	let result: DisplayBuildResult;
	const expected = {} as Record<LayerName, FeatureCollection>;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-'));
		for (const [layer, name] of [
			['buildings', 'buildings'],
			['hallways', 'hallways'],
			['routes', 'routes'],
			['differentLevel', 'different-level']
		] as const) {
			expected[layer] = await bundled(name);
		}
		// Rule-check input: the library's area files without their neutral properties.
		for (const layer of ['buildings', 'hallways'] as const) {
			const stripped = structuredClone(expected[layer]);
			for (const f of stripped.features) for (const key of NEUTRAL) delete f.properties![key];
			await writeFile(join(dir, `${layer}.geojson`), JSON.stringify(stripped));
		}
		const loaded = await resolveConfig(
			{
				preset: 'umn',
				vars: { UMN_SOURCES: join(repo!, 'data', 'sources') },
				inputs: {
					buildings: [{ file: join(dir, 'buildings.geojson') }],
					hallways: [{ file: join(dir, 'hallways.geojson') }]
				}
			},
			dir
		);
		result = await buildDisplayData(loaded);
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('has no errors', () => {
		const errors = result.issues.items.filter((i) => i.severity === 'error' && !i.autoFixed);
		assert.deepEqual(errors, []);
	});

	for (const layer of ['routes', 'differentLevel'] as const) {
		it(`${layer}: end to end from ArcGIS, every feature equal on the four properties and geometry`, () => {
			const ours = new Map(result.collections[layer].features.map((f) => [f.properties!.featureId, f]));
			assert.equal(ours.size, expected[layer].features.length);
			for (const want of expected[layer].features) {
				const got = ours.get(want.properties!.featureId);
				assert.ok(got, `${layer}:${want.properties!.featureId} missing`);
				assert.deepEqual(pick(got), pick(want), `${layer}:${want.properties!.featureId}`);
				assert.deepEqual(got.geometry, want.geometry, `${layer}:${want.properties!.featureId} geometry`);
			}
		});
	}

	for (const layer of ['buildings', 'hallways'] as const) {
		it(`${layer}: code-splitting rules only (input is the library's file without neutral properties)`, () => {
			const got = result.collections[layer].features;
			assert.equal(got.length, expected[layer].features.length);
			got.forEach((f, i) => assert.deepEqual(pick(f), pick(expected[layer].features[i]!), `${layer} #${i}`));
		});
	}

	it('gives the segment ids of the library data', () => {
		const want = [
			...expected.routes.features.map((f) => `routes:${f.properties!.featureId}`),
			...expected.differentLevel.features.map((f) => `differentLevel:${f.properties!.featureId}`)
		].sort();
		assert.deepEqual(result.segmentIds, want);
	});
});
