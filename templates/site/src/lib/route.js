// Routing in the browser: loads this data set's routing files and plans routes with
// umn-campus-map's planner. The routing module is imported only when the site has
// routing data, so a map-only site does not load it.

/** @typedef {import('umn-campus-map/routing').RouteGraph} RouteGraph */

let routingModule = null;
const loadModule = async () => (routingModule ??= await import('umn-campus-map/routing'));

/**
 * Reads data/routing/manifest.json and every file it lists, then builds the graph.
 * @param {(path: string) => string} url turns a path under static/ into a URL
 */
export async function loadGraph(url) {
	const routing = await loadModule();
	const get = async (name) => {
		const response = await fetch(url(`/data/routing/${name}`));
		if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
		return response.json();
	};
	const manifest = await get('manifest.json');
	const raw = { manifest };
	await Promise.all(Object.entries(manifest.files).map(async ([key, name]) => (raw[key] = await get(name))));
	return routing.buildRouteGraph(routing.parseRouteData(raw));
}

/**
 * Plans a route between two buildings (and floors). Outdoor walking is allowed as a
 * last resort, so two places the network does not join still get a route.
 */
export async function planRoute(graph, { origin, destination, accessible, allowUnknownAccessibility }) {
	const routing = await loadModule();
	const route = await routing.planHybridRoute({
		graph,
		origin,
		destination,
		allowFullExternalFallback: true,
		preferences: { requireAccessible: accessible, allowUnknownAccessibility }
	});
	const networkName = routing.networkNameOf(graph);
	const valid = route.status === 'success' ? routing.validatePlannedRoute(graph, route).ok : false;
	return { route, steps: route.status === 'success' ? routing.getRouteInstructions(route, networkName) : [], valid };
}
