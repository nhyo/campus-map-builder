# campus-map-builder

[简体中文](README.md) | **English**

[![CI](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml)
[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Data format 2.0.0](https://img.shields.io/badge/data%20format-2.0.0-2563eb)](https://github.com/nhyo/campus-map-builder)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Turns building outlines and paths of a campus into a map with navigation: it processes and checks the data, builds routes and generates a static site. The output also goes straight into apps that use [umn-campus-map](https://github.com/nhyo/umn-campus-map).

## Quick start

Needs Node.js 24 or newer.

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.18.0/campus-map-builder-0.18.0.tgz
```

Put GeoJSON, Shapefile, KML or CSV files in one folder, and one command makes the site:

```powershell
campus-map-builder create my-campus --name "My Campus"
npm run preview --prefix my-campus/out/site
```

Without data of your own, fetch it from OpenStreetMap: see the [quick start](docs/en-US/quick-start.md).

## Let an AI do it

- **No data yet**: tell an AI that can browse and run commands: "Follow the fixed workflow (固定流程) in https://raw.githubusercontent.com/nhyo/campus-map-builder/main/FIND_MAP_DATA_PROMPT.md and make a campus map of [school, campus]". The prompt is in Chinese; the AI answers in your language.
- **You have data, or want to change this project**: have the AI read [AI.md](AI.md) first, then give it the input files and the task.

## Commands

| Command | What it does |
|---|---|
| `create` | Makes a site from a folder of data, running the steps below |
| `init` | Creates a config |
| `inspect` | Shows the fields of the data and drafts a mapping |
| `fetch` | Downloads ArcGIS and OpenStreetMap data |
| `names` | Sorts out buildings without a name |
| `build` | Builds map data, routing data and a report |
| `validate` | Checks the result |
| `site` | Generates the static site |
| `deploy` | Sets up publishing on every push |
| `compare` | Compares two results |

The options are in [commands](docs/en-US/commands.md).

## Documentation

- [Quick start](docs/en-US/quick-start.md)
- [Commands](docs/en-US/commands.md)
- [Configuration reference](docs/en-US/configuration.md)
- [Drawing indoor lines](docs/en-US/indoor-lines.md)
- [Routing rules](docs/en-US/rules.md)
- [Using the data in a map app](docs/en-US/integration.md)
- [Deployment](docs/en-US/deployment.md)

## License

The code is under the [MIT](LICENSE) license. Map data follows the terms of its source; maps with OpenStreetMap data must credit "© OpenStreetMap contributors".
