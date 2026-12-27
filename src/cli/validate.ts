import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadConfig } from '../config/load.ts';
import type { Bounds } from '../config/types.ts';
import { both } from '../text.ts';
import { renderJson, renderMarkdown } from '../report/write.ts';
import { navigabilitySection } from '../validate/navigability.ts';
import { locateDataset, validateDataset } from '../validate/dataset.ts';
import { BUILD_INFO_FILE, type BuildInfo } from './build.ts';
import { EXIT, UsageError, print, type CommonOptions } from './common.ts';

function parseBounds(text: string): Bounds {
	const parts = text.split(',').map((v) => Number(v.trim()));
	if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) throw new UsageError(both('--bounds 的写法是 南,西,北,东（十进制度）', '--bounds needs south,west,north,east'));
	const [south, west, north, east] = parts as [number, number, number, number];
	if (south >= north || west >= east) throw new UsageError(both('--bounds：南要小于北，西要小于东', '--bounds: south < north and west < east'));
	return { south, west, north, east };
}

export async function runValidate(options: CommonOptions, extra: { data?: string; bounds?: string }): Promise<number> {
	let dir: string;
	let bounds: Bounds | null = extra.bounds ? parseBounds(extra.bounds) : null;
	if (extra.data) {
		dir = resolve(extra.data);
	} else if (existsSync(options.config)) {
		const loaded = await loadConfig(options.config, { vars: options.vars });
		dir = loaded.outputDir;
		if (!bounds && typeof loaded.config.bounds === 'object') bounds = loaded.config.bounds;
	} else {
		throw new UsageError(both(`没有给 --data，也找不到 ${options.config}`, `no --data folder and no ${options.config}`));
	}
	if (!existsSync(dir)) throw new UsageError(both(`${dir} 不存在（先运行 build，或用 --data 指定数据目录）`, `${dir} does not exist (run build first, or name a folder with --data)`));
	let buildInfo: BuildInfo | null = null;
	if (!bounds && existsSync(join(dir, BUILD_INFO_FILE))) {
		buildInfo = JSON.parse(await readFile(join(dir, BUILD_INFO_FILE), 'utf8')) as BuildInfo;
		bounds = (buildInfo.bounds ?? null);
	} else if (existsSync(join(dir, BUILD_INFO_FILE))) {
		buildInfo = JSON.parse(await readFile(join(dir, BUILD_INFO_FILE), 'utf8')) as BuildInfo;
	}

	const result = await validateDataset(locateDataset(dir), { bounds, navigability: true });
	const { navigability } = result.routing;
	const fmt = (b: Bounds | null) => (b ? `${b.south}, ${b.west} – ${b.north}, ${b.east}` : '—');
	const input = {
		title: { 'zh-CN': '数据集校验', en: 'Data set validation' },
		generatedAt: new Date().toISOString(),
		baseDir: dir,
		issues: result.issues,
		sections: [
			{
				title: { 'zh-CN': '检查了什么', en: 'What was checked' },
				notes: [
					{ 'zh-CN': `目录：${dir}`, en: `Folder: ${dir}` },
					{ 'zh-CN': `显示数据：4 个文件，JSON Schema`, en: 'Display data: 4 files, JSON Schema' },
					{
						'zh-CN': result.routing.checked
							? `路线数据：JSON Schema + validateRouteData（网络名称 ${result.routing.networkName ?? '—'}）`
							: '路线数据：没有 manifest.json，未检查',
						en: result.routing.checked
							? `Routing data: JSON Schema + validateRouteData (network ${result.routing.networkName ?? '—'})`
							: 'Routing data: no manifest.json, not checked'
					},
					{ 'zh-CN': `bounds：${fmt(result.bounds)}`, en: `Bounds: ${fmt(result.bounds)}` }
				]
			},
			...(navigability ? [navigabilitySection(navigability)] : [])
		]
	};
	if (options.json) {
		print(JSON.stringify({
			command: 'validate',
			ok: !result.issues.hasErrors,
			preset: buildInfo?.preset ?? buildInfo?.generator?.preset ?? null,
			dataDirectory: dir,
			input: buildInfo?.input ?? null,
			output: buildInfo?.output ?? null,
			files: buildInfo?.files ?? null,
			validation: buildInfo?.validation ?? null,
			navigability: navigability ?? null,
			...(renderJson(input) as object)
		}, null, 2));
	} else print(renderMarkdown(input, options.lang));
	return result.issues.hasErrors ? EXIT.dataErrors : EXIT.ok;
}
