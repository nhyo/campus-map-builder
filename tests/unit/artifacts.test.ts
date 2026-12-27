import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listArtifactFiles, logicalPath, portablePath, portableSiblingIndex } from '../../src/cli/artifacts.ts';
import { runBuild } from '../../src/cli/build.ts';
import { runValidate } from '../../src/cli/validate.ts';

let dir: string;

before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-artifacts-'));
	await mkdir(join(dir, 'raw'));
	await writeFile(
		join(dir, 'campus-map.config.json'),
		JSON.stringify({
			network: { name: 'Test Walk' },
			inputs: { routes: [{ file: 'raw/routes.geojson' }] },
			fields: { buildingId: 'building', floor: 'floor', featureId: 'id' },
			output: { dir: 'generated' }
		})
	);
	await writeFile(
		join(dir, 'raw/routes.geojson'),
		JSON.stringify({
			type: 'FeatureCollection',
			features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-93.0, 44.0], [-92.999, 44.0]] }, properties: { building: 'A', floor: '1', id: 'r1' } }]
		})
	);
});

after(() => rm(dir, { recursive: true, force: true }));

describe('portable build artifacts', () => {
	it('normalizes paths and lists files in stable order', async () => {
		await writeFile(join(dir, 'raw', 'index.json'), '{}');
		assert.equal(portablePath(dir, join(dir, 'raw', 'routes.geojson')), 'raw/routes.geojson');
		assert.equal(portablePath(dir, join(tmpdir(), 'outside.json')), null);
		assert.equal(logicalPath(dir, join(tmpdir(), 'data', 'sources', 'arcgis', 'routes.geojson')), 'sources/arcgis/routes.geojson');
		assert.equal(logicalPath(dir, join(tmpdir(), 'outside.json')), 'external/outside.json');
		assert.equal(portableSiblingIndex(dir, join(dir, 'raw', 'routes.geojson')), 'raw/index.json');
		assert.deepEqual(await listArtifactFiles(join(dir, 'raw')), ['index.json', 'routes.geojson']);
	});

	it('publishes a portable build manifest and validates a copied output', async () => {
		const config = join(dir, 'campus-map.config.json');
		assert.equal(await runBuild({ config, vars: {}, lang: 'en', json: false }), 0);
		const output = join(dir, 'generated');
		const info = JSON.parse(await readFile(join(output, 'build.json'), 'utf8')) as {
			format: string;
			input: { files: string[] };
			output: { displayDirectory: string; routingDirectory: string | null };
			files: string[];
		};
		assert.equal(info.format, 'campus-map-builder/build@1');
		assert.deepEqual(info.input.files, ['raw/routes.geojson']);
		assert.deepEqual(info.output, { displayDirectory: 'data/display', routingDirectory: null, siteDirectory: 'site' });
		assert.ok(info.files.includes('build.json'));
		assert.ok(info.files.includes('data/display/routes.geojson'));
		assert.ok(info.files.includes('report.json'));
		assert.ok(info.files.every((file) => !/^[A-Za-z]:[\\/]/.test(file) && !file.includes('\\')));

		const copied = join(dir, 'copied');
		await cp(output, copied, { recursive: true });
		assert.equal(await runValidate({ config, vars: {}, lang: 'en', json: true }, { data: copied }), 0);

		const previousBuildInfo = await readFile(join(output, 'build.json'), 'utf8');
		await writeFile(
			join(dir, 'raw/routes.geojson'),
			JSON.stringify({
				type: 'FeatureCollection',
				features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-93.0, 44.0], [-92.999, 44.0]] }, properties: { floor: '1', id: 'r1' } }]
			})
		);
		assert.equal(await runBuild({ config, vars: {}, lang: 'en', json: false }), 1);
		assert.equal(await readFile(join(output, 'build.json'), 'utf8'), previousBuildInfo);
	});

	it('records the hash of every input: snapshots, index and lookup tables', async () => {
		const files: Record<string, string> = {
			'raw/hashed/routes.geojson': JSON.stringify({
				type: 'FeatureCollection',
				features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-93.0, 44.0], [-92.999, 44.0]] }, properties: { building: 'A', floor: '1', id: 'r1' } }]
			}),
			'raw/hashed/index.json': '{"layers":[]}',
			'names.json': '{"A":"Hall A"}'
		};
		await mkdir(join(dir, 'raw/hashed'));
		for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
		const config = join(dir, 'hashed.config.json');
		await writeFile(
			config,
			JSON.stringify({
				network: { name: 'Test Walk' },
				inputs: { routes: [{ file: 'raw/hashed/routes.geojson' }] },
				fields: { buildingId: 'building', floor: 'floor', featureId: 'id', buildingName: { field: 'building', lookup: 'names' } },
				lookups: { names: { file: 'names.json' } },
				output: { dir: 'hashed' }
			})
		);
		assert.equal(await runBuild({ config, vars: {}, lang: 'en', json: false }), 0);
		const { input } = JSON.parse(await readFile(join(dir, 'hashed/build.json'), 'utf8'));
		assert.deepEqual(
			input.hashes,
			Object.keys(files).sort().map((file) => ({ file, sha256: createHash('sha256').update(files[file]!).digest('hex') }))
		);
	});

	it('reports lines that share an id instead of failing while building routes', async () => {
		const line = { type: 'Feature', geometry: { type: 'LineString', coordinates: [[-93.0, 44.0], [-92.999, 44.0]] }, properties: { building: 'A', floor: '1', id: 'r1' } };
		await writeFile(join(dir, 'raw/twice.geojson'), JSON.stringify({ type: 'FeatureCollection', features: [line, line] }));
		const config = join(dir, 'twice.config.json');
		await writeFile(
			config,
			JSON.stringify({
				network: { name: 'Test Walk' },
				inputs: { routes: [{ file: 'raw/twice.geojson' }] },
				fields: { buildingId: 'building', floor: 'floor', featureId: 'id' },
				routing: {},
				output: { dir: 'twice' }
			})
		);
		assert.equal(await runBuild({ config, vars: {}, lang: 'en', json: false }), 1);
		assert.match(await readFile(join(dir, 'twice', 'report.md'), 'utf8'), /duplicate-feature-id/);
	});
});
