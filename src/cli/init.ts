import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { CONFIG_FILE_NAME, readPreset } from '../config/load.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, t, type CommonOptions } from './common.ts';

export const CONFIG_SCHEMA_URL = 'https://raw.githubusercontent.com/nhyo/campus-map-builder/main/schemas/config.schema.json';

/** Where `fetch` writes by default; the start value of a preset's path variables. */
const SOURCES_DIR = 'sources';

/** The config `init` writes. With a preset it holds only what differs from the preset. */
export async function starterConfig(folderName: string, extra: { preset?: string; name?: string }): Promise<Record<string, unknown>> {
	if (extra.preset) {
		const preset = await readPreset(extra.preset);
		const given = (preset.vars ?? {}) as Record<string, string>;
		const used = new Set([...JSON.stringify(preset).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!));
		const vars = Object.fromEntries([...used].filter((name) => !(name in given)).map((name) => [name, SOURCES_DIR]));
		return {
			$schema: CONFIG_SCHEMA_URL,
			preset: extra.preset,
			...(Object.keys(vars).length ? { vars } : {}),
			...(extra.name ? { network: { name: extra.name } } : {}),
			output: { dir: 'out' }
		};
	}
	return {
		$schema: CONFIG_SCHEMA_URL,
		network: { name: extra.name ?? folderName },
		inputs: {},
		output: { dir: 'out' }
	};
}

export async function runInit(options: CommonOptions, dir: string | undefined, extra: { preset?: string; name?: string }): Promise<number> {
	const L = options.lang;
	if (extra.name !== undefined && !extra.name.trim()) throw new UsageError(both('--name 不能为空', '--name must not be empty'));
	const target = resolve(dir ?? '.');
	const file = join(target, CONFIG_FILE_NAME);
	if (existsSync(file)) {
		throw new UsageError(both(`${file} 已经存在，没有改动。`, `${file} already exists; nothing was changed.`));
	}
	const config = await starterConfig(basename(target) || 'Campus Map', { preset: extra.preset, name: extra.name?.trim() });
	await mkdir(target, { recursive: true });
	await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' });
	if (options.json) {
		print(JSON.stringify({ command: 'init', ok: true, config: file, preset: extra.preset ?? null }, null, 2));
		return EXIT.ok;
	}
	const shown = relative(process.cwd(), file) || file;
	print(t(L, `已生成 ${shown}`, `Created ${shown}`));
	if (!extra.preset && !extra.name) print(t(L, `网络名称暂用文件夹名，可以在 network.name 里改。`, 'The network is named after the folder; change it in network.name.'));
	print(
		extra.preset
			? t(L, `下一步：fetch --config ${shown}，再 build --config ${shown}`, `Next: fetch --config ${shown}, then build --config ${shown}`)
			: t(L, `下一步：inspect <GeoJSON 文件> --config ${shown} --write`, `Next: inspect <GeoJSON files> --config ${shown} --write`)
	);
	return EXIT.ok;
}
