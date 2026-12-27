# campus-map-builder · AI guide

Read this file before using or changing the builder. Use it to choose a workflow, then open the schema, implementation and tests for the part you are working on. The CLI and schema in the current checkout define the supported flags and configuration keys.

## Choose a workflow

| User goal | Start here |
| --- | --- |
| Find data for a new campus | Read [FIND_MAP_DATA_PROMPT.md](FIND_MAP_DATA_PROMPT.md). Gather and verify the source files before writing mappings. |
| Use existing GIS files | Convert them to local WGS 84 GeoJSON if needed. Run `create <folder>`, or `init` and then `inspect <files> --write`, and check the drafted mapping against actual sample properties. |
| Rebuild UMN | Use `preset: "umn"` with `UMN_SOURCES` pointing at the snapshot directory containing `arcgis/` and `osm/`. |
| Update an existing dataset | Keep the prior snapshots and output. Build and validate from a new snapshot directory. Use `compare` before replacing data consumed by an app. |
| Deliver a new map site | Run `site --build` after `build` and `validate`. Deploy `out/site/build/` for the default output path. |
| Diagnose mismatched geometry, fields or routes | Read the actual source sample, `out/report.json`, and `out/build.json`. For routing, inspect `out/data/routing/manifest.json` and `needsManualReview`. |

## Setup and CLI

- Run from the builder checkout with Node.js 24+ and `npm ci`, or install the `.tgz` of a [release](https://github.com/nhyo/campus-map-builder/releases) and use the `campus-map-builder` command. The builder is not on npm. `package.json` pins the `umn-campus-map` release used by the build and validation code.
- Invoke the CLI with `npm run cli -- <command>`. `--config` defaults to `campus-map.config.json` in the current directory. Relative input paths, `output.dir` and the `fetch --out` directory resolve from the config file's directory. `${NAME}` substitution applies to file paths, and `--var NAME=value` overrides `vars`. Pass the same overrides whenever a command reloads the config.
- `create <folder> --name <network name>` runs `init`, `inspect --write`, `names --write` (OSM buildings only), `build` and `site --build` on every GeoJSON file and OSM snapshot under the folder. It stops with exit code 1 when a file is broken or the mapping is incomplete, and can be run again. It does not run `fetch`. Every polygon file counts as buildings unless its name suggests hallways or it is the campus boundary (by its name, or because its few areas surround most other buildings), so read the list of files it prints (`files` and `skipped` in `--json`) before trusting the map.
- `init [dir] --name <network name>` writes a starter config, and `--preset umn` starts from the preset. It never overwrites a config.
- `inspect <file...>` lists each field with its fill rate, distinct values and examples, guesses the layer and drafts a mapping with the reason for each line. Pass all files in one call, routing data included, so that it can check that they share building IDs. Outdoor paths (GeoJSON lines or `sources/osm/ways.json`) and points of entrances, elevators and stairs are recognised by file name or OSM fields and written to `routing`; files the build could not use yet are left out with the reason. A file that mixes kinds (hallway lines, elevator, stairs and entrance points) is split by its `kind` field, or a similar one, into inputs with `where`; the features left over are listed. Outdoor paths need a file of their own. `--write` adds files and missing mappings under `layers.<layer>.fields` and changes nothing that is already mapped. `--layer` overrides the guess. The draft is a guess to verify, and targets without evidence stay open.
- `fetch` uses the source definitions already in `fetch.arcgis`, `fetch.webMapSketches` or `fetch.overpass`. Use `--dry-run` to inspect the configured sources and `--only name1,name2` to select them. Direct downloads, WFS and other APIs can be acquired separately and supplied as local inputs. `--out` controls where snapshots are saved. Set `inputs` or their variables to read from that location.
- When there is no better source, `fetch.overpass` with `"area": { "osm": "way/<id>" }` (or `relation/<id>`, the campus outline in OpenStreetMap) `"buildings": true` and `"places": true` writes `sources/osm/buildings.geojson` with a unique `osmId`, and the named places that `names` uses. Do not write a separate conversion script for this. Credit "© OpenStreetMap contributors".
- `names --write` sorts out OSM buildings without a name and connects `sources/names.json` to the config. Look up the large buildings in `sources/names-pending.json`, following "补全建筑名称" in [the discovery prompt](FIND_MAP_DATA_PROMPT.md), and add them as `confirmed` rows with `evidence` and at least two independent `sources` (`url`, `name` as written there, `date`). Only enter pages you opened. `names` and `build` keep a name with fewer sources, or with a source that contradicts it, out of the map. Put the school's list of buildings in `sources/name-lists.json` to check the names OSM already has; if it has coordinates, save it as GeoJSON and give it as `file`, so that `names` pairs buildings by position. Do not write a matching script for this. Do not edit the snapshot or guess names.
- `build` and `validate` plan routes between buildings and report the result as “Navigation check” (`navigability` in `build.json` and `--json`). `building-cut-off` and `route-sample-failed` are warnings: fix the paths or entrances, or tell the user which buildings have no routes. Inside the main network only a sample of 50 routes is planned.
- `build` works from local snapshots. `validate --data <generated-directory>` checks a copied output without the original config. `compare <old-dir> <new-dir> --out <report-dir>` compares the generated data. Add `--routes <cases.json>` for fixed route checks. `site --build` can access the network for npm dependency installation.
- Use `--lang zh-CN|en` for reports and `--json` for tool-readable command results. Exit codes are 0 ok, 1 data errors, 2 config or usage error and 3 internal error. With `--json`, a config or usage failure prints `{ ok: false, error: { kind, problems } }`. Check the exit code and report contents before calling a run successful.

## Configure the data

Every option is in the [configuration reference](docs/en-US/configuration.md), and the routing assumptions are in [routing rules](docs/en-US/rules.md).

| Input key | Expected GeoJSON geometry |
| --- | --- |
| `inputs.buildings` | `Polygon` or `MultiPolygon` for building or floor outlines |
| `inputs.hallways` | `Polygon` or `MultiPolygon` for hallway areas |
| `inputs.routes` | `LineString` or `MultiLineString` for walkable indoor connections |
| `inputs.differentLevel` | `LineString` or `MultiLineString` for connections that change levels |

- Use local GeoJSON `FeatureCollection` files in WGS 84 `[longitude, latitude]` order. For data from Amap or Tencent set `"crs": "GCJ-02"` on the input, for Baidu `"BD-09"`, and check the result against known buildings. A config needs at least `buildings` or `routes`. The builder writes all four display files, including empty collections for omitted layers.
- For each supplied display layer, map `buildingId` and `floor`. Line layers also need `featureId`, unique within that layer. Prefer stable source IDs. Use `{ "generate": "geometry-hash" }` when there is no usable line ID. `buildingName`, `floorName` and `floorOrder` are optional. Use `layers.<key>.fields` when raw property names vary by layer.
- Outdoor routes between buildings need only `buildings` and `routing.outdoor`. Indoor routes need actual network lines in `routes` or `differentLevel`. Both need a `routing` section. Building outlines come from `inputs.buildings` unless `routing.sources.footprints` is set. Add entrances, elevators, stairs and other evidence through `routing.sources` where available. `routing.outdoor` supports `osm-snapshot`, `geojson` and `none`. Review the project rules for inferred links, vertical movement and unknown accessibility for the campus in scope.
- A building footprint, POI or outdoor sidewalk alone does not establish an indoor route or floor. When the user can supply floor plans or draw lines, follow [drawing indoor lines](docs/en-US/indoor-lines.md); never invent indoor lines. With outlines and outdoor paths but no indoor lines, build outdoor routes; use a display-only build when there are no paths either. Preserve source attributes and document assumptions, especially synthetic links and uncertain accessibility.

### Minimal display-only config

This example assumes `sources/building-outlines.geojson` contains polygons with `BLDG_ID` and `NAME` properties. Change the property names to match the inspected file. The constant floor means the source supplies building outlines without floor information.

```json
{
  "$schema": "./schemas/config.schema.json",
  "network": { "name": "Example Campus" },
  "inputs": { "buildings": [{ "file": "sources/building-outlines.geojson" }] },
  "fields": {
    "buildingId": { "field": "BLDG_ID", "transform": [{ "toString": true }] },
    "buildingName": "NAME",
    "floor": { "const": "unspecified" }
  },
  "output": { "dir": "out" }
}
```

The example `$schema` path assumes the config is at the builder root. Run these commands after the source file is in place.

```sh
npm run cli -- build --config campus-map.config.json --display-only
npm run cli -- validate --data out
npm run cli -- site --config campus-map.config.json --build
```

For UMN, a minimal config is `{"preset":"umn","vars":{"UMN_SOURCES":"sources"}}`. To run the existing offline UMN checks, point `UMN_CAMPUS_MAP_REPO` at a local `umn-campus-map` checkout containing the expected snapshots. `CMB_LIVE_FETCH=1` enables the separate live-source test.

## Hand off the output

- Keep `build.json`, `report.json`, `report.md`, `data/display/`, and, when generated, `data/routing/` together. `build.json` describes the `campus-map-builder/build@1` artifact. The routing manifest describes the routing format and the filenames the runtime needs. Keep one build's display and routing data together so segment IDs match.
- A Svelte app can serve the four display files and pass their URLs to `CampusMap` as `gopherWaySources`. Use `umn-campus-map/routing/core` with explicit sources from `manifest.files` for custom routing. Always pass `networkName`, `bounds` and `center` (from `build.json`: `network.name`, `bounds`, `displayBounds`): without them the map shows the UMN campus. See the [handoff examples](README.en.md#use-the-reserved-interfaces-directly) and the working [site template](templates/site/).
- Keep source provenance and reuse terms with snapshots. The generated website reads the copied dataset under its own `static/data/`. Keep source snapshots and local filesystem paths out of the deployed site.
- Report the exact commands run, layer counts, and any route cases checked. A schema pass establishes structural compatibility. Confirm coverage, connectivity, and accessibility from source evidence before making claims about them.

## Work on the repository

| Area | Primary files |
| --- | --- |
| CLI flags, paths and integration | [src/cli/main.ts](src/cli/main.ts), [src/cli/](src/cli/) |
| Configuration and field mappings | [schemas/config.schema.json](schemas/config.schema.json), [src/config/load.ts](src/config/load.ts), [src/mapping/expression.ts](src/mapping/expression.ts) |
| Field profiles and mapping drafts (`inspect`) | [src/inspect/](src/inspect/) |
| Buildings without a name (`names`) | [src/names/](src/names/) |
| UMN configuration | [presets/umn/preset.json](presets/umn/preset.json) |
| Acquisition, normalization, routing and validation | [src/fetch/](src/fetch/), [src/display/](src/display/), [src/routing/](src/routing/), [src/validate/](src/validate/) |
| Output comparison and website | [src/compare/](src/compare/), [src/site/](src/site/), [templates/site/](templates/site/) |
| Design decisions and tests | [DESIGN.md](DESIGN.md), [tests/unit/](tests/unit/), [tests/e2e/](tests/e2e/) |

Run `npm run check` and `npm test` for code changes. `npm run cli` runs `src/` directly; `npm run build` compiles it to `dist/`, which the installed command uses. Update both language versions in `docs/` when options change; `tests/unit/docs.test.ts` checks them against the code. Run `npm run test:umn` with `UMN_CAMPUS_MAP_REPO` set when changing the preset, data contract or generated-site handoff. Confirm that the relevant suites ran, since the real-snapshot and live-source suites are skipped, and counted as `skipped` in the summary, when their prerequisites are absent. CI (`.github/workflows/ci.yml`) runs everything except the live fetch.
