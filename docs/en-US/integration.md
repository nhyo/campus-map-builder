# Using the data in a map app

[简体中文](../zh-CN/integration.md) | **English**

The output of `build` can go straight into an app that uses [umn-campus-map](https://github.com/nhyo/umn-campus-map) to show the map and plan routes.

## Files to hand off

Hand off all of `out/` (except `site/`), not just parts of it:

```text
out/
├─ data/display/       # four GeoJSON files: buildings, hallways, routes, different-level
├─ data/routing/       # manifest.json and the files it lists; absent without routing data
├─ build.json          # network name, extent, versions, input files and validation status
├─ report.json
└─ report.md
```

- The display component reads the four files in `data/display/`.
- The routing component reads `data/routing/manifest.json` first, then the files listed in its `files`.
- All paths are relative, so the folder can be copied or zipped. Check a copy with `campus-map-builder validate --data <folder>`.
- `input.hashes` in `build.json` holds the SHA-256 of every input file, which tells you the snapshot the data came from.
- The app does not need the raw snapshots.

## Svelte example

Copy `out/data/` and `out/build.json` into the static folder of your app, as `/data/display/`, `/data/routing/` and `/data/build.json`:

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

The site made by `site` is a complete example; its source is in [templates/site/](../../templates/site/).

## Updating the data

1. Fetch the new snapshot into a new folder and keep the old one.
2. Run `build` and `validate` with the same config.
3. Compare the old and new output with `compare`: buildings, entrances, accessibility and common routes.
4. Go through the items to review in the report, then replace the data in the app.

Passing validation only means that structure and rules are fine. Inferred floor changes, unknown accessibility and data licences still need a person to check.
