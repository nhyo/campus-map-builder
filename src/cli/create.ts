import { existsSync, statSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { CONFIG_FILE_NAME } from '../config/load.ts';
import { MAP_FORMATS, mapFileInZip } from '../formats/read.ts';
import { profileFile } from '../inspect/profile.ts';
import { JsonFileError, readFailure, readJsonFile } from '../json-file.ts';
import { both, type Bilingual } from '../text.ts';
import { BUILD_INFO_FILE, runBuild } from './build.ts';
import { EXIT, UsageError, captured, print, t, type CommonOptions } from './common.ts';
import { starterConfig } from './init.ts';
import { runInspect } from './inspect.ts';
import { runNames } from './names.ts';
import { runSite } from './site.ts';

const OTHER_FORMATS = new Set(['.gpkg', '.gpx', '.gdb', '.dxf', '.dwg', '.osm', '.pbf', '.rar', '.7z', '.xls', '.xlsx']);

function unreadReason(file: string): Bilingual {
	const type = extname(file).toLowerCase();
	if (['.rar', '.7z'].includes(type)) return both('是压缩包，先解压', 'an archive; unpack it first');
	if (type.startsWith('.xls')) return both('Excel 表格，先另存为 CSV', 'an Excel table; save it as CSV first');
	return both('不支持的格式，先转换成 GeoJSON（QGIS，或 ogr2ogr -t_srs EPSG:4326 out.geojson 文件）', 'format not supported; convert it to GeoJSON first (QGIS, or ogr2ogr -t_srs EPSG:4326 out.geojson file)');
}

interface Found {
	files: string[];
	/** Map data in formats the builder does not read. */
	unread: string[];
}

/** The data files under a folder. Hidden folders, packages and build output are left out. */
async function findFiles(dir: string, outputDir: string): Promise<Found> {
	const found: Found = { files: [], unread: [] };
	const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
	for (const entry of entries) {
		const path = join(dir, entry.name);
		const type = extname(entry.name).toLowerCase();
		if (OTHER_FORMATS.has(type)) found.unread.push(path);
		else if (entry.isDirectory()) {
			if (entry.name.startsWith('.') || entry.name === 'node_modules' || path === outputDir || existsSync(join(path, BUILD_INFO_FILE))) continue;
			const inner = await findFiles(path, outputDir);
			found.files.push(...inner.files);
			found.unread.push(...inner.unread);
		} else if (type === '.geojson' || type === '.json' || MAP_FORMATS.has(type)) found.files.push(path);
	}
	return found;
}

/** Archives next to what was unpacked from them: which file to leave out, and the one used instead. */
async function unpackedTwins(files: string[], known: Set<string>): Promise<Map<string, string>> {
	const twins = new Map<string, string>();
	for (const zip of files.filter((file) => /\.zip$/i.test(file))) {
		const inner = await mapFileInZip(zip);
		const unpacked = inner && files.find((file) => basename(file) === inner);
		if (!unpacked) continue;
		if (known.has(zip) && !known.has(unpacked)) twins.set(unpacked, zip);
		else twins.set(zip, unpacked);
	}
	return twins;
}

/** Every file a config names. */
export function configuredFiles(value: unknown, baseDir: string, into = new Set<string>()): Set<string> {
	if (value && typeof value === 'object') {
		for (const [key, inner] of Object.entries(value)) {
			if (key === 'file' && typeof inner === 'string') into.add(isAbsolute(inner) ? resolve(inner) : resolve(baseDir, inner));
			else configuredFiles(inner, baseDir, into);
		}
	}
	return into;
}

/** From a folder of map data to a finished site: config, mapping, names, build, site. Safe to run again. */
export async function runCreate(options: CommonOptions, folder: string | undefined, extra: { name?: string; siteBuild: boolean }): Promise<number> {
	const L = options.lang;
	if (!folder) throw new UsageError(both('create 需要数据文件夹：create <文件夹>', 'create needs the folder with the data: create <folder>'));
	if (extra.name !== undefined && !extra.name.trim()) throw new UsageError(both('--name 不能为空', '--name must not be empty'));
	const baseDir = resolve(folder);
	if (!existsSync(baseDir) || !statSync(baseDir).isDirectory()) throw new UsageError(both(`没有 ${baseDir} 这个文件夹`, `there is no folder ${baseDir}`));
	const config = join(baseDir, CONFIG_FILE_NAME);
	const inner: CommonOptions = { ...options, config };
	const rel = (path: string) => relative(baseDir, path).replaceAll('\\', '/') || path;
	const shown = (path: string) => relative(process.cwd(), path) || '.';
	const say = (zh: string, en: string) => {
		if (!options.json) print(t(L, zh, en));
	};
	const steps: Record<string, unknown> = {};
	const finish = (code: number, reasons: Bilingual[] = []): number => {
		if (options.json) print(JSON.stringify({ command: 'create', ok: code === EXIT.ok, config, problems: reasons.map((r) => r[L]), ...steps }, null, 2));
		else for (const reason of reasons) print(`✗ ${reason[L]}`);
		return code;
	};
	/** Runs a command; with --json its result becomes part of this one's. */
	const step = async (name: string, run: () => Promise<number>): Promise<number> => {
		if (!options.json) return run();
		const { code, text } = await captured(run);
		steps[name] = text.trim() ? JSON.parse(text) : null;
		return code;
	};

	const existing = existsSync(config);
	let raw: Record<string, any> = {};
	if (existing) {
		try {
			raw = ((await readJsonFile(config)) ?? {}) as Record<string, any>;
		} catch (error) {
			const reason = readFailure(error);
			throw new UsageError(both(`${config}：${reason['zh-CN']}`, `${config}: ${reason.en}`));
		}
	}
	const { files, unread } = await findFiles(baseDir, resolve(baseDir, raw.output?.dir ?? 'out'));
	const known = configuredFiles(raw, baseDir);
	const twins = await unpackedTwins(files, known);

	// What cannot be map data is left out; map data with a mistake in it stops here, before the map lacks a layer.
	const usable: string[] = [];
	const skipped: { file: string; reason: Bilingual }[] = unread.map((file) => ({ file, reason: unreadReason(file) }));
	const broken: Bilingual[] = [];
	for (const file of files) {
		if (file === config) continue;
		const twin = twins.get(file);
		if (twin) {
			skipped.push({ file, reason: both(`和 ${rel(twin)} 是同一份数据`, `the same data as ${rel(twin)}`) });
			continue;
		}
		const named = extname(file).toLowerCase() !== '.json';
		try {
			const profile = await profileFile(file);
			if (!profile.problems.length) usable.push(file);
			else if (!profile.features.length) {
				// Tables and metadata next to the data (.json) are nothing to report.
				if (named) skipped.push({ file, reason: profile.problems[0]! });
			} else for (const problem of profile.problems) broken.push(both(`${rel(file)}：${problem['zh-CN']}`, `${rel(file)}: ${problem.en}`));
		} catch (error) {
			const reason = readFailure(error);
			// A list of rooms or names next to the map data.
			if (error instanceof JsonFileError && error.kind === 'table') skipped.push({ file, reason });
			else if (named) broken.push(both(`${rel(file)}：${reason['zh-CN']}`, `${rel(file)}: ${reason.en}`));
		}
	}
	const list = () => {
		if (options.json) steps.skipped = skipped.map(({ file, reason }) => ({ file: rel(file), reason: reason[L] }));
		else for (const { file, reason } of skipped) print(`  - ${rel(file)}: ${t(L, '没有用上', 'not used')} (${reason[L]})`);
	};
	if (broken.length) {
		list();
		return finish(EXIT.dataErrors, [...broken, both('修好或移走这些文件，再运行同一条命令。', 'Fix these files or move them away, then run the same command again.')]);
	}
	if (!usable.length) {
		list();
		return finish(EXIT.usage, [both(`${baseDir} 里没有可用的地图文件（GeoJSON、Shapefile、KML、CSV）。至少要有建筑轮廓。`, `${baseDir} holds no usable map file (GeoJSON, Shapefile, KML, CSV). Building outlines are the least it needs.`)]);
	}

	say('1/3 识别数据', '1/3 Recognising the data');
	if (!existing) {
		const starter = await starterConfig(basename(baseDir) || 'Campus Map', { name: extra.name?.trim() });
		// Someone who names the campus here expects that name on the site.
		if (extra.name) starter.site = { title: extra.name.trim() };
		await writeFile(config, `${JSON.stringify(starter, null, 2)}\n`, { flag: 'wx' });
		if (!extra.name) say('  网络名称暂用文件夹名，可以在 network.name 里改。', '  The network is named after the folder; change it in network.name.');
	} else if (extra.name && raw.network?.name !== extra.name.trim()) {
		say('  = 已有配置，--name 没有生效；名称在 network.name 里改', '  = There is a config already, so --name has no effect; change network.name');
	}
	const { text } = await captured(() => runInspect({ ...inner, json: true }, usable, { write: true }));
	const inspected = JSON.parse(text) as {
		files: { file: string; features: number; layer: string | null; routing: string | null; parts: { use: string; where: Record<string, unknown>; features: number }[] | null; layerReason: string; hints: string[] }[];
		routing: { file: string; hints: string[] }[];
		warnings: string[];
		written: { kept: string[]; remaining: string[] };
	};
	const { kept, remaining } = inspected.written;
	const after = configuredFiles(await readJsonFile(config), baseDir);
	const recognised = inspected.files.map((f) => ({ file: rel(f.file), features: f.features, use: f.layer ?? f.routing, parts: f.parts, used: after.has(f.file), reason: f.layerReason }));
	if (options.json) {
		list();
		steps.files = recognised;
		steps.notes = [...inspected.files.flatMap((f) => f.hints), ...inspected.routing.flatMap((r) => r.hints), ...inspected.warnings, ...kept];
	} else {
		for (const { file, features, use, parts, used, reason } of recognised) {
			if (used && parts && !known.has(resolve(baseDir, file))) {
				print(`  + ${file}: ${t(L, '几种数据，分别处理', 'several kinds, handled separately')}`);
				for (const part of parts) print(`      ${Object.entries(part.where).map(([key, value]) => `${key} = ${[value].flat().join(' / ')}`).join(', ')} → ${part.use}, ${t(L, `${part.features} 个要素`, `${part.features} features`)}`);
			} else if (used) print(`  + ${file}: ${use && !known.has(resolve(baseDir, file)) ? `${use}, ${t(L, `${features} 个要素`, `${features} features`)} (${reason})` : t(L, '已在配置里', 'already in the config')}`);
			else print(`  - ${file}: ${t(L, '没有用上', 'not used')} (${reason})`);
		}
		list();
		for (const { file, hints } of [...inspected.files, ...inspected.routing]) for (const hint of hints) print(`  ! ${rel(file)}: ${hint}`);
		for (const warning of inspected.warnings) print(`  ! ${warning}`);
		// Files already configured are the normal case when this runs again.
		if (!existing) for (const note of kept) print(`  = ${note}`);
	}
	if (remaining.length) {
		return finish(EXIT.dataErrors, [
			both(`配置还缺这些内容，请在 ${config} 里补上，再运行同一条命令：`, `The config still lacks these; add them to ${config}, then run the same command again:`),
			...remaining.map((problem) => both(problem, problem))
		]);
	}

	if (await onlyOsmBuildings(config)) {
		const names = await captured(() => runNames({ ...inner, json: true }, { write: true }));
		const result = JSON.parse(names.text) as { counts: { unnamed: number }; pending: number };
		steps.names = result;
		say(`  楼名：${result.counts.unnamed} 个轮廓没有名称，已自动归类；${result.pending} 栋待核对，见 sources/names-pending.json`, `  Names: ${result.counts.unnamed} outlines without a name were sorted out; ${result.pending} to confirm, see sources/names-pending.json`);
	}

	say('\n2/3 生成数据', '\n2/3 Building the data');
	const built = await step('build', () => runBuild(inner));
	if (built !== EXIT.ok) return finish(built, [both('修正后再运行同一条命令。', 'Fix this, then run the same command again.')]);

	say('\n3/3 生成网站', '\n3/3 Making the site');
	const site = await step('site', () => runSite(inner, { build: extra.siteBuild, quiet: true }));
	if (site !== EXIT.ok) return finish(site, [both(`数据已经生成，只有网站没有构建成功。原因见上面 npm 的输出，多半是网络问题。解决后运行 site --build --config ${shown(config)}`, `The data is ready; only the site failed to build. See the npm output above; usually it is the network. Then run site --build --config ${shown(config)}`)]);
	if (extra.siteBuild) {
		const siteDir = join(dirname(config), raw.output?.dir ?? 'out', 'site');
		say(`\n完成。报告：${shown(join(siteDir, '..', 'report.md'))}\n打开网站：npm run preview --prefix "${shown(siteDir)}"\n推送后自动上线：deploy <github|vercel|netlify> --config ${shown(config)}`, `\nDone. Report: ${shown(join(siteDir, '..', 'report.md'))}\nOpen the site: npm run preview --prefix "${shown(siteDir)}"\nPublish it on every push: deploy <github|vercel|netlify> --config ${shown(config)}`);
	}
	return finish(EXIT.ok);
}

/** `names` works on OpenStreetMap outlines only. */
async function onlyOsmBuildings(config: string): Promise<boolean> {
	const inputs = ((await readJsonFile(config)) as Record<string, any>).inputs?.buildings;
	if (!Array.isArray(inputs) || !inputs.length) return false;
	for (const { file } of inputs) {
		try {
			const { features } = (await readJsonFile(resolve(dirname(config), file))) as { features: { properties?: { osmId?: unknown } }[] };
			if (!features.every((feature) => feature.properties?.osmId)) return false;
		} catch {
			return false;
		}
	}
	return true;
}
