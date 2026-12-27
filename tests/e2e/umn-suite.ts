// Where the offline UMN tests find the official snapshots, and how a suite that cannot run
// says so: node:test does not count the tests of a skipped `describe`, so a skipped suite
// is registered as one skipped test and shows up in the summary.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/** A checkout of umn-campus-map; only its data/sources is read. */
export const repo = process.env.UMN_CAMPUS_MAP_REPO;
export const sources = repo ? join(repo, 'data', 'sources') : '';

export function suite(name: string, skip: string | false, body: () => void): void {
	if (skip) it(name, { skip }, () => undefined);
	else describe(name, { timeout: 20 * 60_000 }, body);
}

/** A suite that needs the snapshots. A path that is set but wrong fails instead of skipping. */
export function snapshotSuite(name: string, body: () => void): void {
	if (repo) {
		for (const file of [join('arcgis', 'GW_ROUTE.geojson'), join('arcgis', 'GW_FP_GROSS_AREA.geojson'), join('osm', 'ways.json')]) {
			if (!existsSync(join(sources, file))) throw new Error(`UMN_CAMPUS_MAP_REPO: ${join(sources, file)} does not exist`);
		}
	}
	suite(name, repo ? false : 'UMN_CAMPUS_MAP_REPO is not set (path of the umn-campus-map repository)', body);
}
