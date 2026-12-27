// `deploy` writes the settings of a host; nothing here goes online.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hostFile } from '../../src/cli/deploy.ts';

const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cmb-deploy-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const deploy = (folder: string, ...args: string[]) =>
	new Promise<{ code: number; out: string }>((done) => {
		execFile(process.execPath, [fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url)), 'deploy', ...args, '--lang', 'en'], { cwd: join(dir, folder) }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, out: stdout + stderr }));
	});
async function project(folder: string, config: Record<string, unknown> = {}, file = 'raw/buildings.geojson') {
	await mkdir(join(dir, folder, 'raw'), { recursive: true });
	await writeFile(join(dir, folder, 'raw/buildings.geojson'), '{"type":"FeatureCollection","features":[]}');
	await writeFile(join(dir, folder, 'campus-map.config.json'), JSON.stringify({ network: { name: 'T' }, inputs: { buildings: [{ file }] }, layers: { buildings: { fields: { buildingId: 'id', floor: { const: 'unspecified' } } } }, output: { dir: 'out' }, ...config }));
}
const read = (path: string) => readFile(join(dir, path), 'utf8');

describe('deploy', () => {
	it('writes the workflow at the top of the repository', async () => {
		await project('repo/maps/north');
		await mkdir(join(dir, 'repo/.git'));
		await writeFile(join(dir, 'repo/maps/north/.gitignore'), 'notes.txt');
		const { code, out } = await deploy('repo/maps/north', 'github');
		assert.equal(code, 0, out);
		const workflow = await read('repo/.github/workflows/deploy-map.yml');
		assert.match(workflow, /working-directory: "maps\/north"/);
		assert.match(workflow, /path: "maps\/north\/out\/site\/build"/);
		assert.ok(workflow.includes(`/v${version}/campus-map-builder-${version}.tgz`));
		assert.equal(await read('repo/maps/north/.gitignore'), 'notes.txt\n/out/\n');
	});

	it('writes vercel.json and netlify.toml next to the config', async () => {
		await project('plain');
		for (const host of ['vercel', 'netlify']) assert.equal((await deploy('plain', host)).code, 0);
		const vercel = JSON.parse(await read('plain/vercel.json'));
		assert.equal(vercel.outputDirectory, 'out/site/build');
		assert.match(vercel.buildCommand, /^npx --yes --package=\S+ -c "campus-map-builder build && campus-map-builder site --build"$/);
		assert.match(await read('plain/netlify.toml'), /publish = "out\/site\/build"/);
		assert.equal(await read('plain/.gitignore'), '/out/\n');
	});

	it('stays within the 256 characters Vercel allows', () => {
		const { buildCommand } = JSON.parse(hostFile('vercel', { version: '10.10.10', siteDir: 'out/site/build', folder: '' }));
		assert.ok(buildCommand.length <= 256, String(buildCommand.length));
	});

	it('only changes the version when run again, and leaves files of others alone', async () => {
		await project('again');
		await deploy('again', 'github');
		const path = join(dir, 'again/.github/workflows/deploy-map.yml');
		const first = await readFile(path, 'utf8');
		await writeFile(path, first.replaceAll(version, '0.1.0').replace('[main, master]', '[release]'));
		assert.match((await deploy('again', 'github')).out, /Updated \.github/);
		assert.equal(await readFile(path, 'utf8'), first.replace('[main, master]', '[release]'));
		assert.match((await deploy('again', 'github')).out, /Unchanged: \.github/);
		await writeFile(join(dir, 'again/vercel.json'), '{}');
		const { code, out } = await deploy('again', 'vercel');
		assert.equal(code, 2);
		assert.match(out, /was not written by this command/);
		assert.equal(await read('again/vercel.json'), '{}');
	});

	it('stops when the host would lack a file', async () => {
		await project('data');
		await project('far', {}, '../data/raw/buildings.geojson');
		const far = await deploy('far', 'vercel');
		assert.equal(far.code, 2);
		assert.match(far.out, /the host will not have it/);
		assert.ok(!existsSync(join(dir, 'far/vercel.json')));
		await project('wide', { output: { dir: '../elsewhere' } });
		assert.match((await deploy('wide', 'vercel')).out, /output\.dir must be/);
	});

	it('notices names in another case', { skip: process.platform !== 'win32' }, async () => {
		await project('case', {}, 'RAW/Buildings.geojson');
		assert.match((await deploy('case', 'netlify')).out, /the config says RAW\/Buildings\.geojson but the file is raw\/buildings\.geojson/);
	});

	it('names the hosts it knows', async () => {
		const { code, out } = await deploy('plain', 'heroku');
		assert.equal(code, 2);
		assert.match(out, /github, vercel, netlify/);
	});
});
