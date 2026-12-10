# campus-map-builder

<p align="center">
  <a href="#中文"><img alt="中文" src="https://img.shields.io/badge/中文-Simplified%20Chinese-2563eb?style=for-the-badge"></a>
  <a href="#english"><img alt="English" src="https://img.shields.io/badge/English-README-2563eb?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="https://nodejs.org/"><img alt="Node.js >= 24" src="https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white"></a>
  <a href="https://opensource.org/licenses/MIT"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-yellow.svg"></a>
  <a href="#构建元数据和交接"><img alt="Data format 2.0.0" src="https://img.shields.io/badge/data%20format-2.0.0-2563eb"></a>
</p>

<a id="中文"></a>

## 中文

`campus-map-builder` 是一个通用的校园地图数据构建工具。它负责抓取原始地图数据、处理和转换 GeoJSON、构建路线数据、执行校验，并生成可以交给地图应用使用的数据目录和静态网站。

项目关系如下：

```text
官方地图数据源
    ↓ fetch
原始数据快照
    ↓ build
显示数据 + 路线数据
    ↓ validate / site
地图应用或静态网站
```

`campus-map-builder` 是数据生成工具；`umn-campus-map` 是使用该工具处理 UMN 数据后得到的一套实际应用示例。UMN 只是一个 preset，不是 builder 的唯一用途。

## 快速开始

项目要求 Node.js 24 或更高版本。

```powershell
npm install

# 使用配置中的 fetch 部分抓取原始数据
npm run cli -- fetch --config campus-map.config.json --out sources

# 生成显示数据、路线数据和报告
npm run cli -- build --config campus-map.config.json

# 校验生成目录
npm run cli -- validate --config campus-map.config.json

# 生成静态网站；加 --build 会同时执行 npm install 和 npm run build
npm run cli -- site --config campus-map.config.json --build
```

也可以使用已安装的命令：

```powershell
campus-map-builder fetch --config campus-map.config.json --out sources
campus-map-builder build --config campus-map.config.json
campus-map-builder validate --config campus-map.config.json
campus-map-builder site --config campus-map.config.json --build
```

所有命令都支持 `--lang zh-CN|en` 和 `--json`。`--json` 输出适合脚本读取；人类可读输出中的绝对路径只用于当前运行日志，不会写入可复制的构建元数据。

## 快照和目录

快照文件是在某个时间点从官方数据源抓取下来的一份原始数据副本。它是构建的输入，不是最终地图数据。保存快照可以让构建离线运行、复现历史结果，并比较不同日期的数据变化。

典型的工作目录如下：

```text
my-campus/
├─ campus-map.config.json
├─ sources/                    # fetch 生成的原始数据快照
│  ├─ arcgis/
│  │  ├─ *.geojson
│  │  └─ index.json             # 来源、抓取时间和编辑时间
│  └─ osm/
│     └─ ways.json
└─ out/                        # build 生成的可交接目录
   ├─ data/
   │  ├─ display/
   │  └─ routing/
   ├─ build.json
   ├─ report.json
   ├─ report.md
   └─ site/                    # site 命令生成的网站项目
```

`fetch` 只负责联网抓取和保存快照；`build` 不联网，只读取配置指定的快照。原始数据有各自的许可和使用条款，通常不应提交到 builder 仓库。

## 命令说明

### `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

输入是配置或 preset 中的 `fetch` 部分。输出是 ArcGIS GeoJSON、OSM 快照和 `arcgis/index.json`。单个源先写入临时文件，再替换正式文件；下载失败时不会留下半个文件，也不会覆盖该源已有的旧文件。

### `build`

```text
campus-map-builder build [--config path] [--display-only]
```

`build` 读取原始快照，生成四个显示数据文件、路线数据、`build.json` 和报告。构建先在临时目录中进行，显示数据和路线数据通过校验后才发布到 `out/`；失败时保留已有的有效输出。

如果只需要显示数据，可以使用 `--display-only`。这会跳过路线数据构建。

### `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

校验四个显示数据文件、路线 manifest 和路线文件的 JSON Schema，并执行 `validateRouteData`。使用 `--data` 可以校验从其他位置复制来的完整生成目录，不需要原始配置路径仍然存在。

### `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

比较两套数据的显示要素、路线文件、manifest、校验结果和路线规划结果。`--out` 会生成 `comparison.md` 和 `comparison.json`。

### `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

`site` 读取已经完成的 build 输出，把 display/routing 数据复制进静态网站项目。网站运行时通过 `umn-campus-map/routing/core` 加载当前生成目录中的路线数据，而不是隐式使用库内置的 UMN 路线数据。

## 构建元数据和交接

每次成功构建都会生成 `out/build.json`。它使用：

```text
campus-map-builder/build@1
```

并记录：

- builder、preset 和 `umn-campus-map` 版本；
- 输入快照文件和索引；
- display、routing、site 输出目录；
- 生成文件清单；
- 显示数据、Schema 和路线数据的校验状态；
- 生成时间、网络名称和数据范围。

元数据中的路径使用相对路径和 `/` 分隔符，不写入开发机绝对路径。因此可以把整个 `out/` 目录压缩或复制给另一个项目：

```powershell
campus-map-builder validate --data path\to\copied\out
```

交接时至少应保留：

```text
out/build.json
out/data/display/
out/data/routing/       # 如果构建了路线数据
out/report.json
out/report.md
```

原始快照不必和生成目录放在一起。生成目录是应用的输入；快照是用于追溯和重新生成的构建输入。

## 数据源变化和重新生成

数据源变化时，建议按以下步骤操作：

1. 使用新的输出目录抓取新快照，避免覆盖旧快照；
2. 使用同一份配置执行 `build`；
3. 执行 `validate`；
4. 使用 `compare` 比较新旧生成目录；
5. 检查显示要素、路线网络、入口、无障碍属性和固定路线；
6. 查看 `report.md` 中的人工确认项目；
7. 确认后再把新的生成目录交给地图应用。

路线网络中的占位楼层转换、未知无障碍状态、数据源许可和明显的数据异常仍然需要人工确认。`build` 和 `validate` 的通过表示结构和规则检查通过，不代表官方数据本身没有语义问题。

## UMN preset

UMN 配置位于 `presets/umn/preset.json`。它只包含：

- UMN 数据源和抓取配置；
- UMN 字段映射和楼层编码规则；
- UMN 路线构建规则和阈值；
- UMN 网站默认信息。

它不包含 UMN 原始数据。使用 UMN preset 时，可以通过变量指定快照位置：

```powershell
campus-map-builder build `
  --config campus-map.config.json `
  --var UMN_SOURCES=E:/data/umn-sources
```

不要把本地 `E:\...` 路径写入最终生成数据、README 示例或生产脚本。命令行变量可以使用本地绝对路径，但生成的 `build.json` 和路线 manifest 必须保持可移植。

## 开发和测试

```powershell
npm run check
npm test

# 需要 umn-campus-map 仓库中的数据快照
$env:UMN_CAMPUS_MAP_REPO='path\to\umn-campus-map'
npm run test:umn
```

UMN E2E 测试会读取指定仓库中的快照和库数据进行比较，不会修改该仓库。联网抓取测试需要额外设置 `CMB_LIVE_FETCH=1`，并且不应把抓取的数据提交到 Git。

---

<a id="english"></a>

## English

`campus-map-builder` is a general-purpose campus map data builder. It fetches source data, transforms and validates GeoJSON, builds routing data, and generates a portable data directory and static map site for a map application.

The project relationship is:

```text
Official map sources
    ↓ fetch
Raw source snapshots
    ↓ build
Display data + routing data
    ↓ validate / site
Map application or static site
```

`campus-map-builder` is the data-generation tool. `umn-campus-map` is one concrete UMN map implementation produced by processing UMN data with this builder. UMN is a preset, not the builder's only target.

## Quick start

Node.js 24 or newer is required.

```powershell
npm install
npm run cli -- fetch --config campus-map.config.json --out sources
npm run cli -- build --config campus-map.config.json
npm run cli -- validate --config campus-map.config.json
npm run cli -- site --config campus-map.config.json --build
```

The installed command can be used in the same way:

```powershell
campus-map-builder fetch --config campus-map.config.json --out sources
campus-map-builder build --config campus-map.config.json
campus-map-builder validate --config campus-map.config.json
campus-map-builder site --config campus-map.config.json --build
```

All commands support `--lang zh-CN|en` and `--json`. JSON output is intended for scripts. Absolute paths may appear in runtime logs, but portable build metadata does not contain them.

## Snapshots and directories

A snapshot file is a copy of raw source data fetched at a particular point in time. It is a build input, not final map data. Snapshots make builds reproducible and offline, and allow changes between source dates to be compared.

A typical workspace is:

```text
my-campus/
├─ campus-map.config.json
├─ sources/                    # raw snapshots from fetch
│  ├─ arcgis/
│  │  ├─ *.geojson
│  │  └─ index.json             # source and retrieval metadata
│  └─ osm/
│     └─ ways.json
└─ out/                        # portable build output
   ├─ data/
   │  ├─ display/
   │  └─ routing/
   ├─ build.json
   ├─ report.json
   ├─ report.md
   └─ site/                    # generated site project
```

`fetch` is the only command that accesses the network. `build` reads the configured snapshots and does not fetch data. Raw data has its own licenses and terms of use and normally should not be committed to the builder repository.

## Commands

### `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

Fetches the sources listed in the configuration or preset and writes ArcGIS GeoJSON, an OSM snapshot, and `arcgis/index.json`. Each source is written through a temporary file. A failed download does not leave a partial file or replace an existing snapshot for that source.

### `build`

```text
campus-map-builder build [--config path] [--display-only]
```

Reads raw snapshots and generates the four display files, routing data, `build.json`, and reports. The build is assembled in a temporary directory and published to `out/` only after validation. Existing valid output is preserved when a build fails.

Use `--display-only` to skip routing data generation.

### `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

Validates the four display files, the routing manifest and routing files with JSON Schema, and runs `validateRouteData`. `--data` can validate a copied build directory without requiring the original configuration path.

### `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

Compares display features, routing files, manifests, validation results, and planned routes. `--out` writes `comparison.md` and `comparison.json`.

### `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

Reads completed build output and copies display/routing data into a static site project. At runtime the site loads routing data from the generated directory through `umn-campus-map/routing/core`, rather than implicitly using the library's bundled UMN routing data.

## Build metadata and handoff

Every successful build writes `out/build.json` using:

```text
campus-map-builder/build@1
```

It records the builder, preset, library version, input snapshots and indexes, output directories, generated files, validation status, generation time, network name, and bounds.

Paths in the metadata use relative paths and `/` separators. They do not contain developer-machine absolute paths. The whole `out/` directory can therefore be copied or archived for another project:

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

Raw snapshots do not need to live beside the generated output. Generated output is the application input; snapshots are the inputs needed for provenance and regeneration.

## Source changes and regeneration

When a source changes:

1. Fetch the new snapshot into a new output directory instead of overwriting the old snapshot;
2. run `build` with the same configuration;
3. run `validate`;
4. compare old and new generated directories with `compare`;
5. inspect display features, routes, entrances, accessibility fields, and fixed routes;
6. review manual items in `report.md`;
7. hand off the new generated directory only after review.

Placeholder floor transitions, unknown accessibility states, source licenses, and semantic data anomalies still require human review. Passing `build` and `validate` means that structural and rule checks passed; it does not guarantee that the source data has no semantic problems.

## UMN preset

The UMN configuration is in `presets/umn/preset.json`. It contains UMN source and fetch settings, field mappings, floor-code rules, routing rules and thresholds, and UMN site defaults. It does not contain raw UMN data.

Use a variable to point the preset at a snapshot directory:

```powershell
campus-map-builder build `
  --config campus-map.config.json `
  --var UMN_SOURCES=E:/data/umn-sources
```

Do not write a local `E:\...` path into generated data, README examples, or production scripts. Command-line variables may use local absolute paths, but `build.json` and routing manifests must remain portable.

## Development and tests

```powershell
npm run check
npm test

# Requires snapshots from an umn-campus-map checkout
$env:UMN_CAMPUS_MAP_REPO='path\to\umn-campus-map'
npm run test:umn
```

UMN E2E tests read snapshots and library data from the specified checkout and do not modify it. Live-fetch tests require `CMB_LIVE_FETCH=1`; fetched data should not be committed to Git.
