// UMN display data, end to end: built with the umn preset from the official ArcGIS
// snapshots (GW_FP_GROSS_AREA, GW_CIRCULATION_AREAS, GW_ROUTE, GW_PORTION_DIFFERENT_LEVEL)
// and compared feature by feature with the data bundled in the installed umn-campus-map.
//
// Offline: reads umn-campus-map's data/sources (UMN_CAMPUS_MAP_REPO). The same check on
// freshly fetched data is in umn-live.test.ts (CMB_LIVE_FETCH=1).

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, it } from 'node:test';
import { compareDisplay, type DisplayLayerComparison } from '../../src/compare/compare.ts';
import { resolveConfig } from '../../src/config/load.ts';
import { buildDisplayData, type DisplayBuildResult } from '../../src/display/build.ts';
import { writeDisplayData } from '../../src/display/write.ts';
import { snapshotSuite, sources } from './umn-suite.ts';

const libraryDisplay = dirname(fileURLToPath(import.meta.resolve('umn-campus-map/data/gopher-way/routes.geojson')));

snapshotSuite('UMN display data from the official layers', () => {
	let dir: string;
	let result: DisplayBuildResult;
	let comparison: DisplayLayerComparison[];

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'cmb-umn-display-'));
		const loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: sources } }, dir);
		result = await buildDisplayData(loaded);
		await writeDisplayData(join(dir, 'display'), result.collections);
		comparison = compareDisplay({ displayDir: join(dir, 'display'), routingDir: null }, { displayDir: libraryDisplay, routingDir: null });
	});
	after(() => rm(dir, { recursive: true, force: true }));

	it('has no errors', () => {
		assert.deepEqual(result.issues.items.filter((i) => i.severity === 'error' && !i.autoFixed), []);
	});

	for (const [layer, count] of [
		['buildings', 89],
		['hallways', 845],
		['routes', 121],
		['differentLevel', 27]
	] as const) {
		it(`${layer}: all ${count} features equal on buildingId, floor, buildingName, featureId and geometry`, () => {
			const c = comparison.find((x) => x.layer === layer)!;
			assert.equal(c.countA, count);
			assert.equal(c.countB, count);
			assert.deepEqual({ changed: c.changed, onlyA: c.onlyA, onlyB: c.onlyB, fields: c.fields }, { changed: 0, onlyA: [], onlyB: [], fields: [] });
			assert.equal(c.identical, count);
		});
	}
});
