# Configuration reference

[简体中文](../zh-CN/configuration.md) | **English**

The config file is `campus-map.config.json`. The `$schema` line that `init` writes gives completion and checks in editors. Unknown keys are errors, with the closest valid key as a hint.

## Full example

```json
{
  "$schema": "https://raw.githubusercontent.com/nhyo/campus-map-builder/main/schemas/config.schema.json",
  "network": {
    "name": "Example Campus"
  },
  "inputs": {
    "buildings": [
      {
        "file": "raw/buildings.geojson"
      }
    ],
    "routes": [
      {
        "file": "raw/corridors.geojson"
      }
    ]
  },
  "fields": {
    "buildingId": "BLDG_CODE",
    "floor": "FLOOR",
    "buildingName": "BLDG_NAME"
  },
  "layers": {
    "routes": {
      "fields": {
        "featureId": "OBJECTID"
      }
    }
  },
  "routing": {},
  "site": {
    "title": {
      "zh-CN": "示例校园",
      "en": "Example Campus"
    }
  },
  "output": {
    "dir": "out"
  }
}
```

Relative paths start at the folder of the config file.

## Top-level keys

| Key | Default | Meaning |
|---|---|---|
| `$schema` | — | For editors |
| `preset` | none | Built-in preset, such as `"umn"`. This file goes on top of it: objects merge key by key, arrays are replaced whole |
| `vars` | `{}` | Values for `${NAME}` in file paths; `--var NAME=value` wins |
| `network.name` | required | Name of the network, used in route steps |
| `inputs` | required | Input files per layer; at least `buildings` or `routes` |
| `fields` | — | Mapping shared by all layers |
| `layers.<layer>.fields` | — | Mapping of one layer; wins over `fields` |
| `floors` | — | Floor names and order |
| `lookups` | — | Tables used by mappings |
| `bounds` | `"auto"` | Coordinate box `{ south, west, north, east }`; `"auto"` is the data's extent plus a margin |
| `boundsMarginMeters` | 300 | Margin of `"auto"`, in metres |
| `keepSourceProperties` | `true` | Keep the source fields in the output |
| `normalize.dropDuplicatePoints` | `true` | Drop repeated consecutive positions |
| `normalize.fixAxisOrder` | `false` | Swap the coordinates of a layer that is the wrong way round |
| `routing` | none | Routing data is built only with this section; `{}` takes all defaults |
| `fetch` | none | Sources the `fetch` command downloads |
| `site` | — | Title, looks and map options of the site |
| `output.dir` | `"out"` | Output folder |

## Input files

```json
{
  "inputs": {
    "buildings": [
      {
        "file": "raw/areas.geojson",
        "where": {
          "TYPE": [
            "building",
            "annex"
          ]
        }
      }
    ]
  }
}
```

`where` keeps only features whose fields equal the given values; an array means any of them. `layer`, `sourceName`, `url` and `title` are optional provenance, written to the routing data.

### File formats

`file` can be GeoJSON, a Shapefile (`.shp`), KML, KMZ, CSV, TSV, or a `.zip` holding just one of these, also in `routing.sources` and `routing.outdoor` (`"source": "geojson"`). Once read, they are all handled like GeoJSON.

- Formats other than GeoJSON get a `row` field, the row number in the file from 1. It can serve as `buildingId` when there is no id at all, but changes when features are added or removed.
- **Shapefile**: the coordinate system comes from the `.prj`; results are within about 2 m of WGS 84. Systems that cannot be converted that well, such as NAD27, are refused rather than drawn in the wrong place. Without a `.prj` the coordinates must be degrees already. The text encoding comes from the `.cpg` or `.dbf`; if neither says, UTF-8 and GBK are recognised. Field names hold 10 bytes; longer ones were cut by the program that wrote the file.
- **KML, KMZ**: a placemark's name, description and extended data become `name`, `description` and fields of their own, and its innermost folder becomes `folder`; with folders inside folders, `folderPath` is the whole chain (such as `Parking / Staff / P25`). A KML that only holds a network link cannot be used.
- **CSV, TSV**: coordinate columns are `lng`, `lon`, `longitude` or `x` with `lat`, `latitude` or `y`, or a WKT column named `WKT`, `geom` or `geometry`. Every value is text, so number `007` does not become `7`; write text in `where` too.

### Coordinates from Amap, Tencent and Baidu

Chinese map services shift their coordinates. They look like ordinary degrees but land a few hundred metres to over a kilometre off. Give such a file a `crs`, and the build converts it to WGS 84:

```json
{
  "inputs": {
    "buildings": [{ "file": "raw/areas.geojson", "crs": "BD-09" }]
  }
}
```

- `GCJ-02`: Amap and Tencent. `BD-09`: Baidu. Without `crs` the file is taken as WGS 84.
- It is set per file, and also works for the inputs of `routing.sources` and for `routing.outdoor` (`geojson`). Coordinates in the config itself, such as `bounds`, are always WGS 84.
- The file does not show which system it uses. If unsure, leave `crs` out, generate the site and compare with the base map: a few hundred metres off is most likely GCJ-02, about a kilometre BD-09. Check again after setting it.
- The published formulas are approximate: fine for a map and campus routes, not for surveying. Baidu's metre coordinates (BD-09MC) must be turned into degrees first.

## Mapping

| Target | Needed | Meaning |
|---|---|---|
| `buildingId` | always | Building code; must be the same in every layer |
| `floor` | always | Floor code; for data without floors use `{ "const": "unspecified" }` |
| `featureId` | line layers | Id of the line, unique in its layer |
| `buildingName` | optional | Building name |
| `floorName`, `floorOrder` | optional | Floor name and order; `floors` can set them in one place |

A value is a field name or an expression; `null` turns the target off. Expressions are evaluated in the order of this table, with exactly one of `field`, `const`, `firstOf` and `generate`:

| Key | Effect | Example |
|---|---|---|
| `field` | Reads a field; `a.b` works | `{ "field": "BLDG" }` |
| `const` | A fixed value | `{ "const": "1" }` |
| `firstOf` | The first result that is not empty | `{ "firstOf": ["name:en", "name"] }` |
| `generate` | An id made from the geometry | `{ "generate": "geometry-hash" }` |
| `transform` | Steps in order: `trim`, `upper`, `lower`, `collapseSpaces`, `padStart`, `replace`, `toNumber`, `toString` | `["trim", { "padStart": [3, "0"] }]` |
| `match`, `value` | Regular expression, combined with `$1`, `$2`; no match gives an empty result | below |
| `map` | Value table; `"*"` is any other value | `{ "G": "1", "*": "2" }` |
| `lookup` | Looks the value up in a table of `lookups` | `"names"` |
| `prefix`, `suffix` | Added when the value is not empty | `"B-"` |
| `default` | Used when the result is empty | `"unspecified"` |

Taking building `01-165` and floor `4` out of a code such as `01-165-04`:

```json
{
  "fields": {
    "buildingId": {
      "field": "CODE",
      "match": "^(.+)-(?:0+(?=[0-9]+$))?([^-]+)$",
      "value": "$1"
    },
    "floor": {
      "field": "CODE",
      "match": "^(.+)-(?:0+(?=[0-9]+$))?([^-]+)$",
      "value": "$2"
    }
  }
}
```

## Floor names

```json
{
  "floors": {
    "default": {
      "name": "Floor {n}",
      "numericOnly": true
    },
    "codes": {
      "B1": {
        "name": "Basement",
        "order": -1
      },
      "G": {
        "name": "Ground",
        "order": 0
      }
    },
    "byBuilding": {
      "MAIN": {
        "M": {
          "name": "Mezzanine",
          "order": 1.5
        }
      }
    }
  }
}
```

In `default.name`, `{code}` is the floor code and `{n}` the number without leading zeros. With `numericOnly` it applies to numeric floors only. The order of lookup is `byBuilding`, `codes`, `default`.

## Lookup tables

```json
{
  "lookups": {
    "names": {
      "file": "raw/building-list.json",
      "key": "code",
      "value": "title"
    },
    "short": {
      "values": {
        "LIB": "Library"
      }
    }
  },
  "fields": {
    "buildingName": {
      "field": "BLDG_CODE",
      "lookup": "names"
    }
  }
}
```

`file` can be a CSV table, a JSON array, a GeoJSON file or a JSON object. For all but the object, `key` names the key field and `value` the field to take.

## Routing

```json
{
  "routing": {
    "sources": {
      "entrances": {
        "inputs": [
          {
            "file": "raw/entrances.geojson"
          }
        ],
        "fields": {
          "name": "NAME",
          "accessible": {
            "field": "ADA",
            "map": {
              "Yes": true,
              "No": false,
              "*": "unknown"
            }
          }
        }
      },
      "elevators": {
        "inputs": [
          {
            "file": "raw/elevators.geojson"
          }
        ],
        "fields": {
          "buildingId": "BLDG_CODE",
          "floor": "FLOOR"
        }
      }
    },
    "outdoor": {
      "source": "osm-snapshot",
      "file": "sources/osm/ways.json"
    }
  }
}
```

- Every kind in `sources` is optional: `elevators`, `accessibleElevators`, `floorNameChanges`, `notAccessible`, `stairs`, `entrances`, `routeConnections`, `footprints`, `closures`, `infoLabels`, `wayfinding`, `structures`. The more data there is, the less the rules have to assume.
- Without indoor lines (`inputs.routes`, `inputs.differentLevel`), `inputs.buildings` and `outdoor` are enough for outdoor routes between buildings.
- Without `sources.footprints`, the outlines and names of `inputs.buildings` are used.
- `sources.<kind>.objectId` maps the id of a feature; the default is `OBJECTID`, else its position in the file.
- `outdoor.source` is `none`, `osm-snapshot` (the OSM snapshot `fetch` writes) or `geojson` (your own lines, which must share positions where they meet).
- `segments.fields` reads `createdAt`, `updatedAt`, `environment` and `siteBuildingFloor` from the line features.
- `environmentByBuildingType` sets the environment of segments by building type.
- `projection.referenceLatitude` fixes the latitude used to convert longitude; the default is the local latitude, and it rarely needs setting.
- `manifest` sets the source name, coverage and staleness note.
- `projectRules`, `sameBuildingConnected`, `snapEndpointsMeters`, `thresholdsMeters` and `estimates` are on the [rules](rules.md) page.

Fields each source can map:

| Source | Required | Optional |
|---|---|---|
| `elevators` | `buildingId`, `floor` | `updatedAt` |
| `accessibleElevators` | — | `device`, `site`, `updatedAt` |
| `floorNameChanges` | — | `name`, `updatedAt` |
| `notAccessible` | — | `updatedAt` |
| `stairs` | `buildingId`, `floor` | `updatedAt` |
| `entrances` | — | `accessible`, `poweredDoor`, `interiorConnection`, `name`, `site`, `updatedAt` |
| `routeConnections` | — | `name`, `level`, `updatedAt` |
| `footprints` | `buildingId` | `buildingName`, `buildingType`, `updatedAt` |
| `closures` | — | `label`, `text` |
| `infoLabels` | `text` | — |
| `wayfinding` | — | `name`, `description`, `updatedAt` |
| `structures` | `type` | `structure` |

## Fetch

```json
{
  "fetch": {
    "arcgis": {
      "baseUrl": "https://services.example.com/arcgis/rest/services",
      "layers": [
        {
          "name": "BUILDINGS",
          "service": "Campus",
          "layer": 0
        }
      ]
    },
    "overpass": {
      "area": {
        "osm": "relation/13555568"
      },
      "buildings": true,
      "places": true
    }
  }
}
```

All three kinds are optional: `arcgis` (FeatureServer layers), `webMapSketches` (sketch layers of an ArcGIS web map) and `overpass` (OpenStreetMap ways, entrances and building outlines). Files go to `sources/` by default. Check with `fetch --dry-run` first.

Main options of `overpass`:

| Option | Meaning |
|---|---|
| `area` | One of `{ "osm": "way/123" }` or `{ "osm": "relation/123" }` (the campus outline in OSM), `{ "bbox": [south, west, north, east] }`, `{ "polygon": [[lat, lng], …] }` |
| `buildings` | `true` writes building outlines to `osm/buildings.geojson`; `{ "path": "…" }` changes the place |
| `places` | `true` writes named areas, offices and other places to `osm/places.geojson` for the `names` command; `{ "path": "…" }` changes the place |
| `path` | Snapshot of ways and entrances, `osm/ways.json` by default |

- To find the campus id, search for the school on [openstreetmap.org](https://www.openstreetmap.org/) and open the campus outline. The address ends in `way/number` or `relation/number`.
- Buildings keep all their OSM tags and get a unique `osmId`. A building is included when more than half of its outline points are inside the area. Buildings whose outline is not closed are left out and listed in the file's `source.skipped`.
- For buildings only, use `fetch --only osm-buildings`.
- OSM data is under the ODbL: a public map must credit "© OpenStreetMap contributors".

### Buildings without a name

`campus-map-builder names` sorts out the OSM buildings that have no name. `--write` saves three files and connects them to the config:

- `sources/names.json`: the name table. Its names come before those in the data, and `partOf` merges an outline into the building it belongs to.
- `sources/names-pending.json`: buildings still to be confirmed, largest first, with position and clues.
- `sources/names-check.json`: names without enough support or with sources that disagree, and the comparison with lists of buildings.

| `status` | Meaning |
|---|---|
| `confirmed` | A name that was looked up. You add these, with `evidence` and at least two independent sources, see below |
| `checked` | Looked up without finding a name, for example no label on the official map either. You add these; say in `evidence` what you checked |
| `alias` | OSM has no `name`, but a name in another language, an official name or an alternative one. A former name (`old_name`) is only a clue |
| `part` | At least 80% inside a named building, merged into it |
| `function` | Labelled by use only, for example "Bicycle parking" |
| `address` | The OSM address has a house name, or a neighbourhood with a block number. A street address alone is not used |
| `occupant` | The only named place inside is an office, whose name is used |
| `area` | Only the surrounding area is known: "Building in … (name unknown)" |
| `qualified` | Shares its name with buildings in other areas, so the area was added. Names shared within one area are only reported |

When you have confirmed a building, add a row to `names.json`:

```text
[
  {
    "osmId": "way/123",
    "status": "confirmed",
    "name": "Science Building",
    "evidence": "labelled on the official map; the neighbours to the east and north match",
    "sources": [
      { "url": "https://www.example.edu/map", "name": "Science Building", "date": "2026-01-02" },
      { "url": "https://news.example.org/opening", "name": "Wang Science Building", "date": "2026-01-02", "same": "full name, same address" }
    ]
  }
]
```

A `confirmed` name is put on the map only when all of this holds. Both `names` and `build` check it. A name that fails stays in the table, the map keeps the earlier name, and the report has a `name-not-confirmed` warning:

- `evidence` says how the building was recognised.
- `sources` has at least two independent sources, each with `url`, `name` (as that source writes it) and `date` (the day you read it). Subdomains of one site, sources with the same `publisher`, and an archived copy with its original count once.
- No source gives another name. If a different wording is the same building (a short form, the full name, a renaming), say why in `same` of that source. Spaces, brackets and character width make no difference.

`names --write` adds OpenStreetMap's own name, or a place of that name inside the building, to `sources`; it counts as one source. If OSM has another name, that is added too and counts as a contradiction. The tool checks that the record is complete; it does not open the pages. The old single `source` no longer counts.

### Comparing with a list of buildings

Names that OSM already has can be outdated or wrong as well. Put the school's published list of buildings in `sources/name-lists.json` and run `names` again:

```text
[
  { "url": "https://www.example.edu/buildings", "date": "2026-01-02", "names": ["Science Building", "Library"] }
]
```

It lists the names that the map does not have (not drawn, without a name, or written differently) and the OSM names that no list has.

If the list has coordinates, give a `file` instead of `names`, and buildings are paired by position:

```text
[
  { "url": "https://map.example.edu/", "date": "2026-01-02", "file": "official/buildings.geojson", "field": "name", "crs": "GCJ-02" }
]
```

- `file`: GeoJSON with points or polygons, relative to `sources/`. `field` is the property with the name, `name` by default. Set `crs` only for `GCJ-02` or `BD-09` coordinates.
- The common shift of the list is worked out from buildings with the same name in both (at least 3) and corrected. Features more than 300 m from the buildings are taken for another campus and left out.
- The result is in `lists.positions` of `names-check.json`: `differs` has buildings with another name in the same place, `suggested` has candidates for unnamed buildings, `moved` has the same name in another place, and `notDrawn` has outlines on the list without a building on the map.
- Every candidate comes with a source ready for `sources`. `alsoOn` names the buildings that already have this name, so it may be another part of the same one. Small buildings inside an outline (a gatehouse, a plant room) also get the name of the large one; judge these yourself.

The comparison gives clues only: it does not change the map or write `confirmed` rows.

Running `names --write` again keeps `confirmed` and `checked` rows and works out the others afresh. Labels are in the language of `--lang`.

## Site

| Key | Default | Meaning |
|---|---|---|
| `title` | `校园地图` / `Campus Map` | A string, or `{ "zh-CN": …, "en": … }` |
| `networkName` | `network.name` | Network name shown on the site |
| `defaultLocale` | `"zh-CN"` | First language, `zh-CN` or `en` |
| `labels` | — | Map texts to override, per language |
| `theme` | blue-grey and amber | Colours: `primary`, `onPrimary`, `accent`, `buildingOutline`, `hallwayFill`, `hallwayOutline`, `routeModes` |
| `tiles` | OpenStreetMap | `url`, `attribution`, `maxNativeZoom` |
| `bounds` | `"auto"` | Area the map can move in; `null` for no limit |
| `center` | `"auto"` | `[latitude, longitude]`; `"auto"` is the middle of the data, or where the buildings are densest when it spans several campuses |
| `initialZoom`, `minZoom`, `maxZoom` | 16, 14, 22 | Zoom levels |
| `controls` | `true` | `legend`, `zoom`, `modeToggle`, `modeBadge`. Without indoor layers, `legend` and `modeBadge` default to `false` |
| `startInNetworkMode` | `true` | Show the network layer on opening |
| `libraryVersion` | the build's version | umn-campus-map version the site installs |
