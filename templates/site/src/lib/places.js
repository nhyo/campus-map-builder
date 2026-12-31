// Finding a building by typing: names for the buildings that have none, what tells
// buildings of the same name apart, and the search itself.

/**
 * @typedef {{ id: string, name: string, labelPoint?: [number, number] | null }} Building
 * @typedef {{ id: string, name: string, hint: string, unnamed: boolean }} Place
 * @typedef {{ unnamed: string, near: (name: string) => string }} PlaceTexts
 */

/** A building without a name has its id in place of one; the map's index writes `Building <id>`. */
export const isUnnamed = (/** @type {{ id: string, name: string }} */ building) => !building.name || building.name === building.id || building.name === `Building ${building.id}`;

/** OpenStreetMap ids say nothing to a visitor; a school's own building numbers do. */
export const isCode = (/** @type {string} */ id) => !/^(node|way|relation)\/\d+$/.test(id);

/**
 * What the list says next to a building's name: its floors and number, as far as they are known,
 * or what tells it from others of its name.
 * @param {{ id: string, floors: { code: string }[], hint?: string }} building
 * @param {(count: number) => string} floorCount
 */
export function buildingFacts(building, floorCount) {
	const floors = building.floors.filter((floor) => floor.code !== 'unspecified').length;
	return [floors ? floorCount(floors) : '', isCode(building.id) ? building.id : (building.hint ?? '')].filter(Boolean).join(' · ');
}

/** @param {Building} building @param {Building[]} named */
function nearest(building, named) {
	const at = building.labelPoint;
	if (!at) return undefined;
	const shrink = Math.cos((at[1] * Math.PI) / 180);
	let best;
	let least = Infinity;
	for (const other of named) {
		if (!other.labelPoint || other.name === building.name) continue;
		const distance = Math.hypot((other.labelPoint[0] - at[0]) * shrink, other.labelPoint[1] - at[1]);
		if (distance < least) [best, least] = [other, distance];
	}
	return best?.name;
}

/**
 * The buildings to choose from, by name and with 2 before 10; those without a name last.
 * `hint` is the building's number, or for unnamed and same-named ones what they are near.
 * @param {Building[]} buildings
 * @param {string} locale
 * @param {PlaceTexts} texts
 * @returns {Place[]}
 */
export function placesOf(buildings, locale, texts) {
	const named = buildings.filter((b) => !isUnnamed(b));
	const count = new Map();
	for (const { name } of named) count.set(name, (count.get(name) ?? 0) + 1);
	const order = new Intl.Collator(locale, { numeric: true });
	return buildings
		.map((building) => {
			const unnamed = isUnnamed(building);
			const near = unnamed || count.get(building.name) > 1 ? nearest(building, named) : undefined;
			const hint = [isCode(building.id) ? building.id : '', near ? texts.near(near) : ''].filter(Boolean).join(' · ');
			return { id: building.id, name: unnamed ? texts.unnamed : building.name, hint, unnamed };
		})
		.sort((a, b) => Number(a.unnamed) - Number(b.unnamed) || order.compare(a.name, b.name) || order.compare(a.hint, b.hint));
}

/** Full-width letters and digits, capitals and spaces make no difference. */
const plain = (/** @type {string} */ text) => text.normalize('NFKC').toLowerCase();
const squeeze = (/** @type {string} */ text) => plain(text).replace(/\s+/g, '');

/**
 * The places that match what was typed, best first: every word must be in the name or the id.
 * @template {{ id: string, name: string }} T
 * @param {T[]} places in the order to keep among equals
 * @param {string} query
 * @returns {T[]}
 */
export function searchPlaces(places, query) {
	const words = plain(query).split(/\s+/).filter(Boolean);
	if (!words.length) return places;
	const whole = words.join('');
	const rank = (/** @type {T} */ place) => {
		const name = squeeze(place.name);
		const id = squeeze(place.id);
		// A map id counts only as a whole: its digits would match any house number.
		const inId = (/** @type {string} */ word) => (isCode(place.id) ? id.includes(word) : id === word || id.endsWith(`/${word}`));
		if (!words.every((word) => name.includes(word) || inId(word))) return -1;
		if (name === whole || id === whole) return 0;
		return name.startsWith(whole) ? 1 : name.includes(whole) ? 2 : 3;
	};
	return places
		.map((place, i) => ({ place, i, rank: rank(place) }))
		.filter((found) => found.rank >= 0)
		.sort((a, b) => a.rank - b.rank || a.i - b.i)
		.map((found) => found.place);
}
