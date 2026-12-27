// Routing in the browser: loads this data set's routing files and plans routes with
// umn-campus-map/routing/core, the entry without the library's own UMN data (so the
// build carries only this data set). Imported only when the site has routing data.

let routingModule = null;
/** @type {Promise<Map<string, string> | null> | null} */
let wayNames = null;
const loadModule = async () => (routingModule ??= await import('umn-campus-map/routing/core'));

/**
 * Reads data/routing/manifest.json for the file names, then loads the graph.
 * @param {(path: string) => string} url turns a path under static/ into a URL
 * @param {boolean} [withNames] also read the street names
 */
export async function loadGraph(url, withNames = false) {
	const routing = await loadModule();
	if (withNames) wayNames ??= loadWayNames(url('/data/routing/way-names.json'));
	const response = await fetch(url('/data/routing/manifest.json'));
	if (!response.ok) throw new Error(`manifest.json: HTTP ${response.status}`);
	const manifest = await response.json();
	const sources = { manifest: url('/data/routing/manifest.json') };
	for (const [key, name] of Object.entries(manifest.files)) sources[key] = url(`/data/routing/${name}`);
	return routing.loadRouteGraph({ sources });
}

/** Street name of each way. Directions work without them. */
async function loadWayNames(path) {
	try {
		const { names } = await (await fetch(path)).json();
		return new Map(Object.entries(names).flatMap(([name, ids]) => ids.map((id) => [id, name])));
	} catch (error) {
		console.warn('No street names for the directions.', error);
		return null;
	}
}

/** Whether a route can start or end at an endpoint: a building, or a `{ lat, lng }` near a way or entrance. */
export async function canStartAt(graph, endpoint) {
	const routing = await loadModule();
	try {
		routing.resolveRouteEndpoint(graph, endpoint);
		return true;
	} catch (error) {
		if (error instanceof routing.EndpointError) return false;
		throw error;
	}
}

/** Without an indoor network there is nothing to say about a route not using it. */
function asOutdoorRoute(route) {
	if (route.routeStrategy !== 'full-external-fallback') return route;
	return { ...route, routeStrategy: 'outdoor-only', warnings: route.warnings.filter((warning) => warning.code !== 'no-gopher-way') };
}

/**
 * Plans a route between two places: buildings (and floors) or points on the map. Outdoor walking is allowed as a
 * last resort, so two places the network does not join still get a route.
 * With `outdoorOnly` (a data set without indoor lines) that is simply an outdoor route, not a fallback.
 * Returns the route; its legs carry `directions` (data) for the page to put in words, and
 * `names` has the street names for outdoorSteps in directions.js.
 */
export async function planRoute(graph, { origin, destination, accessible, allowUnknownAccessibility, outdoorOnly = false }) {
	const routing = await loadModule();
	const route = await routing.planHybridRoute({
		graph,
		origin,
		destination,
		allowFullExternalFallback: true,
		preferences: { requireAccessible: accessible, allowUnknownAccessibility }
	});
	const valid = route.status === 'success' ? routing.validatePlannedRoute(graph, route).ok : false;
	return { route: outdoorOnly ? asOutdoorRoute(route) : route, valid, names: await wayNames };
}
