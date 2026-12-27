// Text of files that do not say how it is encoded, or say it in a file next to them.

const decode = (label: string, bytes: Uint8Array, fatal = false) => new TextDecoder(label, { fatal }).decode(bytes);

const valid = (label: string, bytes: Uint8Array): boolean => {
	try {
		decode(label, bytes, true);
		return true;
	} catch {
		return false;
	}
};

/** The usual encodings, most telling first: random bytes are seldom valid UTF-8, and Western text seldom valid GB 18030. */
export function guessEncoding(samples: Uint8Array[]): string {
	for (const label of ['utf-8', 'gb18030']) if (samples.every((bytes) => valid(label, bytes))) return label;
	return 'windows-1252';
}

/** Windows code pages that have a name of their own. */
const PAGES: Record<string, string> = { 65001: 'utf-8', 936: 'gb18030', 54936: 'gb18030', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr', 88591: 'iso-8859-1' };

/** An encoding name as people and programs write it ("UTF-8", "936", "ANSI 1252", "GBK"), or null. */
export function encodingLabel(name: string): string | null {
	const text = name.trim().toLowerCase();
	const page = /^(?:ansi|cp|ms|windows|oem|ibm)?[\s_-]*(\d{3,5})$/.exec(text)?.[1];
	const label = (page && (PAGES[page] ?? `windows-${page}`)) ?? text.replace(/^iso[\s_-]?8859[\s_-]?/, 'iso-8859-');
	try {
		return new TextDecoder(label).encoding;
	} catch {
		return null;
	}
}

export function decodeText(bytes: Uint8Array, label: string = guessEncoding([bytes])): string {
	return decode(label, bytes);
}
