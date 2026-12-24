import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, deepMerge, loadConfig, resolveConfig } from '../../src/config/load.ts';

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-config-'));
	await writeFile(join(dir, 'names.json'), JSON.stringify([{ code: 'LIB', title: 'Library' }, { code: 'SCI', title: 'Science' }]));
	await writeFile(join(dir, 'map.json'), JSON.stringify({ LIB: 'Library' }));
});
after(() => rm(dir, { recursive: true, force: true }));

const minimal = () => ({
	network: { name: 'Test Walk' },
	inputs: { routes: [{ file: 'raw/lines.geojson' }] },
	fields: { buildingId: 'B', floor: 'F', featureId: 'ID' }
});

async function problems(raw: unknown, vars?: Record<string, string>): Promise<string[]> {
	try {
		await resolveConfig(raw, dir, { vars });
	} catch (error) {
		if (error instanceof ConfigError) return error.problems;
		throw error;
	}
	return [];
}

describe('deepMerge', () => {
	it('merges objects key by key; arrays, null and scalars replace', () => {
		const base = { a: { x: 1, y: [1, 2] }, b: 1, c: { keep: true } };
		const over = { a: { y: [3] }, b: null, d: 4 };
		assert.deepEqual(deepMerge(base, over), { a: { x: 1, y: [3] }, b: null, c: { keep: true }, d: 4 });
	});
});

describe('resolveConfig', () => {
	it('resolves relative file paths against the config folder', async () => {
		const loaded = await resolveConfig(minimal(), dir);
		assert.equal(loaded.config.inputs.routes![0]!.file, resolve(dir, 'raw/lines.geojson'));
		assert.equal(loaded.outputDir, resolve(dir, 'out'));
		assert.deepEqual(loaded.layers, ['routes']);
		assert.deepEqual(loaded.fields.routes.buildingId, { field: 'B' });
	});

	it('substitutes ${VAR} in file paths, with --var winning over vars', async () => {
		const raw = { ...minimal(), vars: { DATA: '/from-config' }, inputs: { routes: [{ file: '${DATA}/lines.geojson' }] } };
		assert.equal((await resolveConfig(raw, dir)).config.inputs.routes![0]!.file, resolve('/from-config/lines.geojson'));
		const loaded = await resolveConfig(raw, dir, { vars: { DATA: '/from-cli' } });
		assert.equal(loaded.config.inputs.routes![0]!.file, resolve('/from-cli/lines.geojson'));
	});

	it('names a variable that is not set', async () => {
		const raw = { ...minimal(), inputs: { routes: [{ file: '${NOPE}/a.geojson' }] } };
		const found = await problems(raw);
		assert.equal(found.length, 1);
		assert.match(found[0]!, /inputs\.routes\[0\]\.file: \$\{NOPE\} is not set/);
	});

	it('reports structure problems with their path', async () => {
		const found = await problems({ ...minimal(), network: { name: '' }, colour: 'red' });
		assert.ok(found.some((p) => p.startsWith('(top level)') && p.includes('"colour"')), found.join('\n'));
		assert.ok(found.some((p) => p.startsWith('network.name')), found.join('\n'));
	});

	it('requires buildingId and floor mappings, and featureId for lines', async () => {
		const found = await problems({ ...minimal(), fields: { buildingId: 'B' } });
		assert.ok(found.some((p) => /routes: no mapping for floor/.test(p)));
		assert.ok(found.some((p) => /routes: no mapping for featureId.*geometry-hash/.test(p)));
	});

	it('reports a bad expression with its path', async () => {
		const found = await problems({ ...minimal(), layers: { routes: { fields: { floor: { field: 'F', match: '(' } } } } });
		assert.equal(found.length, 1);
		assert.match(found[0]!, /^layers\.routes\.fields\.floor\.match: invalid regular expression/);
	});

	it('lets a layer override or turn off a shared field', async () => {
		const raw = { ...minimal(), fields: { ...minimal().fields, buildingName: 'N' }, layers: { routes: { fields: { buildingName: null } } } };
		const loaded = await resolveConfig(raw, dir);
		assert.equal(loaded.fields.routes.buildingName, null);
	});

	it('loads lookup tables from a list, an object or inline values', async () => {
		const raw = {
			...minimal(),
			lookups: {
				list: { file: 'names.json', key: 'code', value: 'title' },
				object: { file: 'map.json' },
				inline: { values: { HUB: 'Hub' } }
			},
			fields: { ...minimal().fields, buildingName: { field: 'B', lookup: 'list' } }
		};
		const { lookups } = await resolveConfig(raw, dir);
		assert.equal(lookups.get('list')!.get('SCI'), 'Science');
		assert.equal(lookups.get('object')!.get('LIB'), 'Library');
		assert.equal(lookups.get('inline')!.get('HUB'), 'Hub');
	});

	it('reports an undefined or unreadable lookup', async () => {
		const found = await problems({
			...minimal(),
			lookups: { broken: { file: 'missing.json' } },
			fields: { ...minimal().fields, buildingName: { field: 'B', lookup: 'names' } }
		});
		assert.ok(found.some((p) => p.startsWith('lookups.broken:')));
		assert.ok(found.some((p) => p.includes('lookup "names" is used but not defined')));
	});

	it('merges a preset under the config', async () => {
		const loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: '/sources' }, network: { name: 'Gopher Way' } }, dir);
		assert.equal(loaded.config.inputs.routes![0]!.file, resolve('/sources/arcgis/GW_ROUTE.geojson'));
		assert.equal(loaded.config.inputs.buildings![0]!.file, resolve('/sources/arcgis/GW_FP_GROSS_AREA.geojson'));
		assert.deepEqual(loaded.layers, ['buildings', 'hallways', 'routes', 'differentLevel']);
		assert.equal(loaded.config.fetch?.arcgis?.layers.length, 17);
		assert.equal(loaded.config.fetch?.webMapSketches?.length, 1);
		assert.deepEqual(loaded.fields.routes.featureId, { field: 'OBJECTID' });
	});

	it('rejects an unknown preset', async () => {
		const found = await problems({ ...minimal(), preset: 'nowhere' });
		assert.match(found[0]!, /preset "nowhere" does not exist \(available: umn\)/);
	});
});

describe('loadConfig', () => {
	it('reads a file and reports invalid JSON', async () => {
		const path = join(dir, 'campus-map.config.json');
		await writeFile(path, JSON.stringify(minimal()));
		assert.equal((await loadConfig(path)).baseDir, dir);
		await writeFile(path, '{ not json');
		await assert.rejects(loadConfig(path), (error: ConfigError) => /not valid JSON/.test(error.problems[0]!));
	});
});
