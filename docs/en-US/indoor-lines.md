# Drawing indoor lines

[简体中文](../zh-CN/indoor-lines.md) | **English**

Indoor navigation needs lines for the indoor paths (outdoor routes do not; see the [quick start](quick-start.md)). Most schools publish none, so you draw them. Start with one or two connected buildings and go on once those work.

First make a map with buildings only, following the [quick start](quick-start.md): you need its outlines and building ids while drawing.

## 1. Prepare a base

- **Floor plans**: plans or evacuation maps of each floor. Make sure you may use them, and do not publish restricted drawings.
- **No plans**: walk the building and note where the hallways run, which floors have links to other buildings, and where the stairs and elevators are.
- **Coordinates**: align everything to the building outlines. Maps of China from Amap, Baidu and similar services are shifted by tens to hundreds of metres; do not trace them.

| Tool | Good for |
|---|---|
| [QGIS](https://qgis.org/) | You have floor plans. Fit the image to the outlines with the Georeferencer, then draw with snapping (vertex) on |
| [geojson.io](https://geojson.io/) | No plans and few lines. Open the outlines file first and draw over it |

## 2. What to draw

Draw everything in one file and tell the parts apart with `kind`:

| `kind` | Geometry | How | Properties |
|---|---|---|---|
| `hallway` | Line | Along the middle of the hallway, each floor on its own | `building`, `floor` |
| `elevator` | Point | One point on every floor it stops at, all in the same place, within 3 m of a line | `building`, `floor` |
| `stairs` | Point | One point per staircase, on any one floor, within 10 m of a line | `building`, `floor` |

- `building`: exactly the id of the building outline. For outlines from OpenStreetMap use `osmId`, such as `way/123`.
- `floor`: as on the signs in the building, such as `1`, `2` or `B1`. Two buildings may number their floors differently.
- Draw only where people walk: hallways, links and lobbies. Rooms are not needed.
- Where you know the doors, add points with `kind` set to `entrance`.
- Outdoor paths may be drawn in the same file, with `kind` set to `path`. Do not draw them again if you have a file of them: outdoor paths come from one source only.

## 3. How lines meet

**A line connects to others only at line ends.** Mistakes give no error: `build` fills in a connection of its own, so the route looks usable but its place and distance are wrong.

| Case | Draw it like this | What happens otherwise |
|---|---|---|
| Hallways that fork or cross | Break every line at the junction, with all ends on one point | Lines that only cross, or touch the middle of another, are not connected; in one building the nearest line ends are joined instead |
| A skyway or tunnel | Its own line, belonging to one of the two buildings, with its ends on hallway ends on both sides | With an id of its own it shows up as an extra "building" to choose |
| A link between different floor numbers | Give each side its real floor; the ends still meet | Making the numbers equal connects the wrong floor |
| Hallways of several floors end where a link starts | Only the floor it opens onto shares the point with the link; end the other floors about 1 m short | Every floor with an end on that point is connected to the link |
| Changing floors | Draw the elevator and stairs points | Without them a floor change is assumed where the ends of two floors are closest |
| Floors with the same shape | Copy the whole floor, then change `floor` | If `floor` is not changed, `featureId` is reported as duplicate |

Without vertex snapping, ends rarely meet exactly. Set `"snapEndpointsMeters": 1` in `routing` to join ends on one floor that are within 1 m.

## 4. Add it to the config

Export GeoJSON in WGS 84 (EPSG:4326; Shapefile and KML work too) as `raw/indoor.geojson` in the campus folder, and run this in the folder above it:

```powershell
campus-map-builder create my-campus
```

`create` splits the file by `kind`, writes each part to the config, and builds the data and the site. It lists values it does not recognise and features without a `kind`. To write the config only, run this in the campus folder:

```powershell
campus-map-builder inspect raw/buildings.geojson raw/indoor.geojson --write
```

It writes these sections, which you can edit by hand:

```json
{
  "inputs": {
    "routes": [{ "file": "raw/indoor.geojson", "where": { "kind": "hallway" } }]
  },
  "layers": {
    "routes": {
      "fields": {
        "buildingId": "building",
        "floor": "floor",
        "buildingName": null,
        "featureId": { "generate": "geometry-hash" }
      }
    }
  },
  "routing": {
    "sources": {
      "elevators": {
        "inputs": [{ "file": "raw/indoor.geojson", "where": { "kind": "elevator" } }],
        "fields": { "buildingId": "building", "floor": "floor" }
      },
      "stairs": {
        "inputs": [{ "file": "raw/indoor.geojson", "where": { "kind": "stairs" } }],
        "fields": { "buildingId": "building", "floor": "floor" }
      }
    }
  }
}
```

If you drew no elevators or no stairs, remove that section.

## 5. Check

```powershell
campus-map-builder build
campus-map-builder validate
campus-map-builder site --build
```

1. Read `out/report.md`: if the building ids do not match, it says that the layers share no ids.
2. On the site, plan three routes you have walked, at least one over a link and one that changes floors. Compare the distances and the places they pass.
3. A straight line through walls, or a detour, usually means that a junction there is not broken or its ends do not meet.
4. Look at `needsManualReview` in `out/data/routing/manifest.json`: links between different floor numbers are listed there. Expect at most one entry per link end, and check that the two floors really meet.

Go on to the next building when all of this is right. The connection rules and their switches are in [routing rules](rules.md).
