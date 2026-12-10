import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { loadConfig } from '../config/load.ts';
import { LAYERS, LAYER_FILES } from '../config/types.ts';
import { DEFAULT_BOUNDS_MARGIN_METERS, buildDisplayData } from '../display/build.ts';
import { BoundsBuilder, expandBounds } from '../geo/basic.ts';
import { writeDisplayData } from '../display/write.ts';
import type { Bounds } from '../config/types.ts';
import type { ReportSection } from '../report/write.ts';
import { renderJson, writeReport } from '../report/write.ts';
import { buildRoutingData, writeRoutingData } from '../routing/build.ts';
import { locateDataset, validateDataset } from '../validate/dataset.ts';
import { EXIT, print, t, versions, type CommonOptions } from './common.ts';

/** Written next to the data: what the site generator and validate need to know. */
export interface BuildInfo {
	generatedAt: string;
	/**
	 * The tool that made the data set. Kept here, not in the manifest, until data format
	 * 2.1.0 has a field for it (requested from umn-campus-map).
	 */
	generator: { name: 'campus-map-builder'; version: string; preset: string | null };
	builderVersion: string;
	libraryVersion: string;
	network: { name: string };
	bounds: Bounds | null;
	dataBounds: Bounds | null;
	/** Extent of the display data only (the site starts centred on it). */
	displayBounds: Bounds | null;
	display: Record<string, { file: string; features: number }>;
	routing: boolean;
}

export const BUILD_INFO_FILE = 'build.json';

const fmtBounds = (b: Bounds | null) => (b ? `${b.south}, ${b.west} – ${b.north}, ${b.east}` : '—');

export async function runBuild(options: CommonOptions, extra: { displayOnly?: boolean } = {}): Promise<number> {
	const loaded = await loadConfig(options.config, { vars: options.vars });
	const result = await buildDisplayData(loaded);
	const displayDir = join(loaded.outputDir, 'data', 'display');
	await writeDisplayData(displayDir, result.collections);
	const generatedAt = new Date().toISOString();
	const displayBounds = result.dataBounds;

	// Routing data, then the library's own checks on what was written.
	const routingDir = join(loaded.outputDir, 'data', 'routing');
	let routingCounts: Record<string, unknown> | null = null;
	if (loaded.routing && !extra.displayOnly) {
		const routing = await buildRoutingData(loaded, result, generatedAt);
		for (const issue of routing.issues.items) result.issues.add(issue);
		await rm(routingDir, { recursive: true, force: true });
		await writeRoutingData(routingDir, routing.files);
		routingCounts = routing.counts;
		// With automatic bounds the data set's box also covers the routing data (outdoor ways, entrances).
		if (typeof loaded.config.bounds !== 'object' && routing.extent) {
			const merged = new BoundsBuilder();
			for (const b of [result.dataBounds, routing.extent]) if (b) { merged.add([b.west, b.south]); merged.add([b.east, b.north]); }
			result.dataBounds = merged.toBounds();
			result.bounds = result.dataBounds && expandBounds(result.dataBounds, loaded.config.boundsMarginMeters ?? DEFAULT_BOUNDS_MARGIN_METERS);
		}
		const check = await validateDataset(locateDataset(loaded.outputDir), { bounds: result.bounds });
		for (const issue of check.issues.items) if (!issue.layer) result.issues.add(issue);
	} else {
		await rm(routingDir, { recursive: true, force: true });
	}
	const { builder, library } = versions();

	const info: BuildInfo = {
		generatedAt,
		generator: { name: 'campus-map-builder', version: builder, preset: loaded.config.preset ?? null },
		builderVersion: builder,
		libraryVersion: library,
		network: loaded.config.network,
		bounds: result.bounds,
		dataBounds: result.dataBounds,
		displayBounds,
		display: Object.fromEntries(
			LAYERS.map((layer) => [layer, { file: `data/display/${LAYER_FILES[layer]}`, features: result.collections[layer].features.length }])
		),
		routing: routingCounts !== null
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
				{
					'zh-CN': `生成工具：campus-map-builder ${builder}${loaded.config.preset ? `，预设 ${loaded.config.preset}` : ''}；umn-campus-map ${library}`,
					en: `Generated by campus-map-builder ${builder}${loaded.config.preset ? `, preset ${loaded.config.preset}` : ''}; umn-campus-map ${library}`
				}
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
	if (routingCounts) sections.push(routingSection(routingCounts, rel(routingDir)));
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

function routingSection(counts: Record<string, any>, dir: string): ReportSection {
	const rows = (title: [string, string], table: Record<string, number> | undefined) =>
		Object.entries(table ?? {}).map(([key, value]) => ({ 'zh-CN': [title[0], key, String(value)], en: [title[1], key, String(value)] }));
	return {
		title: { 'zh-CN': '路线数据', en: 'Routing data' },
		table: [
			{ 'zh-CN': ['分类', '类型', '数量'], en: ['Group', 'Kind', 'Count'] },
			...rows(['节点', 'Nodes'], counts.nodesByType),
			...rows(['边', 'Edges'], counts.edgesByMode),
			...rows(['垂直连接', 'Vertical connectors'], counts.verticalConnectorsByType),
			...rows(['入口点', 'Access points'], counts.accessPointsByType)
		],
		notes: [
			{ 'zh-CN': `目录：${dir}`, en: `Folder: ${dir}` },
			{
				'zh-CN': `线段 ${counts.segments}，可作起终点的建筑 ${counts.routingBuildings}，室外路 ${counts.outdoorEdges} 条边，连通部分 ${counts.networkComponents}（室内 ${counts.indoorNetworkComponents}）`,
				en: `${counts.segments} segments, ${counts.routingBuildings} buildings for route ends, ${counts.outdoorEdges} outdoor edges, ${counts.networkComponents} connected parts (${counts.indoorNetworkComponents} indoors)`
			},
			{
				'zh-CN': `需要人工确认的项目：占位楼层转换 ${counts.placeholderTransitions ?? 0} 个，见 manifest.json 的 needsManualReview`,
				en: `Items to review: ${counts.placeholderTransitions ?? 0} placeholder floor transitions; see needsManualReview in manifest.json`
			}
		]
	};
}
