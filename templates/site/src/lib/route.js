// Routing in the browser: loads this data set's routing files and plans routes with
// umn-campus-map/routing/core, the entry without the library's own UMN data (so the
// build carries only this data set). Imported only when the site has routing data.

let routingModule = null;
const loadModule = async () => (routingModule ??= await import('umn-campus-map/routing/core'));

/**
 * Reads data/routing/manifest.json for the file names, then loads the graph.
 * @param {(path: string) => string} url turns a path under static/ into a URL
 */
export async function loadGraph(url) {
	const routing = await loadModule();
	const response = await fetch(url('/data/routing/manifest.json'));
	if (!response.ok) throw new Error(`manifest.json: HTTP ${response.status}`);
	const manifest = await response.json();
	const sources = { manifest: url('/data/routing/manifest.json') };
	for (const [key, name] of Object.entries(manifest.files)) sources[key] = url(`/data/routing/${name}`);
	return routing.loadRouteGraph({ sources });
}

/**
 * Plans a route between two buildings (and floors). Outdoor walking is allowed as a
 * last resort, so two places the network does not join still get a route.
 * Returns the route; its legs carry `directions` (data) for the page to put in words.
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
	const valid = route.status === 'success' ? routing.validatePlannedRoute(graph, route).ok : false;
	return { route, valid };
}
