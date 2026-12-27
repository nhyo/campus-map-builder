// JSON over HTTP for the fetch adapters: a timeout per request, retries with growing
// waits for network errors, timeouts, HTTP 429 and 5xx, and errors that say which
// request failed and why.

export type FetchLike = typeof fetch;

export interface HttpOptions {
	/** Tries after the first one (default 3). */
	retries?: number;
	/** Per request, in milliseconds (default 60 s). */
	timeoutMs?: number;
	/** First wait between tries, doubled each time (default 1 s). */
	backoffMs?: number;
	fetch?: FetchLike;
	/** Called before each retry, e.g. to print a line. */
	onRetry?: (info: { attempt: number; waitMs: number; reason: string }) => void;
}

/** A request that failed; `retryable` says whether trying again might help. */
export class FetchError extends Error {
	readonly url: string;
	readonly status?: number;
	readonly retryable: boolean;
	constructor(message: string, url: string, retryable: boolean, status?: number) {
		super(message);
		this.name = 'FetchError';
		this.url = url;
		this.retryable = retryable;
		this.status = status;
	}
}

/** Thrown by a `check` for an error in the body of an HTTP 200 answer. */
export class AnswerError extends Error {
	readonly retryable: boolean;
	constructor(message: string, retryable: boolean) {
		super(message);
		this.name = 'AnswerError';
		this.retryable = retryable;
	}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function once(url: string, request: RequestInit, label: string, timeoutMs: number, doFetch: FetchLike, check?: (json: unknown) => void): Promise<unknown> {
	let response: Response;
	let text: string;
	try {
		response = await doFetch(url, { ...request, signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'campus-map-builder', ...request.headers } });
		// The body can also break off or time out.
		text = await response.text();
	} catch (error) {
		const err = error as Error;
		const reason = err.name === 'TimeoutError' || err.name === 'AbortError' ? `no answer within ${timeoutMs / 1000} s` : err.message;
		throw new FetchError(`${label}: ${url} failed (${reason})`, url, true);
	}
	if (!response.ok) {
		const retryable = response.status === 429 || response.status >= 500;
		throw new FetchError(`${label}: ${url} answered HTTP ${response.status}`, url, retryable, response.status);
	}
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		throw new FetchError(`${label}: ${url} did not answer with JSON (it starts with ${JSON.stringify(text.slice(0, 80))})`, url, false, response.status);
	}
	try {
		check?.(json);
	} catch (error) {
		throw new FetchError(`${label}: ${url} reported an error: ${(error as Error).message}`, url, error instanceof AnswerError && error.retryable, response.status);
	}
	return json;
}

/**
 * Requests JSON. `label` names what is being fetched (a layer name) in messages. `check`
 * may throw for an answer that is HTTP 200 but an error (ArcGIS puts errors in the body);
 * such answers are retried only when it throws a retryable AnswerError.
 */
export async function requestJson<T = unknown>(url: string, init: RequestInit & { label: string }, options: HttpOptions = {}, check?: (json: unknown) => void): Promise<T> {
	const { retries = 3, timeoutMs = 60_000, backoffMs = 1000, fetch: doFetch = fetch, onRetry } = options;
	const { label, ...request } = init;
	for (let attempt = 0; ; attempt += 1) {
		try {
			return (await once(url, request, label, timeoutMs, doFetch, check)) as T;
		} catch (error) {
			const err = error as FetchError;
			if (!err.retryable || attempt >= retries) {
				if (attempt > 0) err.message += ` (gave up after ${attempt + 1} tries)`;
				throw err;
			}
			const waitMs = backoffMs * 2 ** attempt;
			onRetry?.({ attempt: attempt + 1, waitMs, reason: err.message });
			await sleep(waitMs);
		}
	}
}
