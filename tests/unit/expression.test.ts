import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExpressionError, checkExpression, evaluate, isEmpty, type ExpressionInput } from '../../src/mapping/expression.ts';

const lookups = new Map([['names', new Map<string, unknown>([['LIB', 'Library']])]]);
const run = (input: ExpressionInput, properties: Record<string, unknown>, geometry?: unknown) =>
	evaluate(checkExpression(input, 'test'), { properties, geometry }, { lookups });
const value = (input: ExpressionInput, properties: Record<string, unknown> = {}) => run(input, properties).value;

describe('isEmpty', () => {
	it('treats undefined, null and blank strings as empty, but not 0 or false', () => {
		for (const v of [undefined, null, '', '   ']) assert.equal(isEmpty(v), true);
		for (const v of [0, false, 'a', ' a ']) assert.equal(isEmpty(v), false);
	});
});

describe('base values', () => {
	it('reads a field; a string is short for { field }', () => {
		assert.equal(value({ field: 'CODE' }, { CODE: 'A1' }), 'A1');
		assert.equal(value('CODE', { CODE: 'A1' }), 'A1');
		assert.equal(value('MISSING', { CODE: 'A1' }), undefined);
	});
	it('reads a dotted path when no property has that exact name', () => {
		assert.equal(value('a.b', { a: { b: 7 } }), 7);
		assert.equal(value('a.b', { 'a.b': 'flat', a: { b: 7 } }), 'flat');
	});
	it('keeps the type of a field (numbers stay numbers)', () => {
		assert.equal(value('OBJECTID', { OBJECTID: 60 }), 60);
		assert.equal(value('uid', { uid: '007' }), '007');
	});
	it('returns a constant', () => {
		assert.equal(value({ const: 'main' }), 'main');
		assert.equal(value({ const: 0 }), 0);
	});
	it('null turns the property off', () => {
		assert.equal(value(null, { x: 1 }), undefined);
	});
	it('generates a stable id from the geometry', () => {
		const geometry = { type: 'LineString', coordinates: [[1, 2], [3, 4]] };
		const a = run({ generate: 'geometry-hash' }, {}, geometry).value;
		assert.match(String(a), /^g-[0-9a-f]{12}$/);
		assert.equal(run({ generate: 'geometry-hash' }, {}, structuredClone(geometry)).value, a);
		assert.notEqual(run({ generate: 'geometry-hash' }, {}, { ...geometry, coordinates: [[1, 2], [3, 5]] }).value, a);
	});
});

describe('transform', () => {
	it('trim, upper, lower, collapseSpaces', () => {
		assert.equal(value({ field: 'v', transform: ['trim', 'upper'] }, { v: ' sci/1 ' }), 'SCI/1');
		assert.equal(value({ field: 'v', transform: ['lower'] }, { v: 'ABC' }), 'abc');
		assert.equal(value({ field: 'v', transform: ['collapseSpaces'] }, { v: 'a  \t b' }), 'a b');
	});
	it('padStart works on numbers and strings', () => {
		assert.equal(value({ field: 'v', transform: [{ padStart: [2, '0'] }] }, { v: 4 }), '04');
		assert.equal(value({ field: 'v', transform: [{ padStart: [2, '0'] }] }, { v: '12' }), '12');
	});
	it('replace uses a global regular expression', () => {
		assert.equal(value({ field: 'v', transform: [{ replace: ['^0+', ''] }] }, { v: '004' }), '4');
		assert.equal(value({ field: 'v', transform: [{ replace: ['_', '-'] }] }, { v: 'a_b_c' }), 'a-b-c');
	});
	it('toNumber and toString', () => {
		assert.equal(value({ field: 'v', transform: [{ toNumber: true }] }, { v: ' 3.5 ' }), 3.5);
		assert.equal(value({ field: 'v', transform: [{ toNumber: true }] }, { v: 'x' }), undefined);
		assert.equal(value({ field: 'v', transform: [{ toString: true }] }, { v: 12 }), '12');
	});
	it('leaves empty values alone', () => {
		assert.equal(value({ field: 'v', transform: ['trim', 'upper'] }, { v: null }), null);
	});
});

describe('match', () => {
	const code = '^(\\d{2})-([0-9A-Z]{3,4})-([0-9A-Z]{2})$';
	it('builds the value from capture groups', () => {
		assert.equal(value({ field: 'c', match: code, value: '$1-$2' }, { c: '01-165-04' }), '01-165');
		assert.equal(value({ field: 'c', match: code, value: '$3' }, { c: '01-165-04' }), '04');
	});
	it('takes the first group (or the whole match) without value', () => {
		assert.equal(value({ field: 'c', match: '/(\\w+)$' }, { c: 'LIB/2' }), '2');
		assert.equal(value({ field: 'c', match: '\\d+' }, { c: 'ab12cd' }), '12');
	});
	it('is empty when the pattern does not match', () => {
		assert.equal(value({ field: 'c', match: code, value: '$1' }, { c: 'Fairview-01' }), undefined);
	});
	it('matches numbers as text', () => {
		assert.equal(value({ field: 'c', match: '^(\\d)', value: 'F$1' }, { c: 42 }), 'F4');
	});
});

describe('map, lookup, prefix, default', () => {
	it('maps values, with * for the rest', () => {
		const expr = { field: 'ada', map: { Yes: true, No: false, '*': 'unknown' } };
		assert.equal(value(expr, { ada: 'Yes' }), true);
		assert.equal(value(expr, { ada: 'No' }), false);
		assert.equal(value(expr, { ada: 'Maybe' }), 'unknown');
		assert.equal(value({ field: 'a', map: { x: 1 } }, { a: 'y' }), 'y', 'no * keeps the value');
	});
	it('looks a value up in a table', () => {
		assert.equal(value({ field: 'b', lookup: 'names' }, { b: 'LIB' }), 'Library');
		assert.equal(value({ field: 'b', lookup: 'names' }, { b: 'XYZ' }), undefined);
		assert.throws(() => value({ field: 'b', lookup: 'nope' }, { b: 'LIB' }), ExpressionError);
	});
	it('adds a prefix and suffix only to non-empty values', () => {
		assert.equal(value({ field: 'n', transform: ['trim'], prefix: 'name:' }, { n: ' Graduate Hotel ' }), 'name:Graduate Hotel');
		assert.equal(value({ field: 'n', prefix: 'name:' }, { n: '  ' }), '  ');
		assert.equal(value({ field: 'n', suffix: '!' }, { n: 'a' }), 'a!');
	});
	it('falls back to the default', () => {
		const result = run({ field: 'f', default: 'unspecified' }, {});
		assert.deepEqual(result, { value: 'unspecified', branch: [], usedDefault: true });
		assert.equal(value({ field: 'f', default: 'unspecified' }, { f: '03' }), '03');
	});
});

describe('firstOf', () => {
	const expr: ExpressionInput = {
		firstOf: [{ field: 'code', match: '^([A-Z]+)-', value: '$1' }, { field: 'name', prefix: 'name:' }, 'raw'],
		default: 'none'
	};
	it('takes the first non-empty branch and reports which', () => {
		assert.deepEqual(run(expr, { code: 'AB-1', name: 'x' }), { value: 'AB', branch: [0], usedDefault: false });
		assert.deepEqual(run(expr, { code: 'bad', name: 'Hall' }), { value: 'name:Hall', branch: [1], usedDefault: false });
		assert.deepEqual(run(expr, { raw: 'r' }), { value: 'r', branch: [2], usedDefault: false });
		assert.deepEqual(run(expr, {}), { value: 'none', branch: [], usedDefault: true });
	});
	it('applies its own steps after the branch', () => {
		assert.equal(value({ firstOf: ['a', 'b'], transform: ['upper'] }, { b: 'x' }), 'X');
	});
});

describe('checkExpression', () => {
	const bad: [unknown, RegExp][] = [
		[{}, /exactly one of/],
		[{ field: 'a', const: 1 }, /exactly one of/],
		[{ field: '' }, /non-empty/],
		[{ field: 'a', colour: 1 }, /unknown key "colour"/],
		[{ field: 'a', transform: ['shout'] }, /unknown transform/],
		[{ field: 'a', transform: [{ padStart: [2] }] }, /padStart/],
		[{ field: 'a', match: '(' }, /invalid regular expression/],
		[{ field: 'a', value: '$1' }, /value needs match/],
		[{ firstOf: [] }, /non-empty array/],
		[{ firstOf: ['a', null] }, /cannot be null/],
		[{ firstOf: ['a', { field: 'b', match: '[' }] }, /firstOf\[1\]/],
		[{ generate: 'uuid' }, /geometry-hash/],
		[42, /expected a field name/]
	];
	for (const [input, message] of bad) {
		it(`rejects ${JSON.stringify(input)}`, () => {
			assert.throws(() => checkExpression(input, 'fields.buildingId'), (error: Error) => {
				assert.ok(error instanceof ExpressionError);
				assert.match(error.message, /^fields\.buildingId/);
				assert.match(error.message, message);
				return true;
			});
		});
	}
});
