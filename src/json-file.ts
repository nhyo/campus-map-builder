// Reads JSON files the user wrote or downloaded, with errors that say what to do.

import { readFile } from 'node:fs/promises';
import { both, type Bilingual } from './text.ts';

export class JsonFileError extends Error {
	readonly kind: 'missing' | 'read' | 'syntax';
	readonly text: Bilingual;
	constructor(kind: JsonFileError['kind'], text: Bilingual) {
		super(text.en);
		this.name = 'JsonFileError';
		this.kind = kind;
		this.text = text;
	}
}

/** Parses a JSON file. A byte order mark (Notepad and PowerShell 5 write one) is ignored. */
export async function readJsonFile(path: string): Promise<unknown> {
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		const { code, message } = error as NodeJS.ErrnoException;
		if (code === 'ENOENT') throw new JsonFileError('missing', both('文件不存在', 'the file does not exist'));
		if (code === 'EISDIR') throw new JsonFileError('read', both('这是文件夹，不是文件', 'this is a folder, not a file'));
		throw new JsonFileError('read', both(`无法读取（${message}）`, `cannot be read (${message})`));
	}
	try {
		return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch (error) {
		const reason = (error as Error).message;
		throw new JsonFileError('syntax', both(`不是有效的 JSON（${reason}）`, `not valid JSON (${reason})`));
	}
}

/** The reason of a failed read in both languages, for reports. */
export const readFailure = (error: unknown): Bilingual =>
	error instanceof JsonFileError ? error.text : both((error as Error).message, (error as Error).message);
