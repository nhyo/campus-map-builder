// Links to a planned route on generated sites.
import assert from 'node:assert/strict';
import { it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript without type declarations.
import { formatRouteLink, parseRouteLink } from '../../templates/site/src/lib/route-link.js';

it('reads back what it wrote', () => {
	for (const link of [
		{ from: { buildingId: 'way/12&3 北楼' }, to: { buildingId: 'b', floor: 'B1' }, stepFree: true },
		{ from: { lat: 39.99, lng: 116.30512 }, to: { buildingId: 'b' } }
	]) {
		assert.deepEqual(parseRouteLink(formatRouteLink(link)), link);
	}
});

it('leaves other addresses alone and drops places it cannot read', () => {
	assert.equal(parseRouteLink(''), null);
	assert.equal(parseRouteLink('#legend'), null);
	assert.deepEqual(parseRouteLink('#to=b'), { to: { buildingId: 'b' } });
	assert.deepEqual(parseRouteLink('#from=@91,0&to=@x,y'), {});
});
