import { readFileSync } from 'node:fs';
import type { Lang } from '../report/issues.ts';
import type { Bilingual } from '../text.ts';

export const EXIT = { ok: 0, dataErrors: 1, usage: 2 } as const;

export interface CommonOptions {
	config: string;
	vars: Record<string, string>;
	lang: Lang;
	json: boolean;
}

/** A wrong command line; exit code 2. */
export class UsageError extends Error {
	readonly text: Bilingual;
	constructor(text: Bilingual) {
		super(text.en);
		this.text = text;
	}
}

/** Picks the Chinese or English text. */
export const t = (lang: Lang, zh: string, en: string): string => (lang === 'zh-CN' ? zh : en);

let capture: string[] | null = null;

export const print = (text: string): void => {
	if (capture) capture.push(text);
	else process.stdout.write(`${text}\n`);
};

/** Runs a command and returns what it would have printed. */
export async function captured(run: () => Promise<number>): Promise<{ code: number; text: string }> {
	const before = capture;
	const lines: string[] = (capture = []);
	try {
		return { code: await run(), text: lines.join('\n') };
	} finally {
		capture = before;
	}
}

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
