# Commands

[简体中文](../zh-CN/commands.md) | **English**

Every command supports `--lang zh-CN|en` and `--json` (for scripts). `--config` defaults to `campus-map.config.json` in the current folder.

## `create`

```text
campus-map-builder create <folder> [--name name] [--no-build]
```

Runs `init`, `inspect --write`, `names --write` (for OSM buildings only), `build` and `site --build` in turn. The config is kept in that folder and the result goes to its `out/`. It lists what each file is used for and which are not used. It stops and explains when a file is broken or the mapping is incomplete; fix that and run the same command again, which never overwrites the config. `--no-build` only generates the site project and does not run npm.

## `init`

```text
campus-map-builder init [dir] [--preset umn] [--name name]
```

Creates `campus-map.config.json` and never overwrites an existing one. With a preset it holds only what you override.

## `inspect`

```text
campus-map-builder inspect <file...> [--layer layer] [--write] [--config path]
```

Lists the fields of map files (GeoJSON, Shapefile, KML, CSV) with how often they are filled and examples, guesses the layer, drafts a mapping and checks that layers share building ids. Files with outdoor paths, entrances, elevators or stairs are recognised as routing data and go in `routing`. `--write` adds the draft to the config; it only fills gaps.

## `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

Fetches ArcGIS layers, web-map sketches, and OSM data (ways, entrances and, optionally, building outlines), writing GeoJSON, an OSM snapshot, and `arcgis/index.json`. Each source is written through a temporary file; a failed download does not leave a partial file or replace an existing snapshot. An answer without features also counts as a failure when the existing snapshot has some (except for web-map sketches); if the source really is empty now, delete the old file and fetch again.

## `names`

```text
campus-map-builder names [--write] [--config path]
```

Sorts out OSM buildings without a name: merges outlines that belong to one building, labels uses such as bicycle parking and the surrounding area, adds the area to shared names, and lists the rest to be confirmed. A name you look up goes on the map only with at least two independent sources that agree, and the names can be compared with the school's list of buildings; see the [configuration reference](configuration.md#buildings-without-a-name). `--write` saves `sources/names.json`, `sources/names-pending.json` and `sources/names-check.json` and connects them to the config.

## `build`

```text
campus-map-builder build [--config path] [--display-only]
```

Builds the four display files, routing data, `build.json`, and reports from raw snapshots. The build is assembled in a temporary directory and published to `out/` only after validation. Existing valid output is preserved when a build fails. With routing data it also plans routes, and the report says how many buildings connect and which do not. `--display-only` skips routing data generation.

## `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

Checks display and routing data against JSON Schema, runs `validateRouteData`, and checks that routes between the buildings can be planned. `--data` validates a copied build directory without requiring the original configuration path. Without `--bounds`, and without the box that `build` saved in the directory, coordinates are checked against the extent of the data itself, and routing coordinates more than about 10 km from the display data are errors; pass `--bounds` for a stricter check.

## `deploy`

```text
campus-map-builder deploy <github|vercel|netlify> [--config path]
```

Writes the settings a host needs into the data folder or repository; from then on every push rebuilds and publishes the site. It stops if a file of the config is outside the repository or spelled in another case. See [deployment](deployment.md#publish-on-every-push).

## `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

Compares display features, routing files, manifests, validation results, and planned routes. `--out` writes `comparison.md` and `comparison.json`.

## `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

Generates a SvelteKit static site from completed build output. At runtime the site loads routing data from `static/data/routing` and plans routes through the routing core; it does not implicitly use data bundled by a dependency.
