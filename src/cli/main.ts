#!/usr/bin/env node
// campus-map-builder command line.
//
//   build     display data (and, from phase 2, routing data) + report
//   validate  JSON Schemas + validateRouteData on a finished data set
//   site      generate the SvelteKit site (optionally build it)
//
// Exit codes: 0 ok, 1 the data has errors, 2 configuration or usage error.

import { parseArgs } from 'node:util';
import { ConfigError } from '../config/load.ts';
import { runBuild } from './build.ts';
import { runSite } from './site.ts';
import { runValidate } from './validate.ts';
import { runFetchCommand } from './fetch.ts';
import { runCompare } from './compare.ts';
import { EXIT, UsageError, type CommonOptions } from './common.ts';

const USAGE = `campus-map-builder <command> [options]

Commands:
  build      Build the data set and its report from campus-map.config.json
  validate   Check a data set with the JSON Schemas and validateRouteData
  site       Generate the static map site (add --build to build it)
  fetch      Download the sources of the config's fetch section (raw snapshots + index.json)
  compare    Compare two data sets: compare <A> <B> (display, routing, planned routes)

Options:
  --config <path>     Config file (default: ./campus-map.config.json)
  --var NAME=value    Value for \${NAME} in file paths (repeatable)
  --lang zh-CN|en     Language of the report and messages (default: zh-CN)
  --json              Print a machine-readable result
  --data <dir>        validate: data set folder (default: the config's output)
  --bounds s,w,n,e    validate: coordinate box (default: data extent + 300 m)
  --out <path>        site: output folder (default: <output>/site);
                      fetch: output folder (default: sources/ next to the config)
  --only a,b          fetch: only these sources (index.json keeps the others)
  --dry-run           fetch: list what would be downloaded
  --routes <file>     compare: JSON list of routes to plan on both data sets
  --sample <n>        compare: also plan n random building pairs (--seed, default 1)
  --out <dir>         compare: write comparison.md and comparison.json there
  --display-only      build: display data only, no routing data
  --build             site: also run npm install and npm run build
  -h, --help          Show this help
`;

function parseVars(values: string[] | undefined): Record<string, string> {
	const vars: Record<string, string> = {};
	for (const item of values ?? []) {
		const eq = item.indexOf('=');
		if (eq <= 0) throw new UsageError(`--var needs NAME=value, got "${item}"`);
		vars[item.slice(0, eq)] = item.slice(eq + 1);
	}
	return vars;
}

async function main(argv: string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			config: { type: 'string', default: 'campus-map.config.json' },
			var: { type: 'string', multiple: true },
			lang: { type: 'string', default: 'zh-CN' },
			json: { type: 'boolean', default: false },
			data: { type: 'string' },
			bounds: { type: 'string' },
			out: { type: 'string' },
			only: { type: 'string' },
			routes: { type: 'string' },
			sample: { type: 'string' },
			seed: { type: 'string' },
			'dry-run': { type: 'boolean', default: false },
			build: { type: 'boolean', default: false },
			'display-only': { type: 'boolean', default: false },
			help: { type: 'boolean', short: 'h', default: false }
		}
	});
	const [command] = positionals;
	if (values.help || !command) {
		process.stdout.write(USAGE);
		return command || values.help ? EXIT.ok : EXIT.usage;
	}
	if (values.lang !== 'zh-CN' && values.lang !== 'en') throw new UsageError('--lang must be zh-CN or en');
	const common: CommonOptions = {
		config: values.config,
		vars: parseVars(values.var),
		lang: values.lang,
		json: values.json
	};
	switch (command) {
		case 'build':
			return runBuild(common, { displayOnly: values['display-only'] });
		case 'validate':
			return runValidate(common, { data: values.data, bounds: values.bounds });
		case 'site':
			return runSite(common, { out: values.out, build: values.build });
		case 'compare':
			return runCompare(common, positionals.slice(1), { routes: values.routes, sample: values.sample, seed: values.seed, out: values.out });
		case 'fetch':
			return runFetchCommand(common, { out: values.out, only: values.only, dryRun: values['dry-run'] });
		default:
			throw new UsageError(`unknown command "${command}"`);
	}
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(error: unknown) => {
		if (error instanceof ConfigError) {
			process.stderr.write(`${error.message}\n`);
		} else if (error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
			process.stderr.write(`${(error as Error).message}\n\n${USAGE}`);
		} else {
			process.stderr.write(`${(error as Error).stack ?? String(error)}\n`);
			process.exitCode = 3;
			return;
		}
		process.exitCode = EXIT.usage;
	}
);
