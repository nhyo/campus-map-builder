// The panel on phones: a sheet at the bottom of the screen with three heights.

/** @typedef {'closed' | 'half' | 'full'} SheetState */

/** Shares of the screen; `closed` leaves only the title and the tabs. The CSS of +page.svelte uses the same numbers. */
export const HALF = 0.48;
export const FULL = 0.92;

/** Same condition as the media query in +page.svelte and RoutePanel.svelte. */
export const PHONE = '(max-width: 560px), (max-width: 800px) and (orientation: portrait)';

/** A drag this long (px) moves the sheet at least one step. */
const STEP = 40;

/**
 * Where the sheet comes to rest after a drag.
 * @param {SheetState} from
 * @param {number} height height at the end of the drag, px
 * @param {{ closed: number, half: number, full: number }} heights
 * @returns {SheetState}
 */
export function settle(from, height, heights) {
	const order = /** @type {SheetState[]} */ (['closed', 'half', 'full']);
	const nearest = order.reduce((a, b) => (Math.abs(heights[b] - height) < Math.abs(heights[a] - height) ? b : a));
	const moved = height - heights[from];
	if (nearest !== from || Math.abs(moved) < STEP) return nearest;
	return order[Math.min(2, Math.max(0, order.indexOf(from) + Math.sign(moved)))];
}
