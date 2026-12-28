#!/usr/bin/env node
// campus-map-builder command line.
//
//   create    all steps at once: from a folder of data to a site
//   init      write a starter config
//   inspect   show the fields of map files and draft their mapping
//   fetch     download the configured sources
//   names     sort out buildings without a name
//   build     display data, routing data and report
//   validate  JSON Schemas + validateRouteData on a finished data set
//   site      generate the SvelteKit site (optionally build it)
//   deploy    write the settings a host needs to publish the site on every push
//   compare   compare two data sets
//
// Exit codes: 0 ok, 1 the data has errors, 2 configuration or usage error, 3 internal error.

import { parseArgs } from 'node:util';
import { CONFIG_FILE_NAME, ConfigError } from '../config/load.ts';
import { runBuild } from './build.ts';
import { runSite } from './site.ts';
import { runValidate } from './validate.ts';
import { runFetchCommand } from './fetch.ts';
import { runCompare } from './compare.ts';
import { runDeploy } from './deploy.ts';
import { runCreate } from './create.ts';
import { runInit } from './init.ts';
import { runInspect } from './inspect.ts';
import { runNames } from './names.ts';
import type { Lang } from '../report/issues.ts';
import { both, closest, type Bilingual } from '../text.ts';
import { EXIT, versions, UsageError, type CommonOptions } from './common.ts';

const USAGE: Bilingual = both(
	`campus-map-builder <命令> [选项]

命令：
  create <文件夹>       一步完成：识别文件夹里的数据，生成数据和网站（--name）
  init [目录]           新建 campus-map.config.json（--preset、--name）
  inspect <文件...>     查看地图文件的字段并起草映射（--layer、--write）
  fetch                 抓取配置 fetch 一节列出的数据源
  names                 整理没有名称的 OSM 建筑，核对楼名来源（--write）
  build                 生成数据和报告
  validate              用 JSON Schema 和 validateRouteData 检查数据
  site                  生成静态地图网站（加 --build 同时构建）
  deploy <平台>         写好自动部署配置：github（Pages）、vercel、netlify
  compare <A> <B>       比较两份数据：显示、路线文件、规划结果

通用选项：
  --config <路径>       配置文件（默认 ./campus-map.config.json）
  --var NAME=value      文件路径里 \${NAME} 的值（可重复）
  --lang zh-CN|en       报告和消息的语言（默认 zh-CN）
  --json                输出机器可读的结果
  -h, --help            显示本说明
  -v, --version         显示版本

各命令的选项：
  create    --name <名称>          网络名称和网站标题
            --no-build             只生成网站项目，不运行 npm
  init      --preset <名称>        以内置预设为基础，例如 umn
            --name <名称>          网络名称（默认用文件夹名）
  inspect   --layer <图层>         指定图层：buildings、hallways、routes、differentLevel，
                                   或路线数据：outdoor、entrances、elevators、stairs
            --write                把草稿写进配置（只补空缺）
  fetch     --out <目录>           输出目录（默认配置旁边的 sources/）
            --only a,b             只抓这些数据源
            --dry-run              只列出要抓取的内容
  names     --write                写出 sources/names.json、names-pending.json 和 names-check.json，并接进配置
  build     --display-only         只生成显示数据
  validate  --data <目录>          数据目录（默认用配置的输出目录）
            --bounds 南,西,北,东   坐标范围（默认用生成时的范围，没有就取数据范围外扩 300 米）
  site      --out <目录>           输出目录（默认 <输出>/site）
            --build                同时运行 npm install 和 npm run build
  compare   --routes <文件>        两边都要规划的路线（JSON）
            --sample <n>           另外规划 n 对随机建筑（--seed，默认 1）
            --out <目录>           写出 comparison.md 和 comparison.json

退出码：0 成功，1 数据有错误，2 配置或参数错误，3 程序内部错误
`,
	`campus-map-builder <command> [options]

Commands:
  create <folder>       All steps at once: recognise the data in a folder, build the data and the site (--name)
  init [dir]            Create campus-map.config.json (--preset, --name)
  inspect <file...>     Show the fields of map files and draft their mapping (--layer, --write)
  fetch                 Download the sources in the config's fetch section
  names                 Sort out OSM buildings without a name and check name sources (--write)
  build                 Build the data set and its report
  validate              Check a data set with the JSON Schemas and validateRouteData
  site                  Generate the static map site (add --build to build it)
  deploy <host>         Set up publishing on every push: github (Pages), vercel, netlify
  compare <A> <B>       Compare two data sets: display, routing files, planned routes

Common options:
  --config <path>       Config file (default: ./campus-map.config.json)
  --var NAME=value      Value for \${NAME} in file paths (repeatable)
  --lang zh-CN|en       Language of the report and messages (default: zh-CN)
  --json                Print a machine-readable result
  -h, --help            Show this help
  -v, --version         Show the version

Options per command:
  create    --name <name>          Network name and site title
            --no-build             Only generate the site project; do not run npm
  init      --preset <name>        Start from a built-in preset, for example umn
            --name <name>          Network name (default: the folder name)
  inspect   --layer <layer>        Layer of the files: buildings, hallways, routes, differentLevel,
                                   or routing data: outdoor, entrances, elevators, stairs
            --write                Add the draft to the config (only fills gaps)
  fetch     --out <dir>            Output folder (default: sources/ next to the config)
            --only a,b             Only these sources
            --dry-run              List what would be downloaded
  names     --write                Save sources/names.json, names-pending.json and names-check.json; connect the config
  build     --display-only         Display data only
  validate  --data <dir>           Data set folder (default: the config's output)
            --bounds s,w,n,e       Coordinate box (default: the one from build, or data extent + 300 m)
  site      --out <dir>            Output folder (default: <output>/site)
            --build                Also run npm install and npm run build
  compare   --routes <file>        Routes to plan on both data sets (JSON)
            --sample <n>           Also plan n random building pairs (--seed, default 1)
            --out <dir>            Write comparison.md and comparison.json there

Exit codes: 0 ok, 1 the data has errors, 2 configuration or usage error, 3 internal error
`
);

const COMMANDS = ['create', 'init', 'inspect', 'fetch', 'names', 'build', 'validate', 'site', 'deploy', 'compare'];

function parseVars(values: string[] | undefined): Record<string, string> {
	const vars: Record<string, string> = {};
	for (const item of values ?? []) {
		const eq = item.indexOf('=');
		if (eq <= 0) throw new UsageError(both(`--var 的写法是 NAME=value，收到的是 "${item}"`, `--var needs NAME=value, got "${item}"`));
		vars[item.slice(0, eq)] = item.slice(eq + 1);
	}
	return vars;
}

async function main(argv: string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			config: { type: 'string', default: CONFIG_FILE_NAME },
			var: { type: 'string', multiple: true },
			lang: { type: 'string', default: 'zh-CN' },
			json: { type: 'boolean', default: false },
			data: { type: 'string' },
			bounds: { type: 'string' },
			out: { type: 'string' },
			only: { type: 'string' },
			preset: { type: 'string' },
			name: { type: 'string' },
			layer: { type: 'string' },
			write: { type: 'boolean', default: false },
			routes: { type: 'string' },
			sample: { type: 'string' },
			seed: { type: 'string' },
			'dry-run': { type: 'boolean', default: false },
			build: { type: 'boolean', default: false },
			'no-build': { type: 'boolean', default: false },
			'display-only': { type: 'boolean', default: false },
			help: { type: 'boolean', short: 'h', default: false },
			version: { type: 'boolean', short: 'v', default: false }
		}
	});
	const [command] = positionals;
	if (values.version) {
		process.stdout.write(`${versions().builder}\n`);
		return EXIT.ok;
	}
	if (values.help || !command) {
		process.stdout.write(USAGE[values.lang === 'en' ? 'en' : 'zh-CN']);
		return command || values.help ? EXIT.ok : EXIT.usage;
	}
	if (values.lang !== 'zh-CN' && values.lang !== 'en') throw new UsageError(both('--lang 只能是 zh-CN 或 en', '--lang must be zh-CN or en'));
	const common: CommonOptions = {
		config: values.config,
		vars: parseVars(values.var),
		lang: values.lang,
		json: values.json
	};
	switch (command) {
		case 'create':
			if (values.config !== CONFIG_FILE_NAME) throw new UsageError(both('create 不用 --config：配置放在数据文件夹里', 'create takes no --config: the config is kept in the data folder'));
			return runCreate(common, positionals[1], { name: values.name, siteBuild: !values['no-build'] });
		case 'init':
			return runInit(common, positionals[1], { preset: values.preset, name: values.name });
		case 'inspect':
			return runInspect(common, positionals.slice(1), { layer: values.layer, write: values.write });
		case 'names':
			return runNames(common, { write: values.write });
		case 'build':
			return runBuild(common, { displayOnly: values['display-only'] });
		case 'validate':
			return runValidate(common, { data: values.data, bounds: values.bounds });
		case 'site':
			return runSite(common, { out: values.out, build: values.build });
		case 'deploy':
			return runDeploy(common, positionals[1]);
		case 'compare':
			return runCompare(common, positionals.slice(1), { routes: values.routes, sample: values.sample, seed: values.seed, out: values.out });
		case 'fetch':
			return runFetchCommand(common, { out: values.out, only: values.only, dryRun: values['dry-run'] });
		default: {
			const hint = closest(command, COMMANDS);
			throw new UsageError(
				both(
					`没有 "${command}" 这个命令${hint ? `，是不是 ${hint}？` : ''}`,
					`unknown command "${command}"${hint ? `; did you mean ${hint}?` : ''}`
				)
			);
		}
	}
}

/** Prints a failure in the language asked for; with --json as an object on stdout. */
function fail(error: unknown, argv: string[]): number {
	const at = argv.indexOf('--lang');
	const lang: Lang = argv.includes('--lang=en') || (at >= 0 && argv[at + 1] === 'en') ? 'en' : 'zh-CN';
	const parseError = (error as { code?: string } | null)?.code?.startsWith('ERR_PARSE_ARGS');
	let kind: 'config' | 'usage' | 'internal';
	let problems: string[];
	let text: string;
	if (error instanceof ConfigError) {
		kind = 'config';
		problems = error.localized.map((p) => p[lang]);
		text = error.text(lang);
	} else if (error instanceof UsageError || parseError) {
		kind = 'usage';
		const message = error instanceof UsageError ? error.text[lang] : (error as Error).message;
		problems = [message];
		text = `${message}\n${lang === 'en' ? 'Run with --help for the commands and options.' : '加 --help 查看命令和选项。'}`;
	} else {
		kind = 'internal';
		problems = [(error as Error)?.message ?? String(error)];
		text = (error as Error)?.stack ?? String(error);
	}
	if (argv.includes('--json')) process.stdout.write(`${JSON.stringify({ ok: false, error: { kind, problems } }, null, 2)}\n`);
	else process.stderr.write(`${text}\n`);
	return kind === 'internal' ? 3 : EXIT.usage;
}

const argv = process.argv.slice(2);
main(argv).then(
	(code) => {
		process.exitCode = code;
	},
	(error: unknown) => {
		process.exitCode = fail(error, argv);
	}
);
