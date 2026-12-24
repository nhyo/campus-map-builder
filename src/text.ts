// Small text helpers shared by the config loader and the commands.

import type { Lang } from './report/issues.ts';

/** A message in both languages. */
export type Bilingual = Record<Lang, string>;

export const both = (zh: string, en: string): Bilingual => ({ 'zh-CN': zh, en });

function editDistance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i += 1) {
		const next = [i];
		for (let j = 1; j <= b.length; j += 1) {
			next.push(Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
		}
		row = next;
	}
	return row[b.length]!;
}

/** The candidate that `word` is most likely a misspelling of, or null. */
export function closest(word: string, candidates: Iterable<string>): string | null {
	const plain = (s: string) => s.toLowerCase().replace(/[\s_:.-]/g, '');
	const wanted = plain(word);
	let best: string | null = null;
	let bestDistance = Infinity;
	for (const candidate of candidates) {
		const distance = editDistance(wanted, plain(candidate));
		if (distance < bestDistance) {
			best = candidate;
			bestDistance = distance;
		}
	}
	return bestDistance <= Math.max(wanted.length >= 5 ? 2 : 1, Math.floor(wanted.length / 4)) && bestDistance < wanted.length ? best : null;
}
