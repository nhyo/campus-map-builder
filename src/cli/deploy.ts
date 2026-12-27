import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { CONFIG_FILE_NAME, loadConfig } from '../config/load.ts';
import { both, type Bilingual } from '../text.ts';
import { EXIT, UsageError, print, t, versions, type CommonOptions } from './common.ts';
import { configuredFiles } from './create.ts';

export const HOSTS = ['github', 'vercel', 'netlify'] as const;
export type Host = (typeof HOSTS)[number];

const packageUrl = (version: string) => `https://github.com/nhyo/campus-map-builder/releases/download/v${version}/campus-map-builder-${version}.tgz`;
const PACKAGE_URL = /https:\/\/github\.com\/nhyo\/campus-map-builder\/releases\/download\/v[^/\s"']+\/campus-map-builder-[^/\s"']+\.tgz/g;

export interface DeploySettings {
	/** Version of this tool that the host runs. */
	version: string;
	/** Config file name, when it is not the default one. */
	config?: string;
	/** The built site, from the config's folder. */
	siteDir: string;
	/** The config's folder, from the top of the repository; empty at the top. */
	folder: string;
}

/** What the host needs to build the site from the data on every push. */
export function hostFile(host: Host, { version, config, siteDir, folder }: DeploySettings): string {
	const option = config ? ` --config ${config}` : '';
	const build = `campus-map-builder build${option}`;
	const site = `campus-map-builder site --build${option}`;
	const once = `npx --yes --package=${packageUrl(version)} -c "${build} && ${site}"`;
	const quoted = JSON.stringify;
	if (host === 'vercel') {
		return `${JSON.stringify({ $schema: 'https://openapi.vercel.sh/vercel.json', framework: null, installCommand: '', buildCommand: once, outputDirectory: siteDir }, null, 2)}\n`;
	}
	if (host === 'netlify') {
		return `# Builds the map from the data in this folder on every push. Written by campus-map-builder deploy.
[build]
command = ${quoted(once)}
publish = ${quoted(siteDir)}

[build.environment]
NODE_VERSION = "24"
`;
	}
	return `# Builds the map from the data in this repository and publishes it on GitHub Pages.
# Written by campus-map-builder deploy.
name: Deploy map

on:
  push:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
${folder ? `    defaults:\n      run:\n        working-directory: ${quoted(folder)}\n` : ''}    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          package-manager-cache: false
      # Fails when Pages is off: Settings > Pages > Source: GitHub Actions.
      - uses: actions/configure-pages@v6
        id: pages
      - run: npm install --global ${packageUrl(version)}
      - run: ${build}
      - run: ${site}
        env:
          BASE_PATH: \${{ steps.pages.outputs.base_path }}
      - uses: actions/upload-pages-artifact@v5
        with:
          path: ${quoted(folder ? `${folder}/${siteDir}` : siteDir)}
      - uses: actions/deploy-pages@v5
        id: deployment
`;
}

/** The repository around a folder, or the folder itself while there is none. */
function repositoryOf(folder: string): string {
	for (let dir = folder; ; dir = dirname(dir)) {
		if (existsSync(join(dir, '.git'))) return dir;
		if (dirname(dir) === dir) return folder;
	}
}

const between = (from: string, to: string) => relative(from, to).replaceAll('\\', '/');
const outside = (path: string) => path.startsWith('../') || path === '..' || /^([a-z]:|\/)/i.test(path);

/** Files the host would not find: outside the repository, or spelled in another case than on disk. */
function unreachable(files: Iterable<string>, root: string): Bilingual[] {
	const realRoot = realpathSync.native(root);
	const problems: Bilingual[] = [];
	for (const file of files) {
		if (!existsSync(file)) continue;
		const path = between(root, file);
		const real = between(realRoot, realpathSync.native(file));
		if (outside(path)) problems.push(both(`${file} 不在 ${root} 里，平台上没有这个文件：移进来，再改配置`, `${file} is not in ${root}, so the host will not have it: move it there and change the config`));
		else if (path !== real && path.toLowerCase() === real.toLowerCase()) problems.push(both(`配置里写的是 ${path}，实际文件是 ${real}：平台区分大小写，请改成一致`, `the config says ${path} but the file is ${real}: the host tells upper from lower case, so make them the same`));
	}
	return problems;
}

type Change = 'created' | 'updated' | 'unchanged';

/** A file from an earlier run only gets the new version, so that changes made by hand stay. */
async function writeHostFile(path: string, content: string, version: string): Promise<Change> {
	if (!existsSync(path)) {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, content);
		return 'created';
	}
	const before = await readFile(path, 'utf8');
	if (!before.match(PACKAGE_URL)) {
		throw new UsageError(both(`${path} 已经存在，不是这个命令写的，没有改动。先移走它再运行；要合并时，再把原来的设置抄回去。`, `${path} exists and was not written by this command; nothing was changed. Move it away and run this again, then copy your own settings back in.`));
	}
	const after = before.replace(PACKAGE_URL, packageUrl(version));
	if (after === before) return 'unchanged';
	await writeFile(path, after);
	return 'updated';
}

/** Keeps the build output out of the repository. */
async function ignore(folder: string, outputDir: string): Promise<Change> {
	const path = join(folder, '.gitignore');
	const before = existsSync(path) ? await readFile(path, 'utf8') : '';
	if (before.split(/\r?\n/).some((line) => line.trim().replace(/^\/|\/$/g, '') === outputDir)) return 'unchanged';
	await writeFile(path, `${before}${before && !before.endsWith('\n') ? '\n' : ''}/${outputDir}/\n`);
	return before ? 'updated' : 'created';
}

export async function runDeploy(options: CommonOptions, host: string | undefined): Promise<number> {
	const L = options.lang;
	if (!HOSTS.includes(host as Host)) throw new UsageError(both(`deploy 需要平台名称：${HOSTS.join('、')}`, `deploy needs the host: ${HOSTS.join(', ')}`));
	if (Object.keys(options.vars).length) throw new UsageError(both('deploy 不用 --var：平台上没有这些值，请写进配置的 vars', 'deploy takes no --var: the host would not have these values; put them in vars in the config'));
	const file = resolve(options.config);
	const loaded = await loadConfig(file);
	const folder = loaded.baseDir;
	const root = repositoryOf(folder);
	const name = basename(file);
	const outputDir = between(folder, loaded.outputDir);
	const problems = unreachable(new Set([file, ...configuredFiles({ ...loaded.config, fetch: null }, folder)]), root);
	if (outside(outputDir) || !outputDir) problems.push(both('output.dir 必须是配置所在文件夹里的一个子文件夹', 'output.dir must be a folder inside the folder of the config'));
	if (!/^[\w.-]+$/.test(name)) problems.push(both(`配置文件名 ${name} 只能有字母、数字、点、横线和下划线`, `the config file name ${name} may only have letters, digits, dots, hyphens and underscores`));
	if (problems.length) throw new UsageError(both(problems.map((p) => p['zh-CN']).join('\n'), problems.map((p) => p.en).join('\n')));

	const inRepository = between(root, folder);
	const { builder } = versions();
	const target = host === 'github' ? join(root, '.github', 'workflows', 'deploy-map.yml') : join(folder, host === 'vercel' ? 'vercel.json' : 'netlify.toml');
	const content = hostFile(host as Host, { version: builder, config: name === CONFIG_FILE_NAME ? undefined : name, siteDir: `${outputDir}/site/build`, folder: inRepository });
	const files = [
		{ path: target, change: await writeHostFile(target, content, builder) },
		{ path: join(folder, '.gitignore'), change: await ignore(folder, outputDir) }
	];
	if (options.json) {
		print(JSON.stringify({ command: 'deploy', ok: true, host, repository: root, folder: inRepository, builderVersion: builder, files: files.map(({ path, change }) => ({ file: path, change })) }, null, 2));
		return EXIT.ok;
	}
	const words: Record<Change, [string, string]> = { created: ['已生成', 'Created'], updated: ['已更新', 'Updated'], unchanged: ['没有变化', 'Unchanged:'] };
	for (const { path, change } of files) print(`${t(L, ...words[change])} ${between(process.cwd(), path) || path}`);
	const where = inRepository ? both(`，根目录（Root/Base directory）填 ${inRepository}`, `, with ${inRepository} as its root (base) directory`) : both('', '');
	const next: Record<Host, Bilingual> = {
		github: both('在 GitHub 仓库的 Settings > Pages 里，把 Source 选为 GitHub Actions，再推送 main 分支', 'In the GitHub repository, set Settings > Pages > Source to GitHub Actions, then push the main branch'),
		vercel: both(`把仓库推送到 GitHub 等平台，在 Vercel 新建项目并导入它${where['zh-CN']}，其他设置不用改`, `Push the repository, then make a new project from it in Vercel${where.en}; leave the other settings alone`),
		netlify: both(`把仓库推送到 GitHub 等平台，在 Netlify 新建项目并导入它${where['zh-CN']}，其他设置不用改`, `Push the repository, then make a new project from it in Netlify${where.en}; leave the other settings alone`)
	};
	print(t(L, `\n接下来（只做一次）：${next[host as Host]['zh-CN']}。\n以后每次推送，平台都会重新生成数据和网站。`, `\nNext, once: ${next[host as Host].en}.\nFrom then on every push rebuilds the data and the site.`));
	print(t(L, '注意：配置和原始数据要一起提交；仓库公开时，原始数据也就公开了，先确认许可。', 'Note: commit the config and the source data as well. In a public repository the source data is public too, so check its license first.'));
	return EXIT.ok;
}
