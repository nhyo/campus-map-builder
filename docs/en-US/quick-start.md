# Quick start

[简体中文](../zh-CN/quick-start.md) | **English**

From one file of building outlines (GeoJSON, Shapefile or KML) to a campus map site you can deploy.

## 1. Install

Needs Node.js 24 or later.

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.16.1/campus-map-builder-0.16.1.tgz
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

At least `buildings` or `routes` is needed. These formats can be used as they are:

| Format | Notes |
|---|---|
| GeoJSON | A FeatureCollection in WGS 84 `[longitude, latitude]` |
| Shapefile | Keep `.shp`, `.dbf` and `.prj` together and name the `.shp` in the config. UTM, State Plane (NAD83), Web Mercator and the like are converted; NAD27 and other old systems need QGIS first. A `.zip` need not be unpacked: one file of data per archive |
| KML, KMZ | From Google Earth, Google My Maps and others. Several kinds of data in one file are told apart by their folder (layer), so name folders "Paths", "Entrances" and so on. Parking lots, lawns and the like are not taken as buildings; buildings marked only as points have no outline, which has to be fetched (see below) |
| CSV, TSV | Points with a longitude and a latitude column (such as entrances), or lines and areas with a WKT column. Save Excel tables as CSV |

Convert other formats first, with QGIS or `ogr2ogr -t_srs EPSG:4326 out.geojson file`. For details see the [configuration reference](configuration.md#file-formats). Coordinates from Amap, Tencent or Baidu need no conversion of your own; see the [configuration reference](configuration.md#coordinates-from-amap-tencent-and-baidu).

The data you have decides which routes are possible:

| Data | Result |
|---|---|
| Building outlines only | A display map without routes |
| Building outlines and outdoor paths | Outdoor walking routes between buildings |
| Indoor lines as well (`routes`, `differentLevel`) | Indoor routes, changes of floor, and routes that combine indoors and outdoors |

Outdoor paths, entrances, elevators and stairs are not display layers: `inspect` puts them in `routing`, see step 4. If you have no indoor lines, see [drawing indoor lines](indoor-lines.md).

## All in one command

Put the files in one folder (subfolders are fine), for example `my-campus/raw/`, and run:

```powershell
campus-map-builder create my-campus --name "My Campus"
npm run preview --prefix my-campus/out/site
```

`create` lists what each file is used for and makes the data, the report and the site. Check that list: the campus boundary is recognised and skipped, and all other areas count as buildings (unless the file name suggests hallways), so leave out files such as lawns or parking lots, and correct a wrong guess in the config.

- When a file is broken or a field cannot be worked out, it stops and says so. Fix that and run the same command again.
- Run the same command after adding files, too; the existing config and mappings are not changed.
- Building the site for the first time needs the network to install its packages.

Steps 3 to 6 below do the same one at a time, for when you need to adjust something.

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
- Pass the routing data along: `inspect raw/buildings.geojson raw/paths.geojson raw/entrances.geojson --write`. Outdoor paths, entrances, elevators and stairs are recognised by the file name or by OpenStreetMap fields and go in `routing`; indoor lines alone get `"routing": {}`.
- One file with hallways, elevators and stairs is split by its `kind` field; see [drawing indoor lines](indoor-lines.md).
- A file that is of no use yet, such as elevators without indoor lines, is not added, and `inspect` says why.
- `--write` only fills gaps; existing mappings stay as they are.
- If the guess is wrong, name it with `--layer`, one kind of file at a time: one of the four layers, or `outdoor`, `entrances`, `elevators`, `stairs`.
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
campus-map-builder fetch
campus-map-builder inspect sources/osm/buildings.geojson sources/osm/ways.json --write
campus-map-builder names --write
```

`names` sorts out buildings without a name and lists those still to be confirmed in `sources/names-pending.json`; see the [configuration reference](configuration.md#buildings-without-a-name).

`fetch` also saves paths and entrances in `sources/osm/ways.json`, which routes need.

Then go on to step 5. How complete the data is differs from school to school, and a public map must credit "© OpenStreetMap contributors".

## 5. Build and validate

```powershell
campus-map-builder build
campus-map-builder validate
```

The result is in `out/`. Open `out/report.md`, fix the errors and read the warnings. When there are errors no new data is written and earlier output is unchanged.

With routing data, the “Navigation check” section of the report says how many buildings connect and lists those that reach only some of the others or none. Usually a stretch of path is missing nearby, or your own paths do not share a position where they meet. The check does not require step-free routes, and whether routes match the real campus still needs a walk along a few of them.

When the config has a `routing` section, `build` also makes the routing data. `inspect --write` has added it, for example:

```json
{
  "routing": {
    "outdoor": { "source": "osm-snapshot", "file": "sources/osm/ways.json" }
  }
}
```

In the route panel, type a building name or number to choose the start and the destination. A building without a name in the data is shown as “Unnamed building”, with the building it is near.

The route panel gives directions step by step: turns, street names, stairs and the distance of each step. Street names come from the `name` of the paths; without one a step says “the path” or “the road”.

“Start navigation” under a planned route makes the map follow the phone, with the next step and the distance left above the panel. After about 10 seconds off the route, a new one is planned from the current position. Positions are not reliable indoors, so inside a building only the current step is shown. The position is used in the browser and never sent to the site.

Your own paths are `{ "source": "geojson", "file": "raw/paths.geojson" }`; the lines must share positions where they meet. Remove the section for a map only. A building without a mapped entrance is entered where its outline is closest to a path. The [rules](rules.md) page describes the defaults.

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
| "….dbf (or .prj) is missing" | Put the files of the Shapefile, all with the same name, side by side |
| "The coordinate system is …, not WGS 84" or "cannot be converted exactly" | Convert with `ogr2ogr -t_srs EPSG:4326` or QGIS |
| All buildings are hundreds of metres off the base map | The data probably comes from a Chinese map service; give the input a [`crs`](configuration.md#coordinates-from-amap-tencent-and-baidu) |
| "Coordinates look swapped" | Fix the data, or set `"normalize": { "fixAxisOrder": true }` |
| "The mapping reads …, which no feature of this layer has" | The field name is wrong; the report lists the fields there are |
| Layers "do not share building ids" | Map every layer to the same building code |
| Duplicate `featureId` | Use a unique field, or `{ "generate": "geometry-hash" }` |
| Use in a script | Add `--json`; exit codes are 0 ok, 1 data errors, 2 config or usage error, 3 internal error |
