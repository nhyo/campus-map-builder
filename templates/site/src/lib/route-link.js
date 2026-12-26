// A planned route as a link: the form's values in the part of the address after `#`,
// which browsers do not send to the server.

/** @typedef {{ buildingId: string, floor?: string } | { lat: number, lng: number }} LinkPlace a building (and floor), or a point on the map */
/** @typedef {{ from?: LinkPlace, to?: LinkPlace, stepFree?: boolean }} RouteLink */

/** @param {LinkPlace} place */
function formatPlace(place) {
	// Five decimals are about a metre.
	return 'buildingId' in place ? place.buildingId : `@${place.lat.toFixed(5)},${place.lng.toFixed(5)}`;
}

/** @returns {LinkPlace | undefined} */
function parsePlace(/** @type {string | null} */ text, /** @type {string | null} */ floor) {
	if (!text) return undefined;
	if (!text.startsWith('@')) return floor ? { buildingId: text, floor } : { buildingId: text };
	const match = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(text);
	if (!match) return undefined;
	const [lat, lng] = [Number(match[1]), Number(match[2])];
	return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

/** The link's `#…` part. @param {RouteLink} link */
export function formatRouteLink(link) {
	const params = new URLSearchParams();
	for (const side of /** @type {const} */ (['from', 'to'])) {
		const place = link[side];
		if (!place) continue;
		params.set(side, formatPlace(place));
		if ('buildingId' in place && place.floor) params.set(`${side}Floor`, place.floor);
	}
	if (link.stepFree) params.set('stepFree', '1');
	return `#${params.toString().replaceAll('%40', '@').replaceAll('%2C', ',')}`;
}

/**
 * Reads the `#…` part of an address; null when it is not a route link.
 * @param {string} hash
 * @returns {RouteLink | null}
 */
export function parseRouteLink(hash) {
	const params = new URLSearchParams(hash.replace(/^#/, ''));
	if (!params.has('from') && !params.has('to')) return null;
	/** @type {RouteLink} */
	const link = {};
	const from = parsePlace(params.get('from'), params.get('fromFloor'));
	const to = parsePlace(params.get('to'), params.get('toFloor'));
	if (from) link.from = from;
	if (to) link.to = to;
	if (params.get('stepFree') === '1') link.stepFree = true;
	return link;
}
