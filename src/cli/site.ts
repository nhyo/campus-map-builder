import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { loadConfig } from '../config/load.ts';
import { folderSize, generateSite, siteConfig } from '../site/generate.ts';
import { BUILD_INFO_FILE, type BuildInfo } from './build.ts';
import { EXIT, UsageError, print, t, versions, type CommonOptions } from './common.ts';

function run(command: string, args: string[], cwd: string): Promise<number> {
	return new Promise((done, fail) => {
		// npm is a .cmd file on Windows, which needs a shell.
		const child = spawn(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
		child.on('error', fail);
		child.on('exit', (code) => done(code ?? 1));
	});
}

export async function runSite(options: CommonOptions, extra: { out?: string; build: boolean }): Promise<number> {
	const loaded = await loadConfig(options.config, { vars: options.vars });
	const infoPath = join(loaded.outputDir, BUILD_INFO_FILE);
	if (!existsSync(infoPath)) {
		throw new UsageError(t(options.lang, `没有找到 ${infoPath}，请先运行 build。`, `${infoPath} not found: run build first.`));
	}
	const info = JSON.parse(await readFile(infoPath, 'utf8')) as BuildInfo;
	const { builder } = versions();
	const config = siteConfig({
		settings: loaded.config.site ?? {},
		networkName: info.network.name,
		bounds: info.bounds,
		dataBounds: info.dataBounds,
		generatedAt: info.generatedAt,
		libraryVersion: loaded.config.site?.libraryVersion ?? info.libraryVersion,
		builderVersion: builder
	});
	const outDir = extra.out ? resolve(extra.out) : join(loaded.outputDir, 'site');
	const routingDir = join(loaded.outputDir, 'data', 'routing');
	await generateSite(outDir, config, {
		display: join(loaded.outputDir, 'data', 'display'),
		routing: info.routing && existsSync(routingDir) ? routingDir : null
	});
	const L = options.lang;
	const rel = (p: string) => relative(process.cwd(), p) || '.';
	print(t(L, `网站项目：${rel(outDir)}`, `Site project: ${rel(outDir)}`));
	if (!extra.build) {
		print(t(L, `下一步：cd ${rel(outDir)} && npm install && npm run build`, `Next: cd ${rel(outDir)} && npm install && npm run build`));
		return EXIT.ok;
	}
	for (const args of [['install', '--no-audit', '--no-fund'], ['run', 'build']]) {
		const code = await run('npm', args, outDir);
		if (code !== 0) {
			process.stderr.write(t(L, `npm ${args.join(' ')} 失败（退出码 ${code}）\n`, `npm ${args.join(' ')} failed (exit code ${code})\n`));
			return EXIT.dataErrors;
		}
	}
	const built = join(outDir, 'build');
	const size = await folderSize(built);
	const own = await folderSize(join(built, 'data'));
	print(
		t(
			L,
			`静态网站：${rel(built)}（${size.files} 个文件，${(size.bytes / 1024 / 1024).toFixed(1)} MB；其中本数据集 ${(own.bytes / 1024 / 1024).toFixed(1)} MB）`,
			`Static site: ${rel(built)} (${size.files} files, ${(size.bytes / 1024 / 1024).toFixed(1)} MB; this data set ${(own.bytes / 1024 / 1024).toFixed(1)} MB)`
		)
	);
	return EXIT.ok;
}
