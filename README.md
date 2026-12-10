# campus-map-builder

**简体中文** | [English](README.en.md)

[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![数据格式 2.0.0](https://img.shields.io/badge/data%20format-2.0.0-2563eb)](https://github.com/nhyo/umn-campus-map)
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

`campus-map-builder` 是数据生成工具；`umn-campus-map` 是使用该工具处理 UMN 数据后得到的一套实际应用示例。UMN preset 只是一个具体配置，不是 builder 的唯一用途。

## 文档

- [设计文档](DESIGN.md)：架构、数据处理规则和路线构建规则。
- [English README](README.en.md)：英文项目说明。

## 快速开始

要求 Node.js 24 或更高版本。

```powershell
npm install

# 抓取配置或 preset 中列出的原始数据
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

`fetch` 是唯一会访问网络的命令；`build` 只读取配置指定的快照。原始数据有各自的许可和使用条款，通常不应提交到 builder 仓库。

## 命令

### `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

抓取 ArcGIS 图层、网页地图草图和 OSM 数据，输出 GeoJSON、OSM 快照以及 `arcgis/index.json`。每个源先写入临时文件；失败时不会留下半个文件，也不会替换已有的旧快照。

### `build`

```text
campus-map-builder build [--config path] [--display-only]
```

从原始快照生成四个显示文件、路线数据、`build.json` 和报告。构建先在临时目录完成，校验通过后才发布到 `out/`；失败时保留已有的有效输出。`--display-only` 可以跳过路线数据构建。

### `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

检查显示数据和路线数据的 JSON Schema，并执行 `validateRouteData`。使用 `--data` 可以校验复制到其他位置的生成目录，不需要原始配置路径仍然存在。

### `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

比较两套数据的显示要素、路线文件、manifest、校验结果和路线规划结果。`--out` 会写出 `comparison.md` 和 `comparison.json`。

### `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

从已经完成的 build 输出生成 SvelteKit 静态网站。网站运行时从生成目录中的 `static/data/routing` 加载路线数据，并通过 `umn-campus-map/routing/core` 规划路线，不隐式使用库内置的 UMN 路线数据。

## 构建产物和交接

成功构建会生成 `out/build.json`，格式为：

```text
campus-map-builder/build@1
```

它记录 builder、preset、`umn-campus-map` 版本、输入快照和索引、输出目录、生成文件清单、校验状态、生成时间、网络名称和数据范围。路径使用相对路径和 `/` 分隔符，因此整个 `out/` 目录可以复制或压缩后交给另一个项目：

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

## 数据源变化

数据源更新时，建议：

1. 将新快照抓取到新的目录，不覆盖旧快照；
2. 使用同一份配置执行 `build`；
3. 执行 `validate`；
4. 使用 `compare` 比较新旧生成目录；
5. 检查显示要素、路线网络、入口、无障碍属性和固定路线；
6. 查看报告中的人工确认项目后再交接新目录。

占位楼层转换、未知无障碍状态、数据许可和明显的数据异常仍需要人工确认。`build` 和 `validate` 通过只表示结构和规则检查通过，不代表源数据没有语义问题。

## UMN preset

UMN 配置位于 `presets/umn/preset.json`，包含 UMN 数据源、字段映射、楼层编码、路线规则和网站默认信息，但不包含 UMN 原始数据。

```powershell
npm run cli -- build `
  --config campus-map.config.json `
  --var UMN_SOURCES=E:/data/umn-sources
```

命令行变量可以使用本地绝对路径，但不要把本地路径写入最终生成数据、README 示例或生产脚本。`build.json` 和路线 manifest 必须保持可移植。

## 开发

```powershell
npm run check
npm test

# 需要 umn-campus-map 仓库中的数据快照
$env:UMN_CAMPUS_MAP_REPO='path\to\umn-campus-map'
npm run test:umn
```

UMN E2E 测试只读取指定仓库中的快照和库数据，不会修改该仓库。联网抓取测试需要额外设置 `CMB_LIVE_FETCH=1`，抓取的数据不应提交到 Git。

## 许可证

项目代码采用 [MIT](https://opensource.org/licenses/MIT) 许可。原始地图数据遵循各自数据源的许可和使用条款。
