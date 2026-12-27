# campus-map-builder

**简体中文** | [English](README.en.md)

[![CI](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml)
[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![数据格式 2.0.0](https://img.shields.io/badge/data%20format-2.0.0-2563eb)](https://github.com/nhyo/campus-map-builder)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

通用的校园地图数据构建工具：抓取原始地图数据，处理和校验 GeoJSON，构建路线数据，并生成可以交给地图应用使用的数据目录和静态网站。

```text
官方地图数据源
    ↓ fetch
原始数据快照
    ↓ build
显示数据 + 路线数据
    ↓ validate / site
地图应用或静态网站
```

`campus-map-builder` 是通用的数据生成工具；[umn-campus-map](https://github.com/nhyo/umn-campus-map) 是本项目的一个实际应用示例。

## 文档

- [快速开始](docs/zh-CN/quick-start.md)：从一份建筑轮廓到可部署的网站。
- [画室内通道线](docs/zh-CN/indoor-lines.md)：没有现成数据时，自己画出室内导航要用的线。
- [配置参考](docs/zh-CN/configuration.md)：`campus-map.config.json` 的全部选项和映射写法。
- [路线规则](docs/zh-CN/rules.md)：规则开关、距离阈值和时间估计。
- [部署](docs/zh-CN/deployment.md)：推送后自动部署，或直接上传到 Vercel、Netlify、GitHub Pages。
- [设计文档](DESIGN.md)：架构、数据处理规则和路线构建规则。
- [English README](README.en.md)：英文项目说明。

## 快速开始

要求 Node.js 24 或更高版本。

安装命令：

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.15.0/campus-map-builder-0.15.0.tgz
```

把建筑轮廓、道路等 GeoJSON、Shapefile、KML 或 CSV 文件放进一个文件夹，一条命令生成网站：

```powershell
campus-map-builder create my-campus --name "我的校区"
npm run preview --prefix my-campus/out/site
```

也可以分步运行。下面是在源码目录里的用法。安装后把 `npm run cli --` 换成 `campus-map-builder`。

```powershell
npm install

# 新建配置，查看数据字段并写入映射草稿
npm run cli -- init . --name "我的校区"
npm run cli -- inspect raw/buildings.geojson raw/paths.geojson --write

# 抓取配置或 preset 中列出的原始数据（使用本地文件时跳过）
npm run cli -- fetch --config campus-map.config.json --out sources

# 从本地快照生成显示数据、路线数据和报告
npm run cli -- build --config campus-map.config.json

# 校验生成目录
npm run cli -- validate --config campus-map.config.json

# 生成静态网站；--build 会同时执行网站构建
npm run cli -- site --config campus-map.config.json --build
```

命令也支持 `--lang zh-CN|en` 和 `--json`。`--json` 输出供脚本读取；构建元数据中的路径始终使用相对路径，不写入开发机绝对路径。

## 输入和输出

快照文件是在某个时间点从官方数据源抓取下来的原始数据副本，是 `build` 的输入而不是最终地图数据。保存快照可以让构建离线运行、复现历史结果，并比较不同日期的数据变化。

典型目录：

```text
my-campus/
├─ campus-map.config.json
├─ sources/                    # fetch 生成的原始快照
│  ├─ arcgis/
│  │  ├─ *.geojson
│  │  └─ index.json             # 来源、抓取时间和编辑时间
│  └─ osm/
│     └─ ways.json
└─ out/                        # build 生成的可交接目录
   ├─ data/display/             # 四个显示 GeoJSON 文件
   ├─ data/routing/             # manifest 和路线文件
   ├─ build.json                # 构建和交接元数据
   ├─ report.json
   ├─ report.md
   └─ site/                     # site 生成的网站项目
```

`fetch` 负责从已配置的数据源抓取快照，`build` 只读取本地文件。`site --build` 安装网站依赖时也可能需要联网。原始数据有各自的许可和使用条款，通常不应提交到 builder 仓库。

## 命令

### `create`

```text
campus-map-builder create <文件夹> [--name 名称] [--no-build]
```

依次完成 `init`、`inspect --write`、`names --write`（只有 OSM 建筑时）、`build` 和 `site --build`。配置写在这个文件夹里，结果在它的 `out/`。列出每个文件用作什么、哪些没有用上。文件有错或映射不全时停下说明；修正后运行同一条命令，已有的配置不会被覆盖。`--no-build` 只生成网站项目，不运行 npm。

### `init`

```text
campus-map-builder init [dir] [--preset umn] [--name 名称]
```

新建 `campus-map.config.json`，不会覆盖已有的配置。使用预设时只写需要覆盖的部分。

### `inspect`

```text
campus-map-builder inspect <file...> [--layer 图层] [--write] [--config path]
```

列出地图文件（GeoJSON、Shapefile、KML、CSV）的字段、非空比例和示例值，猜测图层并起草映射，同时检查各图层的建筑编号是否一致。室外道路、入口、电梯和楼梯的文件会认作路线数据，写进 `routing`。`--write` 把草稿写进配置，只补空缺，不改已有的映射。

### `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

抓取 ArcGIS 图层、网页地图草图和 OSM 数据（道路、入口，以及可选的建筑轮廓），输出 GeoJSON、OSM 快照以及 `arcgis/index.json`。每个源先写入临时文件；失败时不会留下半个文件，也不会替换已有的旧快照。已有快照非空而这次抓到 0 个要素时也算失败（网页地图草图除外）；确认数据源真的清空了，就删掉旧文件再抓。

### `names`

```text
campus-map-builder names [--write] [--config path]
```

整理没有名称的 OSM 建筑：归并属于同一栋楼的轮廓，标出车棚、厕所等用途和所在园区，给重名的楼加上园区，其余列成待核对清单。查到的名称要有至少两个独立来源且互不矛盾才进地图，还可以与学校的楼名单比对，规则见[配置参考](docs/zh-CN/configuration.md#没有名称的建筑)。`--write` 写出 `sources/names.json`、`sources/names-pending.json` 和 `sources/names-check.json`，并接进配置。

### `build`

```text
campus-map-builder build [--config path] [--display-only]
```

从原始快照生成四个显示文件、路线数据、`build.json` 和报告。构建先在临时目录完成，校验通过后才发布到 `out/`；失败时保留已有的有效输出。有路线数据时还会实际规划路线，在报告里写明多少栋建筑互相走得通、哪些走不通。`--display-only` 可以跳过路线数据构建。

### `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

检查显示数据和路线数据的 JSON Schema，执行 `validateRouteData`，并检查建筑之间能否规划出路线。使用 `--data` 可以校验复制到其他位置的生成目录，不需要原始配置路径仍然存在。没有给 `--bounds`、目录里也没有生成时的范围时，按数据自己的范围检查坐标，离显示数据约 10 公里以外的路线坐标算错误；要查得更严，用 `--bounds` 指定。

### `deploy`

```text
campus-map-builder deploy <github|vercel|netlify> [--config path]
```

把平台需要的配置写进数据文件夹或仓库，之后每次推送都会重新生成并发布网站。配置用到的文件不在仓库里，或文件名大小写不一致时会停下说明。见[部署](docs/zh-CN/deployment.md#推送后自动部署)。

### `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

比较两套数据的显示要素、路线文件、manifest、校验结果和路线规划结果。`--out` 会写出 `comparison.md` 和 `comparison.json`。

### `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

从已经完成的 build 输出生成 SvelteKit 静态网站。网站运行时从生成目录中的 `static/data/routing` 加载路线数据，并通过路由核心规划路线，不隐式使用依赖包自带的数据。

## 构建产物和交接

成功构建会生成 `out/build.json`，格式为：

```text
campus-map-builder/build@1
```

它记录 builder、preset、运行时依赖版本、输入快照和索引、输出目录、生成文件清单、校验状态、生成时间、网络名称和数据范围。`input.hashes` 是每个输入文件（快照、索引和名称对照表）的 SHA-256，可以用来确认数据出自哪一份快照，例如和 PowerShell 的 `Get-FileHash <文件>` 对照。路径使用相对路径和 `/` 分隔符，因此整个 `out/` 目录可以复制或压缩后交给另一个项目：

```powershell
campus-map-builder validate --data path\to\copied\out
```

交接时至少保留：

```text
out/build.json
out/data/display/
out/data/routing/       # 如果构建了路线数据
out/report.json
out/report.md
```

原始快照是用于追溯和重新生成的输入，不必和最终生成目录放在一起。

## 标准交接接口

交给地图应用的是整个生成目录，而不是单独的 `build.json`：

```text
generated/
├─ data/display/
│  ├─ buildings.geojson
│  ├─ hallways.geojson
│  ├─ routes.geojson
│  └─ different-level.geojson
├─ data/routing/
│  ├─ manifest.json
│  └─ manifest.files 中列出的数据文件
├─ build.json
├─ report.json
└─ report.md
```

应用接入时遵循两个边界：

1. 显示组件从 `data/display/` 的四个 GeoJSON 文件读取图层；
2. 路线组件先读取 `data/routing/manifest.json`，再按 `manifest.files` 加载路线文件，并通过路线运行时的公共接口构建和规划路线。

`build.json` 用于记录 builder、preset、输入快照、输出文件和校验状态；`report.json` 与 `report.md` 用于追溯和人工确认。应用运行时不需要读取原始快照，也不应依赖 builder 工作区的绝对路径。

## 数据源变化

数据源更新时，建议：

1. 将新快照抓取到新的目录，不覆盖旧快照；
2. 使用同一份配置执行 `build`；
3. 执行 `validate`；
4. 使用 `compare` 比较新旧生成目录；
5. 检查显示要素、路线网络、入口、无障碍属性和固定路线；
6. 查看报告中的人工确认项目后再交接新目录。

占位楼层转换、未知无障碍状态、数据许可和明显的数据异常仍需要人工确认。`build` 和 `validate` 通过只表示结构和规则检查通过，不代表源数据没有语义问题。

## UMN 应用示例

`umn-campus-map` 使用本项目的 UMN preset 处理 UMN 校园地图数据。配置位于 `presets/umn/preset.json`，包含数据源、字段映射、楼层编码、路线规则和网站默认信息，但不包含原始数据。

```powershell
npm run cli -- build `
  --config campus-map.config.json `
  --var UMN_SOURCES=E:/data/umn-sources
```

命令行变量可以使用本地绝对路径，但不要把本地路径写入最终生成数据、README 示例或生产脚本。`build.json` 和路线 manifest 必须保持可移植。

使用对应快照运行端到端验证：

```powershell
$env:UMN_CAMPUS_MAP_REPO='path\to\umn-campus-map'
npm run test:umn
```

该测试只读取指定仓库中的快照和库数据，不会修改该仓库。联网抓取测试需要额外设置 `CMB_LIVE_FETCH=1`，抓取的数据不应提交到 Git。

### 直接使用预留接口

把 `out/data/` 和 `out/build.json` 复制到应用的静态目录，成为 `/data/display/`、`/data/routing/` 和 `/data/build.json`。下面的组件显示地图并规划路线：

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

  // 校名、范围和中心都来自 build.json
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
    <button onclick={() => plan(graph)}>规划</button>
    {#if route && route.status !== 'success'}<p>没有找到路线</p>{/if}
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

必须传 `bounds` 和 `center`：不传时 `CampusMap` 默认显示 UMN 校区。`gopherWayMode` 让学校的数据图层一开始就显示。没有路线数据时（`build.json` 的 `routing` 为 `false`）只显示地图。

生成的网站模板就是这套接口的一个实际接入示例；它使用生成目录中的数据，不读取库内置的校园路线数据。

## 如何高效使用 AI

- **还没有地图数据**：对能浏览网页和运行命令的 AI 说“按 https://raw.githubusercontent.com/nhyo/campus-map-builder/main/FIND_MAP_DATA_PROMPT.md 的固定流程，做【学校 · 校区】的校园地图”。也可以把[地图数据检索提示词](FIND_MAP_DATA_PROMPT.md)交给有浏览能力的 AI，再提供学校、校区和地图用途。AI 会追查原始文件或接口、验证数据样本，并给出获取方式、字段映射和缺失图层。
- **已有数据，或需要开发 builder**：先让 AI 完整阅读 [AI.md](AI.md)，再告诉它本次的输入文件、目标图层、是否需要寻路，以及要运行的验证。文件包含 CLI 工作流、最小配置示例、交接格式和源码索引。

## 开发

```powershell
npm run check
npm test
```

推送到 `main` 和提交 PR 时，GitHub 会自动运行类型检查、单元测试（Linux 和 Windows）以及 UMN 端到端测试。本地没有设置 `UMN_CAMPUS_MAP_REPO` 时，UMN 测试在结果里计为 `skipped`。联网抓取测试要在 Actions 页面手动启动（Live fetch）。

## 许可证

项目代码采用 [MIT](https://opensource.org/licenses/MIT) 许可。原始地图数据遵循各自数据源的许可和使用条款。
