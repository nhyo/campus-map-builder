// The documentation follows the code: examples are valid configs, every option is
// described in both languages, defaults match and links lead somewhere.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigError, deepMerge, resolveConfig } from '../../src/config/load.ts';
import { DEFAULT_ESTIMATES, DEFAULT_THRESHOLDS, PROJECT_RULE_NAMES } from '../../src/routing/settings.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n');
const examples = (text: string): any[] => [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
const LANGS = ['zh-CN', 'en-US'];
const PAGES = ['quick-start', 'indoor-lines', 'configuration', 'rules', 'deployment', 'commands', 'integration'];
const schema = JSON.parse(read('schemas/config.schema.json'));

const minimal = {
	network: { name: 'Docs' },
	inputs: { routes: [{ file: 'r.geojson' }], buildings: [{ file: 'b.geojson' }] },
	fields: { buildingId: 'B', floor: 'F', featureId: 'ID' }
};

for (const lang of LANGS) {
	describe(`docs ${lang}`, () => {
		it('has only valid config examples', async () => {
			for (const page of ['indoor-lines', 'configuration', 'rules']) {
				for (const example of examples(read(`docs/${lang}/${page}.md`))) {
					try {
						await resolveConfig(deepMerge(minimal, example), root);
					} catch (error) {
						if (!(error instanceof ConfigError)) throw error;
						// The example lookup file does not exist here; anything else is a mistake.
						const real = error.problems.filter((p) => !/^lookups\.\w+: the file does not exist/.test(p));
						assert.deepEqual(real, [], JSON.stringify(example));
					}
				}
			}
		});
		it('describes every option', () => {
			const text = read(`docs/${lang}/configuration.md`);
			const missing = (keys: string[]) => keys.filter((key) => !text.includes(`\`${key}`) && !text.includes(`.${key}\``));
			assert.deepEqual(missing(Object.keys(schema.properties)), []);
			assert.deepEqual(missing(Object.keys(schema.properties.site.properties)), []);
			assert.deepEqual(missing(Object.keys(schema.properties.routing.properties)), []);
			assert.deepEqual(missing(Object.keys(schema.properties.routing.properties.sources.properties)), []);
		});
		it('gives the real rules, thresholds and estimates', () => {
			const text = read(`docs/${lang}/rules.md`);
			for (const rule of PROJECT_RULE_NAMES) assert.ok(text.includes(`| \`${rule}\` |`), rule);
			for (const [key, value] of Object.entries({ ...DEFAULT_THRESHOLDS, ...DEFAULT_ESTIMATES })) assert.ok(text.includes(`| \`${key}\` | ${value} |`), key);
		});
	});
}

describe('docs links and languages', () => {
	it('has no broken relative link', () => {
		const files = ['README.md', 'README.en.md', 'AI.md', 'FIND_MAP_DATA_PROMPT.md', ...LANGS.flatMap((lang) => PAGES.map((page) => `docs/${lang}/${page}.md`))];
		for (const file of files) {
			for (const [, target] of read(file).matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)) {
				assert.ok(existsSync(resolve(root, dirname(file), target!)), `${file}: ${target}`);
			}
		}
	});
	it('shows how to use the data in umn-campus-map, away from its default campus', () => {
		const code = (file: string) => /```svelte\n([\s\S]*?)```/.exec(read(file))?.[1] ?? '';
		for (const file of LANGS.map((lang) => `docs/${lang}/integration.md`)) {
			for (const part of ['/data/build.json', '/data/routing/manifest.json', '{bounds}', '{center}', 'plannedRoute=', 'gopherWayMode']) assert.ok(code(file).includes(part), `${file}: ${part}`);
		}
	});
	it('uses the same examples in both languages', () => {
		for (const page of PAGES) assert.deepEqual(examples(read(`docs/zh-CN/${page}.md`)), examples(read(`docs/en-US/${page}.md`)), page);
	});
});
