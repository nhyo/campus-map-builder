// What the generated site is told about the data set.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { siteConfig } from '../../src/site/generate.ts';

const config = (features: Partial<Record<'hallways' | 'routes' | 'differentLevel', number>>, controls = {}) =>
	siteConfig({
		settings: { controls },
		networkName: 'Test',
		bounds: null,
		dataBounds: null,
		generatedAt: '2026-01-01T00:00:00.000Z',
		libraryVersion: '0',
		builderVersion: '0',
		routing: { enabled: true, allowUnknownAccessibility: true, wayNames: false },
		features: { buildings: 1, hallways: 0, routes: 0, differentLevel: 0, ...features }
	});

describe('site config', () => {
	it('leaves out the indoor legend and badge without indoor layers, unless asked for', () => {
		const outdoor = config({});
		assert.equal(outdoor.indoorLines, false);
		assert.deepEqual(outdoor.controls, { legend: false, zoom: true, modeToggle: true, modeBadge: false });
		assert.equal(config({}, { legend: true }).controls.legend, true);
	});
	it('keeps them with indoor lines or hallways', () => {
		for (const layer of ['routes', 'differentLevel'] as const) assert.equal(config({ [layer]: 1 }).indoorLines, true);
		const hallways = config({ hallways: 1 });
		assert.deepEqual([hallways.indoorLines, hallways.controls.legend, hallways.controls.modeBadge], [false, true, true]);
	});
});
