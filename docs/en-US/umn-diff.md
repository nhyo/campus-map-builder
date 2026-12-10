# UMN data set comparison (stage B)

Compared on 2026-12-10. Reference: `dist/data/gopher-way/*` (display data) and `dist/data/routing/*` (routing data) of the installed umn-campus-map 0.15.1 package. These files have the same content as in 0.13.0, only with CRLF line endings, so the comparison is by JSON content, not by bytes.

Two inputs were compared:

- **Offline**: the snapshots in the umn-campus-map repository, `data/sources/` (ArcGIS fetched 2026-12-03, `GW_FP_GROSS_AREA` and `GW_CIRCULATION_AREAS` added on 12-10; OSM base 2026-12-03). This is the input the bundled data was built from.
- **Live**: all 19 sources (17 ArcGIS layers, the closure sketches of the web map, OSM) fetched again from the official services by `campus-map-builder fetch` on 2026-12-10, into the system temp folder and not kept.

To reproduce:

```sh
campus-map-builder fetch                       # config: { "preset": "umn", "vars": { "UMN_SOURCES": "sources" } }
campus-map-builder build
campus-map-builder compare out node_modules/umn-campus-map/dist/data --routes tests/e2e/umn-routes.json --sample 50
```

Tests: `tests/e2e/umn-display.test.ts`, `tests/e2e/umn-routing.test.ts` (offline, need `UMN_CAMPUS_MAP_REPO`), `tests/e2e/umn-live.test.ts` (live, needs `CMB_LIVE_FETCH=1`).

## 1. Display data

All four files are built **end to end** from the official layers and compared with the bundled files feature by feature on `buildingId`, `floor`, `buildingName`, `featureId` and geometry.

| Bundled file | Official layer | Features | Offline | Live |
|---|---|---|---|---|
| buildings.geojson | GW_FP_GROSS_AREA/FeatureServer/8 | 89 | all equal | all equal |
| hallways.geojson | GW_CIRCULATION_AREAS/FeatureServer/7 | 845 | all equal | all equal |
| routes.geojson | GW_ROUTE/FeatureServer/4 | 121 | all equal | all equal |
| different-level.geojson | GW_PORTION_DIFFERENT_LEVEL/FeatureServer/3 | 27 | all equal | all equal |

**No differences.** The earlier statement that there were no per-floor source layers, so that buildings and hallways could only be checked for their code-splitting rules, was wrong and has been corrected.

## 2. Routing data

### 2.1 Offline (the library's snapshots)

| Item | Result |
|---|---|
| All counts (nodes by type, edges by mode, vertical connectors, access points, buildings, outdoor network, …) | All equal: 1268 nodes, 1737 edges, 401 vertical connectors, 626 access points, 304 buildings for route ends, 29490 outdoor nodes and 43528 outdoor edges |
| Id sets of the 8 files | All equal |
| Every record of the 8 files (generation times aside) | All equal |
| Schemas and `validateRouteData` | Both: 0 errors, 1 warning (8 placeholder floor transitions to review) |
| Manifest | Differs only in `snapshotCheck.bundledSnapshot`: the library writes its own path `src/lib/data/gopher-way/…`, the builder `data/display/…` |
| Routes: 9 fixed routes + 50 random building pairs | All 59 equal in status, strategy, distance, floors, leg modes and failure reasons; all pass `validatePlannedRoute` |

Note: the library's building footprint snapshot has only `OBJECTID,SITE_BUILDING,BLDG_NAME_LABEL`, no building type (the library reads types from its building-info table). The offline test adds `BLDG_TYPE` to a temporary copy from the installed package's `umn-campus-map/building-info`; without it, 9 segments in parking structures get `environment` `indoor` instead of `unknown`. A live fetch takes `BLDG_TYPE` from the layer directly.

Fixed routes (`tests/e2e/umn-routes.json`):

| Route | Result (equal on both) |
|---|---|
| Keller Hall floor 04 → 02 | gopher-way-only, about 18 m, one elevator leg |
| The Barn (01-050) → Centennial Hall (01-068) | gopher-way-with-outdoor-connector, about 988 m |
| Coffey Hall (St. Paul) → Keller Hall, defaults | no-route, reason `full-fallback-not-allowed` |
| Coffey Hall (St. Paul) → Keller Hall, full outdoor allowed | full-external-fallback, 4826 m |
| Borlaug Hall (St. Paul) → Coffman Union, full outdoor allowed | full-external-fallback |
| Keller Hall floor 04 → Walter Library, step-free | equal |
| The same, known accessible connections only (`allowUnknownAccessibility: false`) | equal |
| Coffman Union → Mayo, step-free | equal |
| Coffman Union → Mayo, avoid stairs and floor changes | equal |

Why `02-322 → 01-165` is `full-external-fallback`: Coffey Hall is on the St. Paul campus, about 5 km from Keller Hall; no Gopher Way and no short outdoor connector (at most 350 m per outdoor walk by default) joins them. With the defaults the planner returns no-route; it gives a route only when a full outdoor route is allowed.

### 2.2 Live (fetched again on 2026-12-10)

| Item | Result |
|---|---|
| Counts of nodes, edges, vertical connectors, access points, segment attributes, status | Equal |
| Segment attributes (148), vertical connectors (401), access points (626), status (1175) | Every record equal (parking structures too: the fetch takes `BLDG_TYPE`) |
| Nodes, edges | One on each side only (row 2 below); `sourceUpdatedAt` differs on 167 OSM entrance nodes |
| Buildings | 304 equal; the entrance node of 01-229 differs |
| Outdoor network | 43541 edges vs 43528: 74 differ, 31 only in the builder's, 18 only in the library's |
| Routes (9 fixed + 50 random) | 58 equal, 1 differs (row 4 below) |

To find where the differences come from, the data was built again from the freshly fetched ArcGIS layers with the library's old OSM snapshot: every record of the 8 files then equals the library's, all 59 routes are equal, and the manifest differs only in retrieval times, the edit date of the building layer and the `snapshotCheck` path. So every live difference comes from updated source data:

| # | Difference | Category | Cause |
|---|---|---|---|
| 1 | `sourceUpdatedAt` of 167 OSM entrance nodes; manifest `outdoorSource` (`osmBase`, `retrievedAt`) | Source data updated | OSM base time 2026-12-03 → 2026-12-10 |
| 2 | 01-229 has OSM entrance `entrance:osm:1706592143` instead of the synthetic entrance `entrance:building:01-229` (and their outdoor links) | Source data updated | OSM added the `entrance=main` node 1706592143; with a mapped entrance the building needs no synthetic one |
| 3 | Outdoor network: 74 edges differ, 31 only in the builder's, 18 only in the library's; OSM ways 16692 → 16694 | Source data updated | OSM edits, e.g. sidewalk way 431328205 was deleted |
| 4 | Random route 01-180 → 02-376: provider-error (the local OSM network does not connect them) vs the library's full-external-fallback, 4310 m | Source data updated | Same edits: the outdoor network between the two points is broken now. With the old OSM snapshot the result equals the library's |
| 5 | Manifest `sourceRetrievedAt`, `sources[].retrievedAt` | Source data updated | Different retrieval time |
| 6 | Manifest `sourceUpdatedAt`, `dataLastEditDate` of the building layer in `sources` (2026-12-02 → 2026-12-09) | Source data updated | The official layer's edit date changed; the fields taken (geometry, `SITE_BUILDING`, `BLDG_NAME_LABEL`) did not |
| 7 | Manifest `snapshotCheck.bundledSnapshot` | Different path (not an error) | The library writes its own path, the builder `data/display/…` |

**Builder issues** found by the comparison and fixed (in the stage B commits): how source names are written, a layer's edit date for features without their own, the latitude of the degree-to-metre conversion (new `projection.referenceLatitude`), `environment` of parking structures (new `environmentByBuildingType`), some descriptive texts (new `noteName`, `idPrefix`, `note`, `structure`), closure text shared by sketches of the same closure, `snapshotCheck`. After these fixes no offline difference remains.

**Issues in the library's own scripts**: none found.

## 3. Changes needed in the library

See DESIGN.md §8 items 6–8; the copyable request is `umn-campus-map-change-request.md` in the folder above the project: `manifest.generator` (data format 2.1.0), floor names and warning texts from `labels`, line endings of the packaged data files.
