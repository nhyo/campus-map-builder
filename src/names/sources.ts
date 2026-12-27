// When is a name confirmed? When two publishers that do not depend on each other give it,
// nobody contradicts it, and the row says how the building was recognised. `names` and
// `build` both apply this: a name that does not pass stays out of the map.
// It checks that the record is complete, not that the pages really say so.

import { both, type Bilingual } from '../text.ts';

/** People write `confirmed` and `checked` rows; these are worked out by `names` each time. */
export const AUTOMATIC = ['alias', 'part', 'function', 'address', 'occupant', 'area', 'qualified'] as const;

export interface NameSource {
	url: string;
	/** The name exactly as this source writes it. */
	name: string;
	/** Day it was read, YYYY-MM-DD. */
	date: string;
	publisher?: string;
	/** Why a different wording is the same building's name, for example a short form. */
	same?: string;
}

export interface NameReview {
	ok: boolean;
	/** Independent publishers that give this name. */
	publishers: number;
	conflicts: { url: string; name: string }[];
	problems: Bilingual[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Spelling without spaces, brackets and width; "1-2" stays different from "12". */
export const nameKey = (name: string): string =>
	name
		.normalize('NFKC')
		.toLowerCase()
		.replace(/(?<=\d)[\s\p{P}\p{S}]+(?=\d)/gu, '\u0000')
		.replace(/[\s\p{P}\p{S}]+/gu, '');

/** The site that answers for a page: its domain without subdomains. */
export function siteOf(url: string): string | null {
	let page: URL;
	try {
		page = new URL(url);
	} catch {
		return null;
	}
	if (!/^https?:$/.test(page.protocol)) return null;
	// An archived copy speaks for the page it copied.
	const copy = page.hostname === 'web.archive.org' && /^\/web\/[^/]+\/(.+)$/.exec(page.pathname + page.search);
	if (copy) return siteOf(/^https?:/.test(copy[1]!) ? copy[1]! : `http://${copy[1]!}`);
	const host = page.hostname.replace(/\.$/, '');
	if (host === 'osm.org' || host.endsWith('.osm.org')) return 'openstreetmap.org';
	if (/^[\d.]+$/.test(host) || host.startsWith('[')) return host;
	const labels = host.split('.');
	const size = labels.length > 2 && labels.at(-1)!.length === 2 && /^(ac|co|com|edu|gov|mil|net|or|org|go|ne)$/.test(labels.at(-2)!) ? 3 : 2;
	return labels.slice(-size).join('.');
}

export function isDay(value: unknown): boolean {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const time = Date.parse(`${value}T00:00:00Z`);
	return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

/** Sources of one site, or of one publisher, count once. */
function independent(sources: { site: string; publisher: string }[]): number {
	const groups: Set<string>[] = [];
	for (const { site, publisher } of sources) {
		const keys = [`site:${site}`, ...(publisher ? [`by:${publisher}`] : [])];
		const joined = groups.filter((group) => keys.some((key) => group.has(key)));
		for (const group of joined) groups.splice(groups.indexOf(group), 1);
		groups.push(new Set([...keys, ...joined.flatMap((group) => [...group])]));
	}
	return groups.length;
}

export function reviewName(row: Record<string, unknown>): NameReview {
	const problems: Bilingual[] = [];
	const conflicts: NameReview['conflicts'] = [];
	const support: { site: string; publisher: string }[] = [];
	const wanted = nameKey(text(row.name));
	if (!wanted) problems.push(both('没有 name', 'no name'));
	if (!text(row.evidence)) problems.push(both('没有 evidence（怎样认出是这栋楼）', 'no evidence (how the building was recognised)'));
	const sources = Array.isArray(row.sources) ? row.sources : [];
	sources.forEach((entry, i) => {
		const source = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
		const name = text(source.name);
		const agrees = nameKey(name) === wanted || text(source.same) !== '';
		if (name && !agrees) {
			conflicts.push({ url: text(source.url), name });
			return;
		}
		const site = siteOf(text(source.url));
		const missing = [...(site ? [] : ['url']), ...(name ? [] : ['name']), ...(isDay(source.date) ? [] : ['date'])];
		if (missing.length) problems.push(both(`第 ${i + 1} 个来源的 ${missing.join('、')} 缺失或无效`, `source ${i + 1}: ${missing.join(', ')} missing or not valid`));
		else support.push({ site: site!, publisher: nameKey(text(source.publisher)) });
	});
	const publishers = independent(support);
	const enough = publishers >= 2;
	if (!enough && row.source) problems.push(both('旧格式的 source 不算数，要在 sources 里写明它的 url、name 和 date', 'the old "source" does not count; give its url, name and date in "sources"'));
	if (!enough) problems.push(both(`独立来源 ${publishers} 个，至少要 2 个`, `${publishers} independent source${publishers === 1 ? '' : 's'}, 2 needed`));
	for (const conflict of conflicts) {
		problems.push(both(`${conflict.url || '有来源'} 写的是“${conflict.name}”；是同一个名称的话，在该来源的 same 里写明理由`, `${conflict.url || 'a source'} says "${conflict.name}"; if that is the same name, say why in "same" of that source`));
	}
	return { ok: Boolean(wanted && text(row.evidence) && enough && !conflicts.length), publishers, conflicts, problems };
}

/** Rows of a name table that people answer for; tables without `status` are not name tables. */
export const needsReview = (row: Record<string, unknown>): boolean =>
	typeof row.status === 'string' && row.status !== 'checked' && !(AUTOMATIC as readonly string[]).includes(row.status) && text(row.name) !== '';
