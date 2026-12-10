// Mapping expressions: how one target property is computed from a source feature.
//
// An expression is a JSON object (or a string, short for { field: "<name>" }).
// It is evaluated in this order:
//   1. base value: `field`, `const`, `firstOf` (first non-empty branch) or `generate`
//   2. `transform` steps, in order
//   3. `match` (+ `value`): a regular expression; no match makes the value empty
//   4. `map`: value table, "*" for any other value
//   5. `lookup`: the value is a key into a named lookup table
//   6. `prefix` / `suffix`
//   7. `default`, when the value is still empty
// Empty means undefined, null, or a string that is blank once trimmed.

import { createHash } from 'node:crypto';

export type Transform =
	| 'trim'
	| 'upper'
	| 'lower'
	| 'collapseSpaces'
	| { padStart: [number, string] }
	| { replace: [string, string] }
	| { toNumber: true }
	| { toString: true };

export interface Expression {
	field?: string;
	const?: unknown;
	firstOf?: ExpressionInput[];
	/** `geometry-hash`: a stable id from the feature's geometry (for missing line ids). */
	generate?: 'geometry-hash';
	transform?: Transform[];
	match?: string;
	value?: string;
	map?: Record<string, unknown>;
	lookup?: string;
	prefix?: string;
	suffix?: string;
	default?: unknown;
}

/** A string is short for `{ field }`; `null` turns the property off. */
export type ExpressionInput = string | Expression | null;

export interface EvaluationInput {
	properties: Record<string, unknown> | null | undefined;
	geometry?: unknown;
}

export interface EvaluationContext {
	lookups?: ReadonlyMap<string, ReadonlyMap<string, unknown>>;
}

export interface EvaluationResult {
	value: unknown;
	/** Indexes of the `firstOf` branches taken, outermost first (empty without `firstOf`). */
	branch: number[];
	/** The value came from `default`. */
	usedDefault: boolean;
}

const EXPRESSION_KEYS = new Set([
	'field',
	'const',
	'firstOf',
	'generate',
	'transform',
	'match',
	'value',
	'map',
	'lookup',
	'prefix',
	'suffix',
	'default'
]);

export function isEmpty(value: unknown): boolean {
	return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

export class ExpressionError extends Error {
	readonly path: string;
	constructor(path: string, message: string) {
		super(`${path}: ${message}`);
		this.name = 'ExpressionError';
		this.path = path;
	}
}

const regexCache = new Map<string, RegExp>();
function regex(source: string, path: string): RegExp {
	let re = regexCache.get(source);
	if (!re) {
		try {
			re = new RegExp(source);
		} catch (error) {
			throw new ExpressionError(path, `invalid regular expression ${JSON.stringify(source)}: ${(error as Error).message}`);
		}
		regexCache.set(source, re);
	}
	return re;
}

/**
 * Checks the shape of an expression and returns it in object form. Throws an
 * `ExpressionError` naming the path of the first problem.
 */
export function checkExpression(input: unknown, path: string): Expression | null {
	if (input === null) return null;
	if (typeof input === 'string') {
		if (!input) throw new ExpressionError(path, 'field name is empty');
		return { field: input };
	}
	if (typeof input !== 'object' || Array.isArray(input)) {
		throw new ExpressionError(path, 'expected a field name, an expression object or null');
	}
	const expr = input as Record<string, unknown>;
	for (const key of Object.keys(expr)) {
		if (!EXPRESSION_KEYS.has(key)) throw new ExpressionError(path, `unknown key "${key}"`);
	}
	const bases = ['field', 'const', 'firstOf', 'generate'].filter((key) => key in expr);
	if (bases.length !== 1) {
		throw new ExpressionError(path, 'needs exactly one of field, const, firstOf, generate');
	}
	if ('field' in expr && (typeof expr.field !== 'string' || !expr.field)) {
		throw new ExpressionError(path, 'field must be a non-empty string');
	}
	if ('generate' in expr && expr.generate !== 'geometry-hash') {
		throw new ExpressionError(path, 'generate must be "geometry-hash"');
	}
	let firstOf: Expression[] | undefined;
	if ('firstOf' in expr) {
		if (!Array.isArray(expr.firstOf) || expr.firstOf.length === 0) {
			throw new ExpressionError(path, 'firstOf must be a non-empty array');
		}
		firstOf = expr.firstOf.map((branch, i) => {
			if (branch === null) throw new ExpressionError(`${path}.firstOf[${i}]`, 'a branch cannot be null');
			return checkExpression(branch, `${path}.firstOf[${i}]`)!;
		});
	}
	if ('transform' in expr) {
		if (!Array.isArray(expr.transform)) throw new ExpressionError(path, 'transform must be an array');
		expr.transform.forEach((step, i) => checkTransform(step, `${path}.transform[${i}]`));
	}
	if ('match' in expr) {
		if (typeof expr.match !== 'string') throw new ExpressionError(path, 'match must be a string');
		regex(expr.match, `${path}.match`);
	}
	if ('value' in expr) {
		if (!('match' in expr)) throw new ExpressionError(path, 'value needs match');
		if (typeof expr.value !== 'string') throw new ExpressionError(path, 'value must be a string');
	}
	if ('map' in expr && (typeof expr.map !== 'object' || expr.map === null || Array.isArray(expr.map))) {
		throw new ExpressionError(path, 'map must be an object');
	}
	for (const key of ['lookup', 'prefix', 'suffix'] as const) {
		if (key in expr && typeof expr[key] !== 'string') throw new ExpressionError(path, `${key} must be a string`);
	}
	return firstOf ? ({ ...expr, firstOf } as Expression) : (expr as Expression);
}

/** A checked expression: `firstOf` branches are already in object form. */
type CheckedBranches = Expression & { firstOf?: Expression[] };

function checkTransform(step: unknown, path: string): void {
	if (typeof step === 'string') {
		if (!['trim', 'upper', 'lower', 'collapseSpaces'].includes(step)) {
			throw new ExpressionError(path, `unknown transform "${step}"`);
		}
		return;
	}
	if (!step || typeof step !== 'object' || Array.isArray(step) || Object.keys(step).length !== 1) {
		throw new ExpressionError(path, 'a transform is a name or an object with one key');
	}
	const [key, arg] = Object.entries(step)[0]!;
	switch (key) {
		case 'padStart':
			if (!Array.isArray(arg) || typeof arg[0] !== 'number' || typeof arg[1] !== 'string' || !arg[1]) {
				throw new ExpressionError(path, 'padStart takes [length, "fill"]');
			}
			return;
		case 'replace':
			if (!Array.isArray(arg) || typeof arg[0] !== 'string' || typeof arg[1] !== 'string') {
				throw new ExpressionError(path, 'replace takes ["pattern", "replacement"]');
			}
			regex(arg[0], path);
			return;
		case 'toNumber':
		case 'toString':
			if (arg !== true) throw new ExpressionError(path, `${key} takes true`);
			return;
		default:
			throw new ExpressionError(path, `unknown transform "${key}"`);
	}
}

function readField(properties: EvaluationInput['properties'], field: string): unknown {
	if (!properties) return undefined;
	if (field in properties) return properties[field];
	let value: unknown = properties;
	for (const part of field.split('.')) {
		if (!value || typeof value !== 'object') return undefined;
		value = (value as Record<string, unknown>)[part];
	}
	return value;
}

const asText = (value: unknown): string | null =>
	typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;

function applyTransform(value: unknown, step: Transform): unknown {
	if (isEmpty(value) && typeof step === 'string') return value;
	if (typeof step === 'string') {
		if (typeof value !== 'string') return value;
		switch (step) {
			case 'trim':
				return value.trim();
			case 'upper':
				return value.toUpperCase();
			case 'lower':
				return value.toLowerCase();
			case 'collapseSpaces':
				return value.replace(/\s+/g, ' ');
		}
	}
	if ('padStart' in step) {
		const text = asText(value);
		return text === null || text === '' ? value : text.padStart(step.padStart[0], step.padStart[1]);
	}
	if ('replace' in step) {
		const text = asText(value);
		return text === null ? value : text.replace(new RegExp(step.replace[0], 'g'), step.replace[1]);
	}
	if ('toNumber' in step) {
		const text = asText(value);
		if (text === null || text.trim() === '') return value;
		const number = Number(text);
		return Number.isFinite(number) ? number : undefined;
	}
	if ('toString' in step) return asText(value) ?? value;
	return value;
}

function applyMatch(value: unknown, pattern: string, template: string | undefined): unknown {
	const text = asText(value);
	if (text === null) return undefined;
	const match = regex(pattern, 'match').exec(text);
	if (!match) return undefined;
	if (template === undefined) return match[1] ?? match[0];
	return template.replace(/\$(\d)/g, (_, n: string) => match[Number(n)] ?? '');
}

function geometryHash(geometry: unknown): string {
	return `g-${createHash('sha256').update(JSON.stringify(geometry ?? null)).digest('hex').slice(0, 12)}`;
}

/** Evaluates a checked expression against one feature. */
export function evaluate(
	expr: Expression | null,
	input: EvaluationInput,
	context: EvaluationContext = {}
): EvaluationResult {
	if (expr === null) return { value: undefined, branch: [], usedDefault: false };
	let value: unknown;
	let branch: number[] = [];
	if (expr.field !== undefined) {
		value = readField(input.properties, expr.field);
	} else if ('const' in expr) {
		value = expr.const;
	} else if (expr.generate === 'geometry-hash') {
		value = geometryHash(input.geometry);
	} else if (expr.firstOf) {
		value = undefined;
		const branches = (expr as CheckedBranches).firstOf!;
		for (let i = 0; i < branches.length; i += 1) {
			const result = evaluate(branches[i]!, input, context);
			if (!isEmpty(result.value)) {
				value = result.value;
				branch = [i, ...result.branch];
				break;
			}
		}
	}
	for (const step of expr.transform ?? []) value = applyTransform(value, step);
	if (expr.match !== undefined && !isEmpty(value)) value = applyMatch(value, expr.match, expr.value);
	if (expr.map && !isEmpty(value)) {
		const key = String(value);
		value = Object.hasOwn(expr.map, key) ? expr.map[key] : Object.hasOwn(expr.map, '*') ? expr.map['*'] : value;
	}
	if (expr.lookup !== undefined && !isEmpty(value)) {
		const table = context.lookups?.get(expr.lookup);
		if (!table) throw new ExpressionError('lookup', `unknown lookup table "${expr.lookup}"`);
		value = table.get(String(value));
	}
	if (!isEmpty(value) && (expr.prefix !== undefined || expr.suffix !== undefined)) {
		value = `${expr.prefix ?? ''}${asText(value) ?? ''}${expr.suffix ?? ''}`;
	}
	if (isEmpty(value) && 'default' in expr) return { value: expr.default, branch, usedDefault: true };
	return { value, branch, usedDefault: false };
}
