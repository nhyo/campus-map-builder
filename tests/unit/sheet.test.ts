// The panel on phones: where it stops after a drag, and that the CSS agrees with sheet.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { FULL, HALF, PHONE, settle } from '../../templates/site/src/lib/sheet.js';

const heights = { closed: 120, half: 390, full: 750 };

describe('panel on phones', () => {
	it('goes to the nearest height, and at least one step for a clear drag', () => {
		assert.equal(settle('half', 130, heights), 'closed');
		assert.equal(settle('full', 130, heights), 'closed');
		assert.equal(settle('closed', 700, heights), 'full');
		assert.equal(settle('half', 450, heights), 'full');
		assert.equal(settle('half', 340, heights), 'closed');
		assert.equal(settle('half', 410, heights), 'half');
		assert.equal(settle('closed', 90, heights), 'closed');
	});
	it('uses the same numbers and condition in the styles', async () => {
		const read = (path: string) => readFile(new URL(`../../templates/site/src/${path}`, import.meta.url), 'utf8');
		const page = await read('routes/+page.svelte');
		for (const share of [HALF, FULL, 1 - HALF]) assert.ok(page.includes(`height: ${Math.round(share * 100)}%;`), String(share));
		for (const css of [page, await read('lib/RoutePanel.svelte')]) assert.ok(css.includes(`@media ${PHONE} {`));
	});
});
