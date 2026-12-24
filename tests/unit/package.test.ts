// What an installed package needs: compiled code and the files the code reads at run time.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

it('packs the command, presets, schemas and the site template', () => {
	const output = execFileSync('npm pack --dry-run --json --ignore-scripts', { cwd: root, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
	const files = new Set((JSON.parse(output) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path));
	for (const path of ['LICENSE', 'presets/umn/preset.json', 'schemas/config.schema.json', 'templates/site/gitignore', 'templates/site/package.json', 'templates/site/src/routes/+page.svelte']) {
		assert.ok(files.has(path), path);
	}
	const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
	assert.equal(pkg.bin['campus-map-builder'], 'dist/cli/main.js');
	assert.ok(pkg.files.includes('dist'));
	assert.equal([...files].some((path) => path.startsWith('src/') || path.startsWith('tests/')), false);
});
