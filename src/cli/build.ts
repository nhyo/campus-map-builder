import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { loadConfig } from '../config/load.ts';
import { LAYERS, LAYER_FILES } from '../config/types.ts';
import { buildDisplayData } from '../display/build.ts';
import { writeDisplayData } from '../display/write.ts';
import type { Bounds } from '../config/types.ts';
import type { ReportSection } from '../report/write.ts';
import { renderJson, writeReport } from '../report/write.ts';
import { EXIT, print, t, versions, type CommonOptions } from './common.ts';

/** Written next to the data: what the site generator and validate need to know. */
export interface BuildInfo {
	generatedAt: string;
	builderVersion: string;
	libraryVersion: string;
	network: { name: string };
	bounds: Bounds | null;
	dataBounds: Bounds | null;
	display: Record<string, { file: string; features: number }>;
	routing: boolean;
}

export const BUILD_INFO_FILE = 'build.json';

const fmtBounds = (b: Bounds | null) => (b ? `${b.south}, ${b.west} – ${b.north}, ${b.east}` : '—');

export async function runBuild(options: CommonOptions): Promise<number> {
	const loaded = await loadConfig(options.config, { vars: options.vars });
	const result = await buildDisplayData(loaded);
	const displayDir = join(loaded.outputDir, 'data', 'display');
	await writeDisplayData(displayDir, result.collections);
	const generatedAt = new Date().toISOString();
	const { builder, library } = versions();

	const info: BuildInfo = {
		generatedAt,
		builderVersion: builder,
		libraryVersion: library,
		network: loaded.config.network,
		bounds: result.bounds,
		dataBounds: result.dataBounds,
		display: Object.fromEntries(
			LAYERS.map((layer) => [layer, { file: `data/display/${LAYER_FILES[layer]}`, features: result.collections[layer].features.length }])
		),
		routing: false
	};
	await mkdir(loaded.outputDir, { recursive: true });
	await writeFile(join(loaded.outputDir, BUILD_INFO_FILE), `${JSON.stringify(info, null, '\t')}\n`);

	const rel = (path: string) => relative(loaded.baseDir, path) || '.';
	const sections: ReportSection[] = [
		{
			title: { 'zh-CN': '概况', en: 'Overview' },
			notes: [
				{ 'zh-CN': `网络名称：${loaded.config.network.name}`, en: `Network name: ${loaded.config.network.name}` },
				{ 'zh-CN': `输出目录：${rel(loaded.outputDir)}`, en: `Output folder: ${rel(loaded.outputDir)}` },
				{
					'zh-CN': `数据范围：${fmtBounds(result.dataBounds)}`,
					en: `Data extent: ${fmtBounds(result.dataBounds)}`
				},
				{
					'zh-CN': `校验用的 bounds：${fmtBounds(result.bounds)}（${typeof loaded.config.bounds === 'object' ? '来自配置' : '数据范围外扩'}）`,
					en: `Bounds used for checks: ${fmtBounds(result.bounds)} (${typeof loaded.config.bounds === 'object' ? 'from the config' : 'data extent plus a margin'})`
				},
				{ 'zh-CN': `umn-campus-map ${library}，campus-map-builder ${builder}`, en: `umn-campus-map ${library}, campus-map-builder ${builder}` }
			]
		},
		{
			title: { 'zh-CN': '显示数据', en: 'Display data' },
			table: [
				{ 'zh-CN': ['图层', '文件', '输入文件数', '输入要素', '输出要素', '跳过'], en: ['Layer', 'File', 'Input files', 'Input features', 'Output features', 'Skipped'] },
				...LAYERS.map((layer) => {
					const s = result.stats[layer];
					const row = [layer, LAYER_FILES[layer], String(s.files), String(s.input), String(s.output), String(s.skipped)];
					return { 'zh-CN': row, en: row };
				})
			],
			notes: [
				{
					'zh-CN': '跳过的要素不会写进输出文件，原因见下方的错误列表。',
					en: 'Skipped features are not written to the output; see the errors below.'
				}
			]
		}
	];
	if (loaded.config.routing) {
		sections.push({
			title: { 'zh-CN': '路线数据', en: 'Routing data' },
			notes: [{ 'zh-CN': '配置里有 routing 一节，但路线数据在阶段 2 实现，这次没有生成。', en: 'The config has a routing section; routing data comes in phase 2 and was not built.' }]
		});
	}
	const reportInput = {
		title: { 'zh-CN': '数据集报告', en: 'Data set report' },
		generatedAt,
		sections,
		issues: result.issues,
		baseDir: loaded.baseDir
	};
	const paths = await writeReport(loaded.outputDir, reportInput, options.lang);

	if (options.json) {
		print(JSON.stringify({ ...(renderJson(reportInput) as object), outputDir: loaded.outputDir, report: paths }, null, 2));
	} else {
		const L = options.lang;
		for (const layer of LAYERS) {
			const s = result.stats[layer];
			if (s.files) print(`${layer.padEnd(15)} ${String(s.output).padStart(6)} ${t(L, '个要素', 'features')}${s.skipped ? t(L, `（跳过 ${s.skipped}）`, ` (${s.skipped} skipped)`) : ''}`);
		}
		print(
			t(
				L,
				`错误 ${result.issues.count('error')}，警告 ${result.issues.count('warning')}，提示 ${result.issues.count('info')}`,
				`${result.issues.count('error')} errors, ${result.issues.count('warning')} warnings, ${result.issues.count('info')} notes`
			)
		);
		print(`${t(L, '数据', 'Data')}: ${rel(displayDir)}`);
		print(`${t(L, '报告', 'Report')}: ${rel(paths.markdown)}`);
	}
	return result.issues.hasErrors ? EXIT.dataErrors : EXIT.ok;
}
