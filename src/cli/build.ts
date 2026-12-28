import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { loadConfig } from '../config/load.ts';
import { LAYERS, LAYER_FILES } from '../config/types.ts';
import { DEFAULT_BOUNDS_MARGIN_METERS, buildDisplayData } from '../display/build.ts';
import { BoundsBuilder, busiestPoint, expandBounds, haversine, positionsOf } from '../geo/basic.ts';
import { writeDisplayData } from '../display/write.ts';
import type { Bounds } from '../config/types.ts';
import type { ReportSection } from '../report/write.ts';
import { issueText } from '../report/issues.ts';
import { renderJson, writeReport } from '../report/write.ts';
import { buildRoutingData, writeRoutingData } from '../routing/build.ts';
import { locateDataset, validateDataset } from '../validate/dataset.ts';
import { navigabilityLine, navigabilitySection, type Navigability } from '../validate/navigability.ts';
import { BUILD_FORMAT, hashFiles, listArtifactFiles, logicalPath, portableSiblingIndex, type FileHash } from './artifacts.ts';
import { EXIT, print, t, versions, type CommonOptions } from './common.ts';

/** Written next to the data: what the site generator and validate need to know. */
export interface BuildInfo {
	format: typeof BUILD_FORMAT;
	generatedAt: string;
	/**
	 * The tool that made the data set. Kept here, not in the manifest, until data format
	 * 2.1.0 has a field for it (requested from umn-campus-map).
	 */
	generator: { name: 'campus-map-builder'; version: string; preset: string | null };
	builder: { name: 'campus-map-builder'; version: string };
	preset: string | null;
	library: { name: 'umn-campus-map'; version: string };
	builderVersion: string;
	libraryVersion: string;
	input: {
		sourceDirectory: string | null;
		indexes: string[];
		files: string[];
		/** SHA-256 of every file the data was made from: `files`, `indexes` and lookup tables. */
		hashes: FileHash[];
	};
	output: {
		displayDirectory: string;
		routingDirectory: string | null;
		siteDirectory: string;
	};
	files: string[];
	validation: {
		displayData: 'passed' | 'failed';
		schema: 'passed' | 'failed';
		routeData: 'passed' | 'failed' | 'not-run';
	};
	network: { name: string };
	bounds: Bounds | null;
	dataBounds: Bounds | null;
	/** Extent of the display data only (the site starts centred on it). */
	displayBounds: Bounds | null;
	/** [latitude, longitude] the site opens on when the middle of a wide extent may be empty land; else null. */
	startAt: [number, number] | null;
	display: Record<string, { file: string; features: number }>;
	routing: boolean;
	/** Whether routes between the buildings can be planned; null when that was not checked. */
	navigability: Navigability | null;
}

export const BUILD_INFO_FILE = 'build.json';

const PUBLISHED_FILES = ['data', BUILD_INFO_FILE, 'report.json', 'report.md'];

/** Data further across than this is several campuses, and its middle can be nowhere. */
const ONE_CAMPUS_METERS = 5000;

function startPoint(bounds: Bounds | null, collections: Awaited<ReturnType<typeof buildDisplayData>>['collections']): [number, number] | null {
	if (!bounds || haversine([bounds.west, bounds.south], [bounds.east, bounds.north]) <= ONE_CAMPUS_METERS) return null;
	const layer = LAYERS.find((name) => collections[name].features.length);
	const points = layer ? collections[layer].features.flatMap((feature) => positionsOf(feature.geometry as never).next().value ?? []) : [];
	const pairs = Array.from({ length: Math.floor(points.length / 2) }, (_, i) => [points[2 * i]!, points[2 * i + 1]!]);
	const found = busiestPoint(pairs, 500);
	return found && [found[1]!, found[0]!];
}

const fmtBounds = (b: Bounds | null) => (b ? `${b.south}, ${b.west} – ${b.north}, ${b.east}` : '—');

export async function runBuild(options: CommonOptions, extra: { displayOnly?: boolean } = {}): Promise<number> {
	const loaded = await loadConfig(options.config, { vars: options.vars });
	const generatedAt = new Date().toISOString();
	const stagingDir = await mkdtemp(join(dirname(loaded.outputDir), `.${basename(loaded.outputDir)}.staging-`));
	try {
		const result = await buildDisplayData(loaded);
		for (const [file, names] of Map.groupBy(loaded.heldNames, (held) => held.file)) {
			result.issues.add({ code: 'name-not-confirmed', severity: 'warning', layer: 'buildings', file, params: { count: names.length, names: names.map(({ osmId, name, problems }) => ({ osmId, name, problems })) } });
		}
		const displayDir = join(stagingDir, 'data', 'display');
		await writeDisplayData(displayDir, result.collections);
		const displayBounds = result.dataBounds;

		// Routing data, then the library's own checks on what was written.
		const routingDir = join(stagingDir, 'data', 'routing');
		let routingCounts: Record<string, unknown> | null = null;
		let routingCheck: Awaited<ReturnType<typeof validateDataset>> | null = null;
		// The network cannot be built from lines that share an id; the report names them.
		const runRouting = loaded.routing && !extra.displayOnly && !result.issues.items.some((issue) => issue.code === 'duplicate-feature-id');
		if (runRouting) {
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
			routingCheck = await validateDataset(locateDataset(stagingDir), { bounds: result.bounds, navigability: !result.issues.hasErrors });
			// Display layers were checked while they were built.
			for (const issue of routingCheck.issues.items) if (!LAYERS.includes(issue.layer as never)) result.issues.add(issue);
		} else {
			await rm(routingDir, { recursive: true, force: true });
		}
		const navigability = routingCheck?.routing.navigability ?? null;
		const { builder, library } = versions();
		const input = await inputMetadata(loaded);
		const validation = {
			displayData: result.issues.items.some((issue) => issue.severity === 'error' && issue.layer && LAYERS.includes(issue.layer as never)) ? 'failed' as const : 'passed' as const,
			schema: result.issues.items.some((issue) => issue.code === 'schema' && issue.severity === 'error') ? 'failed' as const : 'passed' as const,
			routeData: runRouting ? (routingCheck?.issues.hasErrors ? 'failed' as const : 'passed' as const) : 'not-run' as const
		};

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
		if (routingCounts) sections.push(routingSection(routingCounts, rel(join(loaded.outputDir, 'data', 'routing'))));
		if (navigability) sections.push(navigabilitySection(navigability));
		const reportInput = {
			title: { 'zh-CN': '数据集报告', en: 'Data set report' },
			generatedAt,
			sections,
			issues: result.issues,
			baseDir: loaded.baseDir
		};
		await writeReport(stagingDir, reportInput, options.lang);

		const info: BuildInfo = {
			format: BUILD_FORMAT,
			generatedAt,
			generator: { name: 'campus-map-builder', version: builder, preset: loaded.config.preset ?? null },
			builder: { name: 'campus-map-builder', version: builder },
			preset: loaded.config.preset ?? null,
			library: { name: 'umn-campus-map', version: library },
			builderVersion: builder,
			libraryVersion: library,
			input,
			output: {
				displayDirectory: 'data/display',
				routingDirectory: routingCounts ? 'data/routing' : null,
				siteDirectory: 'site'
			},
			files: [],
			validation,
			network: loaded.config.network,
			bounds: result.bounds,
			dataBounds: result.dataBounds,
			displayBounds,
			startAt: startPoint(displayBounds, result.collections),
			display: Object.fromEntries(
				LAYERS.map((layer) => [layer, { file: `data/display/${LAYER_FILES[layer]}`, features: result.collections[layer].features.length }])
			),
			routing: routingCounts !== null,
			navigability
		};
		await mkdir(stagingDir, { recursive: true });
		await writeFile(join(stagingDir, BUILD_INFO_FILE), `${JSON.stringify(info, null, '\t')}\n`);
		info.files = await listArtifactFiles(stagingDir);
		await writeFile(join(stagingDir, BUILD_INFO_FILE), `${JSON.stringify(info, null, '\t')}\n`);

		if (result.issues.hasErrors) await publishPaths(stagingDir, loaded.outputDir, ['report.json', 'report.md']);
		else await publishPaths(stagingDir, loaded.outputDir, PUBLISHED_FILES);

		const finalReport = { markdown: join(loaded.outputDir, 'report.md'), json: join(loaded.outputDir, 'report.json') };
		if (options.json) {
			const publishedFiles = result.issues.hasErrors ? ['report.json', 'report.md'] : info.files;
			print(JSON.stringify({
				command: 'build',
				ok: !result.issues.hasErrors,
				preset: loaded.config.preset ?? null,
				input,
				outputDir: loaded.outputDir,
				output: info.output,
				files: publishedFiles,
				validation,
				navigability,
				report: finalReport,
				...(renderJson(reportInput) as object)
			}, null, 2));
		} else {
			const L = options.lang;
			for (const layer of LAYERS) {
				const s = result.stats[layer];
				if (s.files) print(`${layer.padEnd(15)} ${String(s.output).padStart(6)} ${t(L, '个要素', 'features')}${s.skipped ? t(L, `（跳过 ${s.skipped}）`, ` (${s.skipped} skipped)`) : ''}`);
			}
			print(t(L, `错误 ${result.issues.count('error')}，警告 ${result.issues.count('warning')}，提示 ${result.issues.count('info')}`, `${result.issues.count('error')} errors, ${result.issues.count('warning')} warnings, ${result.issues.count('info')} notes`));
			if (navigability) {
				print(navigabilityLine(navigability)[L]);
				for (const issue of result.issues.items.filter(({ code }) => code === 'building-cut-off' || code === 'route-sample-failed')) print(`! ${issueText(issue, L).message}`);
			}
			if (loaded.heldNames.length) print(t(L, `! ${loaded.heldNames.length} 个楼名依据不足，没有写进地图，见报告`, `! ${loaded.heldNames.length} building names lack support and are not on the map; see the report`));
			const failures = result.issues.items.filter((issue) => issue.severity === 'error' && !issue.autoFixed);
			// A misspelt field name is the cause of the errors that follow from it: show it first.
			if (failures.length) failures.unshift(...result.issues.items.filter((issue) => issue.code === 'field-not-found'));
			for (const issue of failures.slice(0, 5)) {
				const text = issueText(issue, L);
				const at = [issue.layer, issue.file && rel(issue.file)].filter(Boolean).join(' · ');
				print(`  ${issue.severity === 'error' ? '✗' : '!'} ${at ? `${at}: ` : ''}${text.message}`);
				if (text.fix) print(`    → ${text.fix}`);
			}
			if (failures.length > 5) print(t(L, `  还有 ${failures.length - 5} 条，见报告`, `  ${failures.length - 5} more in the report`));
			if (failures.length) print(t(L, '数据没有写出（原有的数据保持不变）。', 'No data was written (earlier output is unchanged).'));
			else print(`${t(L, '数据', 'Data')}: ${rel(join(loaded.outputDir, 'data'))}`);
			print(`${t(L, '报告', 'Report')}: ${rel(finalReport.markdown)}`);
		}
		return result.issues.hasErrors ? EXIT.dataErrors : EXIT.ok;
	} finally {
		if (existsSync(stagingDir)) await rm(stagingDir, { recursive: true, force: true });
	}
}

async function inputMetadata(loaded: Awaited<ReturnType<typeof loadConfig>>): Promise<BuildInfo['input']> {
	const files = new Set<string>();
	const indexes = new Set<string>();
	const paths: string[] = [];
	const add = (file: string): void => {
		paths.push(file);
		files.add(logicalPath(loaded.baseDir, file));
		const index = portableSiblingIndex(loaded.baseDir, file);
		if (!index) return;
		indexes.add(index);
		paths.push(join(dirname(file), 'index.json'));
	};
	for (const inputs of Object.values(loaded.config.inputs ?? {})) for (const input of inputs ?? []) add(input.file);
	for (const source of Object.values(loaded.routing?.sources ?? {})) for (const input of source?.inputs ?? []) add(input.file);
	const outdoor = loaded.routing?.config.outdoor;
	if (outdoor && outdoor.source !== 'none') add(outdoor.file);
	for (const spec of Object.values(loaded.config.lookups ?? {})) if ('file' in spec) paths.push(spec.file);
	const parts = [...files].map((file) => file.split('/')[0]).filter(Boolean);
	const sourceDirectory = parts.length && parts.every((part) => part === parts[0]) ? parts[0]! : null;
	return { sourceDirectory, indexes: [...indexes].sort(), files: [...files].sort(), hashes: await hashFiles(loaded.baseDir, paths) };
}

async function publishPaths(stagingDir: string, outputDir: string, names: string[]): Promise<void> {
	await mkdir(outputDir, { recursive: true });
	const backupDir = await mkdtemp(join(dirname(outputDir), `.${basename(outputDir)}.backup-`));
	try {
		for (const name of names) {
			const target = join(outputDir, name);
			if (existsSync(target)) await rename(target, join(backupDir, name));
		}
		for (const name of names) {
			const source = join(stagingDir, name);
			if (existsSync(source)) await rename(source, join(outputDir, name));
		}
	} catch (error) {
		for (const name of names) {
			const target = join(outputDir, name);
			if (existsSync(target)) await rm(target, { recursive: true, force: true });
			const old = join(backupDir, name);
			if (existsSync(old)) await rename(old, target);
		}
		throw error;
	} finally {
		await rm(backupDir, { recursive: true, force: true });
	}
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
				'zh-CN': `线段 ${counts.segments}，可作起终点的建筑 ${counts.routingBuildings}，室外路 ${counts.outdoorEdges} 条边${counts.segments ? `，连通部分 ${counts.networkComponents}（室内 ${counts.indoorNetworkComponents}）` : '；没有室内通道线，只能规划室外路线'}`,
				en: `${counts.segments} segments, ${counts.routingBuildings} buildings for route ends, ${counts.outdoorEdges} outdoor edges${counts.segments ? `, ${counts.networkComponents} connected parts (${counts.indoorNetworkComponents} indoors)` : '; no indoor lines, so routes run outdoors only'}`
			},
			{
				'zh-CN': `需要人工确认的项目：占位楼层转换 ${counts.placeholderTransitions ?? 0} 个，见 manifest.json 的 needsManualReview`,
				en: `Items to review: ${counts.placeholderTransitions ?? 0} placeholder floor transitions; see needsManualReview in manifest.json`
			}
		]
	};
}
