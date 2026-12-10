import { readFileSync } from 'node:fs';
import type { Lang } from '../report/issues.ts';

export const EXIT = { ok: 0, dataErrors: 1, usage: 2 } as const;

export interface CommonOptions {
	config: string;
	vars: Record<string, string>;
	lang: Lang;
	json: boolean;
}

export class UsageError extends Error {}

/** Picks the Chinese or English text. */
export const t = (lang: Lang, zh: string, en: string): string => (lang === 'zh-CN' ? zh : en);

export const print = (text: string): void => {
	process.stdout.write(`${text}\n`);
};

const pkg = (name: string): { version: string } =>
	JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as { version: string };

/** Versions of this tool and of the umn-campus-map release it uses. */
export function versions(): { builder: string; library: string } {
	// package.json is not in the library's exports: go up from dist/<entry>.js.
	const library = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('umn-campus-map/routing/core')), 'utf8')) as {
		version: string;
	};
	return { builder: pkg('../../package.json').version, library: library.version };
}
