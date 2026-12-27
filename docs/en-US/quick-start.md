# Quick start

[简体中文](../zh-CN/quick-start.md) | **English**

From one GeoJSON file of building outlines to a campus map site you can deploy.

## 1. Install

Needs Node.js 24 or later.

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.8.0/campus-map-builder-0.8.0.tgz
```

The `campus-map-builder` command then works in any folder. All versions are under [Releases](https://github.com/nhyo/campus-map-builder/releases).

To change the code, install from source:

```powershell
git clone https://github.com/nhyo/campus-map-builder.git
cd campus-map-builder
npm install
npm link
```

`npm link` points the command at the `dist/` compiled from this checkout; after changing code, run `npm run build` to update it. `npm run cli -- <command>` runs `src/` directly, without compiling.

## 2. Prepare the data

| Layer | Content | Geometry |
|---|---|---|
| `buildings` | Building or floor outlines | Areas |
| `hallways` | Hallway areas | Areas |
| `routes` | Indoor network lines on one floor | Lines |
| `differentLevel` | Network lines that change level | Lines |

At least `buildings` or `routes` is needed. Files must be GeoJSON FeatureCollections in WGS 84 `[longitude, latitude]`. Convert other formats first, with QGIS or `ogr2ogr -t_srs EPSG:4326 out.geojson in.shp`. Coordinates from Amap, Tencent or Baidu need no conversion of your own; see the [configuration reference](configuration.md#coordinates-from-amap-tencent-and-baidu).

Building outlines alone make a display map, not routes. Routing data is built from the lines in `routes` or `differentLevel`; outdoor paths cannot replace them. If you have no such data, see [drawing indoor lines](indoor-lines.md).

## 3. Create the config

```powershell
campus-map-builder init my-campus --name "My Campus"
cd my-campus
```

This creates `my-campus/campus-map.config.json`. `init` never overwrites a config. Put the data files in `my-campus/raw/`.

## 4. Look at the fields and write the mapping

```powershell
campus-map-builder inspect raw/buildings.geojson
```

`inspect` lists how often each field is filled, how many different values it has and examples. It guesses the layer of the file and drafts a mapping, with the reason for each line. Check it, then write it to the config:

```powershell
campus-map-builder inspect raw/buildings.geojson --write
```

- With several layers, pass all files at once (`inspect raw/buildings.geojson raw/corridors.geojson`), so that `inspect` can check that they share building ids.
- `--write` only fills gaps; existing mappings stay as they are.
- If the layer guess is wrong, name it with `--layer routes`.
- The draft is a guess. Targets without evidence stay open; fill them in with the [configuration reference](configuration.md).

### No data yet: download it from OpenStreetMap

Search for the school on [openstreetmap.org](https://www.openstreetmap.org/), open the campus outline and note the `way/number` or `relation/number` at the end of the address. Put it in the config (the example is Peking University's Yanyuan campus), then download:

```json
{
  "fetch": {
    "overpass": {
      "area": { "osm": "way/1330709889" },
      "buildings": true,
      "places": true
    }
  }
}
```

```powershell
campus-map-builder fetch --only osm-buildings,osm-places
campus-map-builder inspect sources/osm/buildings.geojson --write
campus-map-builder names --write
```

`names` sorts out buildings without a name and lists those still to be confirmed in `sources/names-pending.json`; see the [configuration reference](configuration.md#buildings-without-a-name).

Then go on to step 5. How complete the data is differs from school to school, and a public map must credit "© OpenStreetMap contributors".

## 5. Build and validate

```powershell
campus-map-builder build
campus-map-builder validate
```

The result is in `out/`. Open `out/report.md`, fix the errors and read the warnings. When there are errors no new data is written and earlier output is unchanged.

For routes, add `"routing": {}` to the config and run `build` again. The [rules](rules.md) page describes the defaults.

## 6. Generate the site

```powershell
campus-map-builder site --build
npm run preview --prefix out/site
```

Open the address shown in the terminal. To publish it, see [deployment](deployment.md).

## Using the built-in preset

The UMN preset has its sources, mapping and rules ready:

```powershell
campus-map-builder init umn-map --preset umn
cd umn-map
campus-map-builder fetch
campus-map-builder build
campus-map-builder site --build
```

`fetch` downloads about 19 sources from the official services. The data has its own terms of use; do not commit it to a public repository.

## Troubleshooting

| What you see | What to do |
|---|---|
| "The coordinate system is …, not WGS 84" | Convert with `ogr2ogr -t_srs EPSG:4326` or QGIS |
| All buildings are hundreds of metres off the base map | The data probably comes from a Chinese map service; give the input a [`crs`](configuration.md#coordinates-from-amap-tencent-and-baidu) |
| "Coordinates look swapped" | Fix the data, or set `"normalize": { "fixAxisOrder": true }` |
| "The mapping reads …, which no feature of this layer has" | The field name is wrong; the report lists the fields there are |
| Layers "do not share building ids" | Map every layer to the same building code |
| Duplicate `featureId` | Use a unique field, or `{ "generate": "geometry-hash" }` |
| Use in a script | Add `--json`; exit codes are 0 ok, 1 data errors, 2 config or usage error, 3 internal error |
