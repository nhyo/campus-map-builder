# UMN data set compared with the data bundled in umn-campus-map

Reference: `dist/data/gopher-way/*` (display data) and `dist/data/routing/*` (routing data) of the installed umn-campus-map 0.13.0 package.
Input: `data/sources/arcgis/*.geojson` and `data/sources/osm/ways.json` of the umn-campus-map repository, with the `umn` preset. The UMN data is read from its path and never copied into this project.

Acceptance tests: `tests/e2e/umn-display.test.ts` and `tests/e2e/umn-routing.test.ts`; they need `UMN_CAMPUS_MAP_REPO`.

## 1. Display data

| Layer | How it is checked | Result |
|---|---|---|
| `routes` | **End to end**: converted from ArcGIS `GW_ROUTE` | All 121 features equal on `buildingId`, `floor`, `buildingName`, `featureId` and geometry |
| `different-level` | **End to end**: converted from ArcGIS `GW_PORTION_DIFFERENT_LEVEL` | All 27 features equal |
| `buildings` | **Code-splitting rules only** | All 89 features equal on the four neutral properties |
| `hallways` | **Code-splitting rules only** | All 845 features equal on the four neutral properties |

**Limitation**: the ArcGIS services have no per-floor building outlines or hallway areas. The `buildings` and `hallways` input is the library's own files with `buildingId`, `floor`, `buildingName` and `featureId` removed. This shows that the preset splits `SITE_BUILDING_FLOOR` as the library does; it **does not show that these two layers can be made from raw data**, so it is not called an end-to-end check. The two layers first came from the GopherGo course project, which this project does not use.

## 2. Routing data

### Results

| Criterion | Result |
|---|---|
| Every schema and `validateRouteData` (the data set's own bounds and segment ids) | Pass; one warning: 8 placeholder floor transitions to review, as in the library data |
| Segment set | 148, identical |
| Building ids in `buildings.json` | 304, identical |
| Node counts by type, edge counts by mode (±5 % allowed) | **All equal**: 1268 nodes (junction 328, endpoint 22, elevator 223, floor-transition 48, wayfinding 3, stairs 51, entrance 593), 1737 edges (network 211, elevator 332, building-connection 46, floor-transition 84, hallway 12, stairs 69, outdoor-connection 593, entrance-connection 390) |
| `manifest.projectRules` | 8 rules, word for word, same order |
| Keller Hall `01-165` floor 04 → 02 | Both: `gopher-way-only`, about 18 m, one elevator leg; both pass `validatePlannedRoute` |
| `02-322` → `01-165` | Both: `full-external-fallback`, 4826 m, one outdoor walk; both pass `validatePlannedRoute` |

**Why `02-322` → `01-165` is `full-external-fallback`**: `02-322` (Coffey Hall) is on the St. Paul campus, about 5 km from Keller Hall on the Minneapolis East Bank. No Gopher Way and no short outdoor connector (at most 350 m per outdoor walk by default) joins them. With the default settings the planner returns `no-route` ("A full outdoor route is not allowed (allowFullExternalFallback: false)"); only `allowFullExternalFallback: true` gives the outdoor route. The test checks both.

The id sets of nodes, edges, vertical connectors, buildings and segment attributes are also identical, and so are the thresholds, estimates, the review list and every edge of `outdoor-network.json`.

### Remaining differences, record by record

None of these affects the criteria above.

1. **Less provenance**: the library reads each layer's edit date (`sourceUpdatedAt`) and retrieval time (`sourceRetrievedAt`) from the ArcGIS `index.json`, and writes `manifest.snapshotCheck` (bundled snapshot vs. official layers). This project does not read that UMN-specific index: layer URLs and titles are in the preset, and edit dates come only from the features' own date fields (`EditDate`, `LAST_EDITED_DATE`). Some records therefore have no `sourceUpdatedAt`, and the manifest has no `snapshotCheck`.
2. **Last digits of coordinates**: the library script converts longitude to metres at a fixed 44.977°; this project uses the two points' mean latitude, which is right at any latitude. Elevator projection points differ in the 10th decimal (2 nodes); 12 elevator edges say 2.38 m where the library says 2.37 m; 9 edges differ by 0.1 s in their estimate.
3. **`environment` of parking structures**: the library marks 9 segments in parking structures `unknown`, using its internal `building-info` table. That table is not a data file this project can read, so those segments keep the default `indoor`. Other data sets can map `routing.segments.fields.environment` from their source data.
4. **Some descriptive text**: the structure note uses the mapped value (`tunnel`) instead of the ArcGIS text ("Accessible Pedestrian Tunnel"); the closure note lacks "on the official web map"; accessible elevators without floors say "the source layer does not record floors".
5. **Id prefix of level connections**: `connection:GOPHER_WAY_LEVEL_CONNECTIONS:<id>` instead of `levelConnection:…` (162 access points). No other record refers to these ids.

## 3. Added in this project

- A switch for each of the 8 project rules, plus "same building connected"; the defaults are the UMN settings (all on).
- `snapEndpointsMeters`: joins line ends that are very close; off by default (as in UMN).
- With `walkFloorCodeChanges` off, joining gaps never crosses a floor-code change either (otherwise that rule would be bypassed).
- Outdoor ways can come from your own GeoJSON lines (written to `edges.geojson`) as well as an OSM snapshot.
