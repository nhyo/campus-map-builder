// Site generator: copies the SvelteKit template, writes site.config.json and the data.

import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bounds, LayerName, SiteSettings } from '../config/types.ts';

export const TEMPLATE_DIR = fileURLToPath(new URL('../../templates/site/', import.meta.url));

/** Neutral look: blue-grey and amber. Every key is set explicitly. */
export const NEUTRAL_THEME = {
	primary: '#1f5f8b',
	onPrimary: '#ffffff',
	accent: '#f2a541',
	buildingOutline: '#d98c1f',
	hallwayFill: '#ffffff',
	hallwayOutline: '#7d8894',
	routeModes: {
		'gopher-way': '#1f5f8b',
		'indoor-hallway': '#3f8fa8',
		entrance: '#6b5ca5',
		'outdoor-connector': '#2f7d4f',
		'outdoor-walk': '#2f7d4f',
		stairs: '#b45309',
		elevator: '#b45309',
		'floor-transition': '#b45309'
	}
} as const;

export const DEFAULT_TILES = {
	url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
	attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
	maxNativeZoom: 19
};

/** What the template reads from src/lib/site.config.json. */
export interface SiteConfig {
	title: { 'zh-CN': string; en: string };
	networkName: string;
	defaultLocale: 'zh-CN' | 'en';
	labels: { 'zh-CN': Record<string, unknown>; en: Record<string, unknown> };
	theme: Record<string, unknown>;
	tiles: { url: string; attribution: string; maxNativeZoom: number };
	/** `[[south, west], [north, east]]`, or null for no limit. */
	bounds: [[number, number], [number, number]] | null;
	/** `[latitude, longitude]`. */
	center: [number, number];
	initialZoom: number;
	minZoom: number;
	maxZoom: number;
	controls: { legend: boolean; zoom: boolean; modeToggle: boolean; modeBadge: boolean };
	startInNetworkMode: boolean;
	/** Route panel: on when the data set has routing data. `wayNames`: with street names (way-names.json). */
	routing: { enabled: boolean; allowUnknownAccessibility: boolean; wayNames: boolean };
	/** The data set has indoor lines; without them the site does not speak of an indoor network. */
	indoorLines: boolean;
	data: { generatedAt: string; libraryVersion: string; builderVersion: string };
}

export interface SiteInput {
	settings: SiteSettings;
	networkName: string;
	/** Bounds of the data set (from build.json): used for "auto". */
	bounds: Bounds | null;
	dataBounds: Bounds | null;
	/** Where to open instead of the middle of the bounds. */
	startAt?: [number, number] | null;
	generatedAt: string;
	libraryVersion: string;
	builderVersion: string;
	routing: { enabled: boolean; allowUnknownAccessibility: boolean; wayNames: boolean };
	/** Features per display layer (from build.json). */
	features: Record<LayerName, number>;
}

function deepMergeTheme(base: Record<string, unknown>, extra: Record<string, unknown> | undefined): Record<string, unknown> {
	if (!extra) return structuredClone(base);
	const out: Record<string, unknown> = structuredClone(base);
	for (const [key, value] of Object.entries(extra)) {
		const prev = out[key];
		out[key] =
			value && typeof value === 'object' && !Array.isArray(value) && prev && typeof prev === 'object'
				? { ...(prev as object), ...(value as object) }
				: value;
	}
	return out;
}

const corners = (b: Bounds): [[number, number], [number, number]] => [
	[b.south, b.west],
	[b.north, b.east]
];

export function siteConfig(input: SiteInput): SiteConfig {
	const s = input.settings;
	const title =
		typeof s.title === 'string'
			? { 'zh-CN': s.title, en: s.title }
			: { 'zh-CN': s.title?.['zh-CN'] ?? s.title?.en ?? '校园地图', en: s.title?.en ?? s.title?.['zh-CN'] ?? 'Campus Map' };
	const bounds = s.bounds === null ? null : s.bounds && s.bounds !== 'auto' ? s.bounds : input.bounds;
	const middle = input.dataBounds ?? bounds;
	const center: [number, number] =
		Array.isArray(s.center) ? (s.center as [number, number]) : input.startAt ? input.startAt : middle ? [(middle.south + middle.north) / 2, (middle.west + middle.east) / 2] : [0, 0];
	const indoorLines = input.features.routes + input.features.differentLevel > 0;
	// The legend and the mode badge explain the indoor layers: off by default when there are none.
	const indoor = indoorLines || input.features.hallways > 0;
	return {
		title,
		networkName: s.networkName ?? input.networkName,
		defaultLocale: s.defaultLocale ?? 'zh-CN',
		labels: { 'zh-CN': s.labels?.['zh-CN'] ?? {}, en: s.labels?.en ?? {} },
		theme: deepMergeTheme(NEUTRAL_THEME as unknown as Record<string, unknown>, s.theme),
		tiles: { ...DEFAULT_TILES, ...s.tiles },
		bounds: bounds ? corners(bounds) : null,
		center,
		initialZoom: s.initialZoom ?? 16,
		minZoom: s.minZoom ?? 14,
		maxZoom: s.maxZoom ?? 22,
		controls: { legend: indoor, zoom: true, modeToggle: true, modeBadge: indoor, ...s.controls },
		startInNetworkMode: s.startInNetworkMode ?? true,
		routing: input.routing,
		indoorLines,
		data: { generatedAt: input.generatedAt, libraryVersion: input.libraryVersion, builderVersion: input.builderVersion }
	};
}

export const libraryTarball = (version: string): string =>
	`https://github.com/nhyo/umn-campus-map/releases/download/v${version}/umn-campus-map-${version}.tgz`;

/**
 * Writes the site project into `outDir`. Files the template owns are replaced; the
 * site's node_modules and build output are kept so a rebuild is quick.
 */
export async function generateSite(outDir: string, config: SiteConfig, dataDirs: { display: string; routing: string | null }): Promise<void> {
	await mkdir(outDir, { recursive: true });
	for (const name of ['src', 'static']) await rm(join(outDir, name), { recursive: true, force: true });
	await cp(TEMPLATE_DIR, outDir, {
		recursive: true,
		filter: (source) => !/[\\/](node_modules|\.svelte-kit|build)([\\/]|$)/.test(source.slice(TEMPLATE_DIR.length - 1))
	});
	// npm leaves .gitignore files out of packages, so the template has it without the dot.
	await rename(join(outDir, 'gitignore'), join(outDir, '.gitignore'));
	const pkgPath = join(outDir, 'package.json');
	const pkg = (await readFile(pkgPath, 'utf8')).replace('__UMN_CAMPUS_MAP__', libraryTarball(config.data.libraryVersion));
	await writeFile(pkgPath, pkg);
	await writeFile(join(outDir, 'src', 'lib', 'site.config.json'), `${JSON.stringify(config, null, '\t')}\n`);
	await cp(dataDirs.display, join(outDir, 'static', 'data', 'display'), { recursive: true });
	if (dataDirs.routing) {
		await cp(dataDirs.routing, join(outDir, 'static', 'data', 'routing'), { recursive: true });
	} else {
		// No routing data: leave the library's routing module (and the data it bundles) out of the site.
		await writeFile(join(outDir, 'src', 'lib', 'route.js'), ROUTE_STUB);
	}
}

const ROUTE_STUB = `// This data set has no routing data; the route panel is not shown.
export async function loadGraph() {
	throw new Error('no routing data');
}
export async function planRoute() {
	throw new Error('no routing data');
}
export async function canStartAt() {
	return false;
}
`;

/** Data files of umn-campus-map's own routing data, which its routing module bundles (see DESIGN.md §8). */
const LIBRARY_DATA_FILES = ['manifest', 'nodes', 'edges', 'access-points', 'vertical-connectors', 'segment-attributes', 'route-status', 'outdoor-network', 'buildings'];

/** Library data files in a built site (outside its own data/ folder), with sizes. */
export async function libraryDataInSite(buildDir: string): Promise<{ file: string; bytes: number }[]> {
	if (!existsSync(buildDir)) return [];
	const out: { file: string; bytes: number }[] = [];
	for (const entry of await readdir(buildDir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		const rel = path.slice(buildDir.length + 1).replaceAll('\\', '/');
		if (rel.startsWith('data/')) continue;
		const base = entry.name.split('.')[0]!;
		if (LIBRARY_DATA_FILES.includes(base) && /\.(geo)?json$/.test(entry.name)) out.push({ file: rel, bytes: (await stat(path)).size });
	}
	return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Total size and count of the files under a folder. */
export async function folderSize(dir: string): Promise<{ files: number; bytes: number }> {
	if (!existsSync(dir)) return { files: 0, bytes: 0 };
	let files = 0;
	let bytes = 0;
	for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		files++;
		bytes += (await stat(join(entry.parentPath, entry.name))).size;
	}
	return { files, bytes };
}
