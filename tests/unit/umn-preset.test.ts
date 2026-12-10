// The UMN preset's location rules must give what umn-campus-map's own parseLocation
// gives (the library does not export it; this is a copy of its rules for the test).
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';
import { resolveConfig } from '../../src/config/load.ts';
import { evaluate, isEmpty } from '../../src/mapping/expression.ts';

const STANDARD_CODE = /^(\d{2})-([0-9A-Z]{3,4})-([0-9A-Z]{2})$/;
function libraryParseLocation(raw: unknown, label: unknown) {
	const value = typeof raw === 'string' ? raw.trim() : '';
	const name = typeof label === 'string' ? label.trim() : '';
	const match = STANDARD_CODE.exec(value);
	if (match) return { buildingId: `${match[1]}-${match[2]}`, floor: match[3] };
	let floor = 'unspecified';
	let prefix = value;
	const dash = value.lastIndexOf('-');
	if (dash >= 0) {
		floor = value.slice(dash + 1).trim() || 'unspecified';
		prefix = value.slice(0, dash).trim();
	}
	if (name) return { buildingId: `name:${name}`, floor };
	if (prefix) return { buildingId: `raw:${prefix}`, floor };
	return { buildingId: null, floor };
}

const cases: [unknown, unknown][] = [
	['01-165-04', 'Keller Hall'],
	[' 01-165-04 ', null],
	['02-322-0B', 'Something'],
	['01-0165-SB', undefined],
	['Fairview-01', 'University of Minnesota Medical Ctr - Fairview'],
	['Graduate Hotel - 02', 'Graduate Hotel'],
	['Graduate Hotel - 02', null],
	['Graduate Hotel - 02', '  '],
	['NoDash', null],
	['NoDash', 'Named'],
	['Trailing-', null],
	['-04', null],
	['a - b - c', null],
	['01-165-4', null],
	['01-165-04-X', null],
	['', 'Only Name'],
	[null, 'Only Name'],
	[null, null],
	['', '']
	// Not covered: a non-string code. The library ignores it; the preset reads it as text.
	// SITE_BUILDING_FLOOR is a text field in every UMN layer.
];

describe('UMN preset: building and floor rules', async () => {
	// An error here must fail a test: thrown from an async describe it would only drop the cases.
	let loaded: Awaited<ReturnType<typeof resolveConfig>>;
	try {
		loaded = await resolveConfig({ preset: 'umn', vars: { UMN_SOURCES: tmpdir() } }, tmpdir());
	} catch (error) {
		it('loads the umn preset', () => {
			throw error;
		});
		return;
	}
	const { buildingId, floor, buildingName } = loaded.fields.routes;
	for (const [code, label] of cases) {
		it(`${JSON.stringify(code)} / ${JSON.stringify(label)}`, () => {
			const properties = { SITE_BUILDING_FLOOR: code, BLDG_NAME_LABEL: label };
			const expected = libraryParseLocation(code, label);
			const id = evaluate(buildingId!, { properties }).value;
			assert.equal(id ?? null, expected.buildingId);
			assert.equal(evaluate(floor!, { properties }).value, expected.floor);
			const name = typeof label === 'string' && label.trim() ? label.trim() : undefined;
			const mapped = evaluate(buildingName!, { properties }).value;
			assert.equal(isEmpty(mapped) ? undefined : mapped, name);
		});
	}
});
