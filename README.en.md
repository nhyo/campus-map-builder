# campus-map-builder

[简体中文](README.md) | **English**

[![CI](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml)
[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Data format 2.0.0](https://img.shields.io/badge/data%20format-2.0.0-2563eb)](https://github.com/nhyo/campus-map-builder)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A general-purpose campus map data builder: fetch raw map data, transform and validate GeoJSON, build routing data, and generate a data directory and static site for a map application.

```text
Official map sources
    ↓ fetch
Raw source snapshots
    ↓ build
Display data + routing data
    ↓ validate / site
Map application or static site
```

`campus-map-builder` is a general-purpose data-generation tool. [umn-campus-map](https://github.com/nhyo/umn-campus-map) is one concrete application of this project.

## Documentation

- [Quick start](docs/en-US/quick-start.md): from one file of building outlines to a site you can deploy.
- [Drawing indoor lines](docs/en-US/indoor-lines.md): how to draw the lines indoor navigation needs when there is no ready data.
- [Configuration reference](docs/en-US/configuration.md): every option of `campus-map.config.json` and how to write mappings.
- [Routing rules](docs/en-US/rules.md): rule switches, distance thresholds and time estimates.
- [Deployment](docs/en-US/deployment.md): publish on every push, or upload to Vercel, Netlify or GitHub Pages.
- [Design document](DESIGN.md): architecture, data-processing rules, and routing rules.
- [简体中文 README](README.md): Chinese project documentation.

## Quick start

Node.js 24 or newer is required.

Install the command:

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.15.0/campus-map-builder-0.15.0.tgz
```

Put the GeoJSON, Shapefile, KML or CSV files (building outlines, paths and so on) in one folder, and one command makes the site:

```powershell
campus-map-builder create my-campus --name "My Campus"
npm run preview --prefix my-campus/out/site
```

The steps can also be run one by one. The examples below run from a source checkout. With the command installed, use `campus-map-builder` in place of `npm run cli --`.

```powershell
npm install

# Create a config, look at the data's fields and write a draft mapping
npm run cli -- init . --name "My Campus"
npm run cli -- inspect raw/buildings.geojson raw/paths.geojson --write

# Fetch the raw sources listed by the configuration or preset (skip with local files)
npm run cli -- fetch --config campus-map.config.json --out sources

# Build display data, routing data, and reports from local snapshots
npm run cli -- build --config campus-map.config.json

# Validate the generated directory
npm run cli -- validate --config campus-map.config.json

# Generate the static site; --build also builds the site
npm run cli -- site --config campus-map.config.json --build
```

All commands support `--lang zh-CN|en` and `--json`. JSON output is intended for scripts. Paths in build metadata are relative and never contain developer-machine absolute paths.

## Inputs and outputs

A snapshot file is a copy of raw source data fetched at a particular point in time. It is a build input, not final map data. Keeping snapshots makes builds reproducible and offline, and allows source changes between dates to be compared.

A typical workspace is:

```text
my-campus/
├─ campus-map.config.json
├─ sources/                    # raw snapshots from fetch
│  ├─ arcgis/
│  │  ├─ *.geojson
│  │  └─ index.json             # source, retrieval, and edit metadata
│  └─ osm/
│     └─ ways.json
└─ out/                        # portable build output
   ├─ data/display/             # four display GeoJSON files
   ├─ data/routing/             # manifest and routing files
   ├─ build.json                # build and handoff metadata
   ├─ report.json
   ├─ report.md
   └─ site/                     # generated site project
```

`fetch` downloads snapshots from configured data sources, and `build` reads local files. `site --build` may also need network access to install site dependencies. Raw data has its own licenses and terms of use and normally should not be committed to the builder repository.

## Commands

### `create`

```text
campus-map-builder create <folder> [--name name] [--no-build]
```

Runs `init`, `inspect --write`, `names --write` (for OSM buildings only), `build` and `site --build` in turn. The config is kept in that folder and the result goes to its `out/`. It lists what each file is used for and which are not used. It stops and explains when a file is broken or the mapping is incomplete; fix that and run the same command again, which never overwrites the config. `--no-build` only generates the site project and does not run npm.

### `init`

```text
campus-map-builder init [dir] [--preset umn] [--name name]
```

Creates `campus-map.config.json` and never overwrites an existing one. With a preset it holds only what you override.

### `inspect`

```text
campus-map-builder inspect <file...> [--layer layer] [--write] [--config path]
```

Lists the fields of map files (GeoJSON, Shapefile, KML, CSV) with how often they are filled and examples, guesses the layer, drafts a mapping and checks that layers share building ids. Files with outdoor paths, entrances, elevators or stairs are recognised as routing data and go in `routing`. `--write` adds the draft to the config; it only fills gaps.

### `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

Fetches ArcGIS layers, web-map sketches, and OSM data (ways, entrances and, optionally, building outlines), writing GeoJSON, an OSM snapshot, and `arcgis/index.json`. Each source is written through a temporary file; a failed download does not leave a partial file or replace an existing snapshot. An answer without features also counts as a failure when the existing snapshot has some (except for web-map sketches); if the source really is empty now, delete the old file and fetch again.

### `names`

```text
campus-map-builder names [--write] [--config path]
```

Sorts out OSM buildings without a name: merges outlines that belong to one building, labels uses such as bicycle parking and the surrounding area, adds the area to shared names, and lists the rest to be confirmed. A name you look up goes on the map only with at least two independent sources that agree, and the names can be compared with the school's list of buildings; see the [configuration reference](docs/en-US/configuration.md#buildings-without-a-name). `--write` saves `sources/names.json`, `sources/names-pending.json` and `sources/names-check.json` and connects them to the config.

### `build`

```text
campus-map-builder build [--config path] [--display-only]
```

Builds the four display files, routing data, `build.json`, and reports from raw snapshots. The build is assembled in a temporary directory and published to `out/` only after validation. Existing valid output is preserved when a build fails. With routing data it also plans routes, and the report says how many buildings connect and which do not. `--display-only` skips routing data generation.

### `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

Checks display and routing data against JSON Schema, runs `validateRouteData`, and checks that routes between the buildings can be planned. `--data` validates a copied build directory without requiring the original configuration path. Without `--bounds`, and without the box that `build` saved in the directory, coordinates are checked against the extent of the data itself, and routing coordinates more than about 10 km from the display data are errors; pass `--bounds` for a stricter check.

### `deploy`

```text
campus-map-builder deploy <github|vercel|netlify> [--config path]
```

Writes the settings a host needs into the data folder or repository; from then on every push rebuilds and publishes the site. It stops if a file of the config is outside the repository or spelled in another case. See [deployment](docs/en-US/deployment.md#publish-on-every-push).

### `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

Compares display features, routing files, manifests, validation results, and planned routes. `--out` writes `comparison.md` and `comparison.json`.

### `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

Generates a SvelteKit static site from completed build output. At runtime the site loads routing data from `static/data/routing` and plans routes through the routing core; it does not implicitly use data bundled by a dependency.

## Build output and handoff

A successful build writes `out/build.json` with the format:

```text
campus-map-builder/build@1
```

It records the builder, preset, runtime dependency version, input snapshots and indexes, output directories, generated files, validation status, generation time, network name, and bounds. `input.hashes` holds the SHA-256 of every input file (snapshots, indexes and lookup tables), so you can tell which snapshot the data came from, for example by comparing with `Get-FileHash <file>` in PowerShell. Paths use relative paths and `/` separators, so the whole `out/` directory can be copied or archived for another project:

```powershell
campus-map-builder validate --data path\to\copied\out
```

At minimum, hand off:

```text
out/build.json
out/data/display/
out/data/routing/       # when routing was built
out/report.json
out/report.md
```

Raw snapshots are inputs for provenance and regeneration; they do not need to be stored beside the final generated directory.

## Standard handoff interface

Hand off the whole generated directory to a map application, not only `build.json`:

```text
generated/
├─ data/display/
│  ├─ buildings.geojson
│  ├─ hallways.geojson
│  ├─ routes.geojson
│  └─ different-level.geojson
├─ data/routing/
│  ├─ manifest.json
│  └─ files listed by manifest.files
├─ build.json
├─ report.json
└─ report.md
```

The application boundary has two parts:

1. The display component reads the four GeoJSON layers from `data/display/`;
2. The routing component reads `data/routing/manifest.json`, loads the files listed by `manifest.files`, and uses the routing runtime's public interfaces to build and plan routes.

`build.json` records the builder, preset, input snapshots, output files, and validation status. `report.json` and `report.md` support provenance and manual review. The application does not need the raw snapshots at runtime and must not depend on absolute paths in the builder workspace.

## Source changes

When a source changes:

1. Fetch the new snapshot into a new directory instead of overwriting the old snapshot;
2. run `build` with the same configuration;
3. run `validate`;
4. compare the old and new generated directories with `compare`;
5. inspect display features, routing networks, entrances, accessibility fields, and fixed routes;
6. review manual items in the report before handing off the new directory.

Placeholder floor transitions, unknown accessibility states, source licenses, and obvious data anomalies still require human review. Passing `build` and `validate` means structural and rule checks passed; it does not guarantee that the source data has no semantic problems.

## UMN application example

`umn-campus-map` uses this project's UMN preset to process campus map data. The configuration is in `presets/umn/preset.json`; it contains source definitions, field mappings, floor codes, routing rules, and site defaults, but no raw data.

```powershell
npm run cli -- build `
  --config campus-map.config.json `
  --var UMN_SOURCES=E:/data/umn-sources
```

Command-line variables may use local absolute paths, but local paths must not be written into generated data, README examples, or production scripts. `build.json` and routing manifests must remain portable.

Run the end-to-end verification with the corresponding snapshots:

```powershell
$env:UMN_CAMPUS_MAP_REPO='path\to\umn-campus-map'
npm run test:umn
```

This test only reads snapshots and library data from the specified checkout; it does not modify that checkout. Live-fetch tests require `CMB_LIVE_FETCH=1`, and fetched data should not be committed to Git.

### Use the reserved interfaces directly

Copy `out/data/` and `out/build.json` into the static folder of your app, as `/data/display/`, `/data/routing/` and `/data/build.json`. This component shows the map and plans routes:

```svelte
<script>
  import { CampusMap } from 'umn-campus-map';
  import { loadRouteGraph, planHybridRoute } from 'umn-campus-map/routing/core';

  const layers = {
    buildings: '/data/display/buildings.geojson',
    hallways: '/data/display/hallways.geojson',
    routes: '/data/display/routes.geojson',
    differentLevel: '/data/display/different-level.geojson'
  };
  const json = (url) => fetch(url).then((response) => response.json());

  // The name, extent and centre come from build.json
  const loadCampus = async () => {
    const { network, bounds, displayBounds: d, routing } = await json('/data/build.json');
    return {
      name: network.name,
      bounds: [[bounds.south, bounds.west], [bounds.north, bounds.east]],
      center: [(d.south + d.north) / 2, (d.west + d.east) / 2],
      graph: routing ? await loadGraph() : null
    };
  };
  const loadGraph = async () => {
    const manifest = '/data/routing/manifest.json';
    const { files } = await json(manifest);
    const parts = Object.entries(files).map(([key, file]) => [key, `/data/routing/${file}`]);
    return loadRouteGraph({ sources: { manifest, ...Object.fromEntries(parts) } });
  };
  const campus = loadCampus();

  let from = $state('');
  let to = $state('');
  let route = $state.raw(null);

  async function plan(graph) {
    route = await planHybridRoute({
      graph,
      origin: { buildingId: from },
      destination: { buildingId: to }
    });
  }
</script>

{#await campus then { name, bounds, center, graph }}
  {#if graph}
    {#snippet options()}
      {#each graph.buildings as building (building.id)}
        <option value={building.id}>{building.name}</option>
      {/each}
    {/snippet}
    <select bind:value={from}>{@render options()}</select>
    <select bind:value={to}>{@render options()}</select>
    <button onclick={() => plan(graph)}>Plan</button>
    {#if route && route.status !== 'success'}<p>No route found</p>{/if}
  {/if}
  <CampusMap
    gopherWaySources={layers}
    networkName={name}
    {bounds}
    {center}
    plannedRoute={route?.status === 'success' ? route : null}
    gopherWayMode
    showRouteInstructions
  />
{/await}
```

Always pass `bounds` and `center`: without them `CampusMap` shows the UMN campus. `gopherWayMode` shows your layers from the start. Without routing data (`routing` is `false` in `build.json`) only the map is shown.

The generated site template is a working integration of these interfaces. It uses the generated directory and does not read the library's bundled campus routing data.

## How to use AI effectively

- **Finding map data:** Tell an AI that can browse and run commands: "Follow the fixed workflow (固定流程) in https://raw.githubusercontent.com/nhyo/campus-map-builder/main/FIND_MAP_DATA_PROMPT.md and make a campus map of [school, campus]". Or give a browsing-capable AI the [map data discovery prompt](FIND_MAP_DATA_PROMPT.md) along with the school, campus and intended use. Ask it to trace source files or APIs, verify samples, and return acquisition steps, field mappings and missing layers. The prompt is written in Chinese and asks the AI to answer in your language.
- **Using or developing the builder:** Ask your AI coding tool to read [AI.md](AI.md) in full. Include your input files, the layers you want, whether you need routing, and the checks to run. The guide covers CLI workflows, a minimal config, build artifacts and where to find the relevant code.

## Development

```powershell
npm run check
npm test
```

Pushes to `main` and pull requests run the type check, the unit tests (Linux and Windows) and the UMN end-to-end tests on GitHub. Without `UMN_CAMPUS_MAP_REPO`, the UMN tests count as `skipped` in a local run. The live-fetch test is started by hand on the Actions page (Live fetch).

## License

The project code is licensed under [MIT](https://opensource.org/licenses/MIT). Raw map data is subject to the terms of its respective sources.
