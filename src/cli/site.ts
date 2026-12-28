import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { loadConfig } from '../config/load.ts';
import { LAYERS, type LayerName } from '../config/types.ts';
import { folderSize, generateSite, libraryDataInSite, siteConfig } from '../site/generate.ts';
import { WAY_NAMES_FILE } from '../routing/build.ts';
import { PROJECT_RULES } from '../routing/settings.ts';
import { BUILD_INFO_FILE, type BuildInfo } from './build.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, versions, type CommonOptions } from './common.ts';

/** With `quiet` the output is kept back and shown only when the command fails. */
function run(command: string, args: string[], cwd: string, quiet = false): Promise<number> {
	return new Promise((done, fail) => {
		const options: SpawnOptions = { cwd, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' };
		// npm is a .cmd file on Windows, which needs a shell. The arguments are fixed words, nothing to quote.
		const child = process.platform === 'win32' ? spawn([command, ...args].join(' '), { ...options, shell: true }) : spawn(command, args, options);
		const output: Buffer[] = [];
		for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk: Buffer) => output.push(chunk));
		child.on('error', fail);
		child.on('close', (code) => {
			if (code !== 0) process.stderr.write(Buffer.concat(output));
			done(code ?? 1);
		});
	});
}

export async function runSite(options: CommonOptions, extra: { out?: string; build: boolean; quiet?: boolean }): Promise<number> {
	const loaded = await loadConfig(options.config, { vars: options.vars });
	const infoPath = join(loaded.outputDir, BUILD_INFO_FILE);
	if (!existsSync(infoPath)) {
		throw new UsageError(both(`没有找到 ${infoPath}，请先运行 build。`, `${infoPath} not found: run build first.`));
	}
	const info = JSON.parse(await readFile(infoPath, 'utf8')) as BuildInfo;
	const { builder } = versions();
	const routingDir = join(loaded.outputDir, 'data', 'routing');
	const hasRouting = info.routing && existsSync(join(routingDir, 'manifest.json'));
	const rules: string[] = hasRouting ? (JSON.parse(await readFile(join(routingDir, 'manifest.json'), 'utf8')).projectRules ?? []) : [];
	const config = siteConfig({
		routing: { enabled: hasRouting, allowUnknownAccessibility: rules.includes(PROJECT_RULES.unknownAccessibilityAllowed), wayNames: Boolean(hasRouting) && existsSync(join(routingDir, WAY_NAMES_FILE)) },
		features: Object.fromEntries(LAYERS.map((layer) => [layer, info.display[layer]?.features ?? 0])) as Record<LayerName, number>,
		settings: loaded.config.site ?? {},
		networkName: info.network.name,
		bounds: info.bounds,
		dataBounds: info.displayBounds ?? info.dataBounds,
		startAt: info.startAt,
		generatedAt: info.generatedAt,
		libraryVersion: loaded.config.site?.libraryVersion ?? info.libraryVersion,
		builderVersion: builder
	});
	const outDir = extra.out ? resolve(extra.out) : join(loaded.outputDir, 'site');
	await generateSite(outDir, config, {
		display: join(loaded.outputDir, 'data', 'display'),
		routing: hasRouting ? routingDir : null
	});
	const L = options.lang;
	const rel = (p: string) => relative(process.cwd(), p) || '.';
	if (!options.json) print(t(L, `网站项目：${rel(outDir)}`, `Site project: ${rel(outDir)}`));
	if (!extra.build) {
		if (options.json) print(JSON.stringify({ command: 'site', ok: true, preset: info.preset ?? info.generator?.preset ?? null, outputDirectory: outDir, buildDirectory: null, routing: hasRouting, libraryData: [] }, null, 2));
		else print(t(L, `下一步：cd ${rel(outDir)} && npm install && npm run build`, `Next: cd ${rel(outDir)} && npm install && npm run build`));
		return EXIT.ok;
	}
	const quiet = extra.quiet || options.json;
	if (quiet && !options.json) print(t(L, '安装依赖并构建，约需一分钟……', 'Installing packages and building, about a minute …'));
	for (const args of [['install', '--no-audit', '--no-fund'], ['run', 'build']]) {
		const code = await run('npm', args, outDir, quiet);
		if (code !== 0) {
			process.stderr.write(t(L, `npm ${args.join(' ')} 失败（退出码 ${code}）\n`, `npm ${args.join(' ')} failed (exit code ${code})\n`));
			return EXIT.dataErrors;
		}
	}
	const built = join(outDir, 'build');
	const size = await folderSize(built);
	const own = await folderSize(join(built, 'data'));
	const bundled = await libraryDataInSite(built);
	if (!options.json) print(
		t(
			L,
			`静态网站：${rel(built)}（${size.files} 个文件，${(size.bytes / 1024 / 1024).toFixed(1)} MB；其中本数据集 ${(own.bytes / 1024 / 1024).toFixed(1)} MB）`,
			`Static site: ${rel(built)} (${size.files} files, ${(size.bytes / 1024 / 1024).toFixed(1)} MB; this data set ${(own.bytes / 1024 / 1024).toFixed(1)} MB)`
		)
	);
	if (bundled.length && !options.json) {
		const mb = (bundled.reduce((s, f) => s + f.bytes, 0) / 1024 / 1024).toFixed(1);
		print(
			t(
				L,
				`注意：网站里还带着 umn-campus-map 自带的 ${bundled.length} 个路线数据文件（共 ${mb} MB），这是库的路线模块打包进来的，网站不会用到它们。库新增不含数据的入口后可以去掉（见 DESIGN.md §8 第 1 条）。`,
				`Note: the site also carries ${bundled.length} routing data files of umn-campus-map itself (${mb} MB), bundled by the library's routing module; the site does not use them. They go away once the library has an entry without data (DESIGN.md §8, item 1).`
			)
		);
		for (const file of bundled) print(`  ${file.file}  ${(file.bytes / 1024).toFixed(0)} KB`);
	}
	if (options.json) print(JSON.stringify({ command: 'site', ok: true, preset: info.preset ?? info.generator?.preset ?? null, outputDirectory: outDir, buildDirectory: built, routing: hasRouting, files: size.files, bytes: size.bytes, dataFiles: own.files, dataBytes: own.bytes, libraryData: bundled }, null, 2));
	return EXIT.ok;
}
