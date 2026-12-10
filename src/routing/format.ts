/**
 * Compatibility names used while assembling records for the installed routing
 * consumer. `convertRouteDataFiles(..., 'write')` changes these names to the
 * neutral data-format 2.x names on disk. They are format details, not preset
 * defaults, so routing algorithms should not invent additional names here.
 */
export const ROUTING_FORMAT = {
	networkMode: 'gopher-way',
	networkLevel: 'gopherWayLevel',
	connectsToNetwork: 'connectsToGopherWay',
	onNetwork: 'gopherWay',
	networkBuildings: 'gopherWayBuildings',
	networkBuildingsWithEntrance: 'gopherWayBuildingsWithEntrance',
	outdoorNetwork: 'umn-campus-map/outdoor-network@1'
} as const;
