# campus-map-builder 设计稿（已确认）

> 状态：设计已确认（2026-12-09，决定见 §9）。阶段 0–2 已完成；阶段 B（抓取 UMN 数据并完整重现库自带的数据）已完成，见 §10。库目前用 v0.15.3。

## 0. 阅读结论：与提示词的核对

| # | 提示词的说法 | 代码 / v0.13.0 的实际情况 | 影响 |
|---|---|---|---|
| 1 | `umn-campus-map/routing` 导出 `parseRouteData`、`validateRouteData`（`bounds`、`knownSegmentIds`、`maxSchematicLinkMeters`、`maxSyntheticLinkMeters`）、`DATA_FORMAT_VERSION`、`convertRouteDataFiles`、`networkNameOf`、`planHybridRoute` | 全部一致 | 无 |
| 2 | JSON Schema 在 `umn-campus-map/schemas/<名称>.schema.json`，`$id` 以 `…/schemas/2/` 开头 | 一致。Release tgz 里有 12 个 Schema（`dist/schemas/`），Node 可以直接 `import`/读取 | 无 |
| 3 | 阶段 1 验收：把 `data/sources/arcgis/` 的原始图层按预设转换，得到的**四个**显示文件与库自带数据一致 | **（2026-12-10 改正）四个显示文件都有官方原始图层**：`buildings` ← `GW_FP_GROSS_AREA/FeatureServer/8`（89），`hallways` ← `GW_CIRCULATION_AREAS/FeatureServer/7`（845），`routes` ← `GW_ROUTE/FeatureServer/4`（121），`different-level` ← `GW_PORTION_DIFFERENT_LEVEL/FeatureServer/3`（27），逐要素核对 OBJECTID、属性和坐标完全相同。原先写“没有分楼层的原始图层”是错的：当时库的 `data/sources/arcgis/` 里还没有前两层的快照（库在 2026-12-10 的提交 `01ffbea` 才加入）。 | 四层都做端到端验收（§9 决定 1 已改） |
| 4 | 提到 `cos(44.977°)` 写死 | 一致：`M_PER_DEG_LNG = 111195 * cos(44.977°)`，用于所有阈值判断（长度另用 haversine） | 本项目按每对点的平均纬度计算 |
| 5 | 阈值列举（入口到室外路网 40 m、推定入口 200 m、电梯吸附 3 m） | 一致，脚本里共 17 个阈值，全部写在 `manifest.thresholdsMeters` | 全部做成配置项 |
| 6 | 室外步行路网“例如 OSM” | `outdoor-network.json` 是 **OSM 专用**的紧凑格式：`format: "umn-campus-map/outdoor-network@1"`，`wayId`、节点 ID 必须是整数，读取后节点 ID 写死为 `osm:<n>`、边 ID 为 `edge:osm:<way>/<piece>` | 非 OSM 的室外路（例如用户自己画的路）改为直接写进 `edges.geojson`（`mode: 'outdoor'`），规范允许；见 §8 第 2 条 |
| 7 | 显示数据 `buildingId` 规则 | 库的 `parseLocation`（没有导出）：标准编码 `^(\d{2})-([0-9A-Z]{3,4})-([0-9A-Z]{2})$` → `01-165`/`04`；否则有 `BLDG_NAME_LABEL` 时为 `name:<名称>`，再否则 `raw:<最后一个 - 前的部分>`；楼层取最后一个 `-` 后的部分，没有时为 `unspecified` | UMN 预设要逐条复现，映射配置因此需要“按顺序取第一个有值的规则”（`firstOf`） |
| 8 | — | 路线脚本还读 `src/lib/data/building-info.ts`（UMN 建筑类型，用来判断停车楼的 `environment`）和 `data/sources/osm/ways.json`（OSM 快照） | 建筑类型直接取自建筑轮廓图层的 `BLDG_TYPE` 字段（`fetch` 多取这个字段），按 `environmentByBuildingType` 换算；OSM 快照由 `fetch` 抓取 |
| 9 | — | `CampusMap` 的 `label`、`theme`、`bounds`、`center` 默认值都是 UMN 的 | 生成的网站必须显式传入全部这些属性 |
| 10 | — | 路线步骤说明（`leg.instructions`）只有英文，文档里也写明了 | 0.15.0 起有结构化步骤（`leg.directions`），网站用 `directionText(labels, d)` 生成中文步骤 |

数据许可：`DATA_SOURCES.md` 写明 UMN ArcGIS 图层“公开可查询，未写明许可条款，权利归 University of Minnesota”。因此 UMN 数据**一律按路径读取，不复制进本项目**，测试里也只引用路径（找不到路径时跳过 UMN 端到端测试，并在输出里说明）。

## 1. 项目结构

```
campus-map-builder/
├─ package.json            # "type": "module", bin: campus-map-builder, engines: node >=24
├─ tsconfig.json           # erasableSyntaxOnly：开发时 Node 24 直接跑 .ts，发布前 tsc 编译到 dist/
├─ src/
│  ├─ cli/                 # 命令入口和参数解析（node:util parseArgs，不加依赖）：main、build、validate、site、fetch、compare
│  ├─ config/              # 配置文件的类型、JSON Schema、读取（相对路径以配置文件所在目录为准）、预设合并
│  ├─ mapping/             # 映射表达式求值：field / const / match / transform / firstOf / lookup / map
│  ├─ io/                  # 读 GeoJSON（含 CRS 检查）、写文件（稳定的键顺序和格式）
│  ├─ geo/                 # haversine、本地平面换算（按纬度）、点到线、多边形、网格索引
│  ├─ display/             # 显示数据：映射 → 规范化 → 检查 → 四个文件
│  ├─ routing/             # 路线图构建（见 §5）：settings、sources、network（室内）、outdoor（室外和入口）、build（manifest 和写出）
│  ├─ fetch/               # 抓取：ArcGIS FeatureServer、网页地图草图、Overpass；index.json 的读写（见 §3.6）
│  ├─ compare/             # 两份数据集的比对：显示、路线、路线规划（compare 命令）
│  ├─ validate/            # Ajv 2020 + 包内 Schema；parseRouteData + validateRouteData
│  ├─ report/              # 问题模型（代码、级别、文件、要素、说明、修复建议），输出 text / markdown / json，中英两套文字
│  └─ site/                # 网站生成器：复制模板、写入 site.config.json 和数据
├─ presets/
│  └─ umn/preset.json      # UMN ArcGIS 字段映射和编码规则、图层名、阈值（只有配置，不含数据）
├─ templates/site/         # SvelteKit + Svelte 5 + adapter-static 网站模板
├─ schemas/config.schema.json   # 本项目配置文件的 JSON Schema（编辑器补全用）
├─ examples/
│  └─ （第二套数据由你提供后再定：放进仓库还是只按路径读取，取决于它的许可）
├─ tests/
│  ├─ unit/                # 每条映射、规范化、路线规则一个测试文件
│  └─ e2e/                 # umn.test.ts（需要 UMN_CAMPUS_MAP_REPO 路径）；第二套数据的测试等数据到了再加
└─ docs/
   ├─ zh-CN/  └─ en-US/    # 使用说明、配置参考、规则说明、部署步骤、需要库支持的改动
```

依赖：`umn-campus-map`（Release tgz URL，见下）、`ajv`；网站模板另有 SvelteKit、Vite、`@sveltejs/adapter-static`。测试用 `node:test`（与库一致），不引入 vitest。

```sh
npm install https://github.com/nhyo/umn-campus-map/releases/download/v0.15.3/umn-campus-map-0.15.3.tgz
```

网站模板的 `package.json` 也用同一个 Release URL，生成时可以用 `--library-version` 换版本。

## 2. 用户数据目录

```
my-campus/
├─ campus-map.config.json      # 唯一的配置文件（init 生成）
├─ raw/                        # 用户的原始 GeoJSON（位置随意，配置里写相对路径）
├─ sources/                    # fetch 的输出（默认位置）：arcgis/*.geojson + arcgis/index.json、osm/ways.json
└─ out/                        # build 的输出（可配置）
   ├─ data/display/            # buildings / hallways / routes / different-level .geojson
   ├─ data/routing/            # manifest.json 及其列出的文件
   ├─ report.md / report.json  # 校验报告
   └─ site/                    # site 生成的 SvelteKit 项目
```

## 3. 映射配置的格式

### 3.1 表达式

每个目标属性的值由一个**表达式**算出。表达式是 JSON 对象，按下面的顺序求值：

| 键 | 作用 | 例 |
|---|---|---|
| `field` | 取要素 `properties` 的字段（支持 `a.b` 路径） | `{ "field": "BLDG_CODE" }` |
| `const` | 常量 | `{ "const": "1" }` |
| `transform` | 依次应用的改写：`trim`、`upper`、`lower`、`collapseSpaces`、`{ "padStart": [2, "0"] }`、`{ "replace": ["^0+", ""] }`（正则）、`{ "toNumber": true }`、`{ "toString": true }` | `["trim", "upper"]` |
| `match` + `value` | 正则匹配（匹配不上则结果为空），`value` 用 `$1`、`$2` 组合捕获组 | `{ "match": "^(\\d{2})-(\\w+)-(\\w+)$", "value": "$1-$2" }` |
| `map` | 值对照表；`"*"` 是其他值 | `{ "map": { "Yes": true, "No": false, "*": "unknown" } }` |
| `prefix` / `suffix` | 结果非空时加前后缀 | `{ "prefix": "name:" }` |
| `lookup` | 用结果作键去查另一张表（`lookups` 里定义，来自内联对象、JSON 或另一份 GeoJSON） | `{ "lookup": "buildingNames" }` |
| `firstOf` | 表达式数组，取第一个非空结果 | 见 UMN 预设 |
| `default` | 以上结果为空时的值 | `{ "default": "unspecified" }` |

空值定义：`undefined`、`null`、去空格后为空的字符串。字符串简写 `"BLDG_CODE"` 等同于 `{ "field": "BLDG_CODE" }`。

每个属性的结果都会记录来源规则（第几个 `firstOf` 分支），报告里能看到“`buildingId` 有 2 个要素是按名称兜底得到的”。

### 3.2 楼层名称和排序

`floorName`、`floorOrder` 可以用表达式，也可以用楼层表：

```json
"floors": {
  "default": { "name": "Floor {n}", "numeric": "^\\d+$" },
  "codes": { "B1": { "name": "Basement", "order": -1 }, "G": { "name": "Ground", "order": 0 } },
  "byBuilding": { "MAIN": { "M": { "name": "Mezzanine", "order": 1.5 } } }
}
```

不写时不输出这两个属性，由库按编码生成（`Floor 4` / `Level B1`）。

### 3.3 配置文件整体

```jsonc
{
  "$schema": "https://…/campus-map-builder/schemas/config.schema.json",
  "preset": null,                       // 或 "umn"：先合并预设，再用本文件覆盖
  "network": { "name": "<网络名称>" },
  "bounds": "auto",                     // 或 { "south", "west", "north", "east" }；auto = 数据范围外扩 300 m
  "inputs": {                           // 每层一个或多个文件；hallways、differentLevel 可以省略
    "buildings":      [{ "file": "raw/floor-outlines.geojson" }],
    "routes":         [{ "file": "raw/corridors.geojson" }],
    "differentLevel": [{ "file": "raw/ramps.geojson" }]
  },
  "fields": {                           // 所有图层共用；layers.<名称>.fields 可以覆盖
    "buildingId": …, "floor": …, "buildingName": …, "featureId": …
  },
  "layers": { "routes": { "fields": { … } } },
  "floors": { … },
  "lookups": { … },
  "keepSourceProperties": true,         // 原始字段是否保留（库允许保留；自定义字段建议 x_ 前缀）
  "routing": { … },                     // 阶段 2，见 §5.2
  "site": { … },                        // 见 §6
  "output": { "dir": "out" }
}
```

### 3.4 例 1：UMN 预设（`presets/umn/preset.json`，节选）

复现库内 `parseLocation` 的三级规则：

```json
{
  "name": "umn",
  "network": { "name": "Gopher Way" },
  "inputs": {
    "routes":         [{ "file": "${UMN_SOURCES}/arcgis/GW_ROUTE.geojson" }],
    "differentLevel": [{ "file": "${UMN_SOURCES}/arcgis/GW_PORTION_DIFFERENT_LEVEL.geojson" }]
  },
  "fields": {
    "buildingId": { "firstOf": [
      { "field": "SITE_BUILDING_FLOOR", "transform": ["trim"],
        "match": "^(\\d{2})-([0-9A-Z]{3,4})-([0-9A-Z]{2})$", "value": "$1-$2" },
      { "field": "BLDG_NAME_LABEL", "transform": ["trim"], "prefix": "name:" },
      { "field": "SITE_BUILDING_FLOOR", "transform": ["trim"],
        "match": "^(.*?)\\s*-[^-]*$", "value": "$1", "prefix": "raw:" },
      { "field": "SITE_BUILDING_FLOOR", "transform": ["trim"], "prefix": "raw:" }
    ]},
    "floor": { "firstOf": [
      { "field": "SITE_BUILDING_FLOOR", "transform": ["trim"],
        "match": "^(\\d{2})-([0-9A-Z]{3,4})-([0-9A-Z]{2})$", "value": "$3" },
      { "field": "SITE_BUILDING_FLOOR", "match": "-\\s*([^-]*?)\\s*$", "value": "$1" }
    ], "default": "unspecified" },
    "buildingName": { "field": "BLDG_NAME_LABEL", "transform": ["trim"] },
    "featureId": { "field": "OBJECTID" }
  },
  "layers": { "buildings": { "fields": {} }, "hallways": { "fields": { "buildingName": null } } },
  "routing": {
    "sources": {
      "elevators":        { "file": "${UMN_SOURCES}/arcgis/GW_ELEVATORS.geojson", "fields": { "…": "…" } },
      "floorNameChanges": { "file": "${UMN_SOURCES}/arcgis/GW_FLOOR_NAME_CHANGE.geojson" },
      "stairs":           { "file": "${UMN_SOURCES}/arcgis/GW_FP_LINES_STAIRS.geojson" },
      "notAccessible":    { "file": "${UMN_SOURCES}/arcgis/GW_NON_ADA_ACCESSIBLE.geojson" },
      "entrances":        { "file": "${UMN_SOURCES}/arcgis/Accessible_Exterior_Entrances.geojson",
                            "fields": { "accessible": { "const": true },
                                        "interiorConnection": { "field": "Interior_BldgToBldg_Connection",
                                                                "map": { "Yes": true, "No": false, "*": "unknown" } } } },
      "footprints":       { "file": "${UMN_SOURCES}/arcgis/EGISADMIN_BUILDING_POLYGON_HOSTED.geojson",
                            "fields": { "buildingId": "SITE_BUILDING", "buildingName": "BLDG_NAME_LABEL" } },
      "closures":         { "file": "${UMN_SOURCES}/arcgis/GW_WEBMAP_CLOSURES.geojson" },
      "infoLabels":       { "file": "${UMN_SOURCES}/arcgis/GW_INFO_LABELS.geojson", "fields": { "text": "LABEL" } },
      "layerIndex":       { "file": "${UMN_SOURCES}/arcgis/index.json", "format": "arcgis-index" }
    },
    "outdoor": { "source": "osm-snapshot", "file": "${UMN_OSM}/ways.json" },
    "thresholdsMeters": { "elevatorAttachMeters": 3, "entranceOutdoorMeters": 40, "syntheticEntranceOutdoorMeters": 200, "…": "…" }
  }
}
```

`${UMN_SOURCES}` 在命令行或配置里给（`fetch` 的输出目录，或者应用示例的 `data/sources`，例如 `--var UMN_SOURCES=E:/path/to/umn-campus-map/data/sources`），预设本身不带任何路径和数据。

### 3.5 例 2：第二套数据（待你提供）

不再自己编虚构园区。第二套端到端数据由你之后提供，到时按它的字段和编码写配置示例和测试。目的不变：证明工具不依赖 UMN 的字段名、编码规则和网络名称。

经纬度换算和正负号的问题，不靠这套数据来测，而是在单元测试里用几条手工构造的线和点（不是一个园区）覆盖：北纬 / 南纬、东经 / 西经，以及 0°、±31°、±45°、±60° 等纬度。

### 3.6 抓取：`fetch` 一节和 index.json（阶段 B）

配置或预设的 `fetch` 一节列出要抓取的数据源，`campus-map-builder fetch` 把它们原样存进一个目录，目录结构与 umn-campus-map 的 `data/sources/` 相同（所以库现有的快照也能直接当输入）：

```jsonc
"fetch": {
  "arcgis": {
    "baseUrl": "https://services1.arcgis.com/…/arcgis/rest/services",
    "index": { "webMap": "…", "experience": "…" },              // 写进 index.json 的附加信息
    "layers": [ { "name": "GW_FP_LINES_STAIRS", "service": "GW_FP_LINES_STAIRS", "layer": 6,
                  "where": "SRC_AUTOCAD_LAYER = 'A-FLOR-STRS'", "outFields": "OBJECTID,…" } ]
  },
  "webMapSketches": [ { "name": "GW_WEBMAP_CLOSURES", "item": "7171…", "titleMatches": "closure", "title": "…" } ],
  "overpass": { "area": { "bbox": [s, w, n, e] } | { "polygon": [[lat, lng], …] } | { "osm": "way/…" | "relation/…" },
                "buildings": true | { "path": "osm/buildings.geojson" }, "places": true | { "path": "osm/places.geojson" },
                "excludeHighway": […], "nodes": ["entrance"], "keepWayTags": […], "keepNodeTags": […], "path": "osm/ways.json" }
}
```

- 输出：`<out>/arcgis/<名称>.geojson`（原样）、`<out>/arcgis/index.json`（每层的地址、筛选、字段、要素数、官方编辑时间；格式与库的相同）、`<out>/osm/ways.json`（与库的 OSM 快照格式相同）、`<out>/osm/buildings.geojson`（开了 `buildings` 才有：建筑面、全部标签和 `osmId`；来源写在 `source`，一半以上的轮廓点在范围内才收录，不闭合的列进 `source.skipped`）。开了 `places` 时另存 `<out>/osm/places.geojson`（有名称的点位和园区，供 `names` 使用）。`area.osm` 先下载这个要素的边界再查询。`--only` 只抓指定的源并合并进已有的 index.json；文件先写临时文件再改名，失败的源保留旧文件和 index.json 里的旧条目（条目写明自己的抓取时间）。旧快照非空而新结果为 0 个要素时按失败处理，网页地图草图除外（关闭区域本来就会全部撤掉）。ArcGIS 图层先查要素总数，抓完核对数量，并检查有没有重复。
- 请求：每个请求有超时；网络错误（包括正文传到一半断开）、超时、HTTP 429 和 5xx，以及 HTTP 200 正文里的临时错误（ArcGIS 错误码 429 或 5xx、Overpass 超时或繁忙）重试 3 次，等待时间逐次加倍（Overpass 从 15 秒起）；正文里的其他错误、非 JSON 的回答不重试。错误信息写明数据源名、URL 和原因。
- 生成数据时，输入文件旁边有 index.json 就读它：来源的 URL、标题、筛选条件、官方编辑时间（要素没有自己的编辑时间时用它）、抓取时间，以及 `manifest.sources` 的顺序。配置里写明的值优先。
- 许可：抓下来的数据有各自的条款（UMN 数据没有写明许可），不提交进本项目；测试和验收写到系统临时目录。

## 4. 显示数据：规范化与检查

处理顺序：读取 → 按 `where` 过滤 → 映射 → 规范化 → 检查 → 写出。

规范化（每项都会记进报告的“已自动修正”）：

- 多文件同层合并；`MultiPolygon`/`MultiLineString` 保留；空几何、`GeometryCollection` 拒绝。
- 坐标：去掉第三维以外多余的维度；检测 `crs` 不是 WGS 84（`EPSG:4326`/`CRS84`）时报错（不做投影转换，提示用 ogr2ogr / QGIS 转换）；输入写明 `crs`（`GCJ-02` / `BD-09`）时迭代反算成 WGS 84 并保留 7 位小数，在交换经纬度之后、映射之前进行，坐标不在中国范围内时报错；检测疑似 `[纬度, 经度]` 顺序颠倒（所有点 |x|≤90 且交换后落进 `bounds`）时报错并给出修复建议，开 `--fix-axis-order` 才自动交换。
- 去掉线里相邻重复点；闭合未闭合的面环（警告）。
- `featureId`：数字字符串保持原类型（不擅自转数字）；缺失时可选 `featureId: { "generate": "stable" }`（按几何哈希生成，警告“线段 ID 将随几何变化”）。

检查（错误 / 警告）：

| 代码 | 级别 | 内容 |
|---|---|---|
| `missing-building-id` / `missing-floor` | 错误 | 要素算不出必需属性；指出用了哪条规则、原始值是什么 |
| `duplicate-feature-id` | 错误 | 同一文件 `featureId` 重复，列出全部要素序号 |
| `geometry-type` | 错误 | 面文件里有线等 |
| `coordinate-range` / `axis-order` / `out-of-bounds` | 错误 | 坐标越界、疑似颠倒、超出 `bounds` |
| `building-name-conflict` | 警告 | 同一 `buildingId` 出现多个 `buildingName`，列出各名称的要素数，建议用 `lookups` 统一 |
| `floor-meta-conflict` | 警告 | 同一楼层 `floorName`/`floorOrder` 不一致（库取第一个） |
| `floor-only-lines` | 提示 | 有路线没有轮廓的楼层（UMN 有 29 个，属正常） |
| `fallback-rule-used` | 提示 | 用了 `firstOf` 的兜底分支（例如 UMN 的 `name:` 建筑） |
| `schema` | 错误 | Ajv 按 `display-areas` / `display-lines` Schema 检查失败 |

报告格式（`report.md`，另有 `report.json` 给程序用）：

```
✗ 错误 duplicate-feature-id  raw/corridors.geojson  要素 #12、#40（featureId "c-07"）
  问题：featureId 在 routes 里必须唯一，线段 ID 会是 routes:c-07，两条线无法区分。
  修复：改原始数据，或在 layers.routes.fields.featureId 里加后缀规则。
```

## 5. 路线数据（阶段 2）

### 5.1 构建流程（每步一个模块，各有单元测试）

参照 `scripts/build-routing-data.mjs` 的规则，改成通用实现，**内部用库的内存名称，写出前用 `convertRouteDataFiles(raw, 'write')` 换成 2.x 名称**（与库自己的脚本相同，保证名称表不在本项目重复维护）。

1. **线段**：`routes`、`differentLevel` 的每个要素 → 线段 `routes:<featureId>`（ID 直接来自显示数据）。
2. **切分点**：(a) 一条线的端点正好落在另一条线的内部顶点上；(b) 电梯点距线 ≤ `elevatorAttachMeters` 而不在端点附近时在投影点切开；(c) 新增：可选 `snapEndpointsMeters`（默认 0 = 关闭，与 UMN 一致）把近距离断点合并，合并的连接标 `inferred` 并写明距离。
3. **节点和线段边**：节点按 `坐标 + 建筑 + 楼层` 唯一；线段边 `official`（来自数据本身的线），`mode: network`。
4. **共享端点**：同楼层不同建筑 → `building-connection`（`inferred`，规则写进 `connectionMethod`）；楼层编码不同 → 先找楼层转换点（`floorNameChangeMeters`）、再找同一电梯、都没有则建占位转换节点（`transition.type: 'unknown'`，`needsManualReview`）。
5. **同楼互通**（开关 `sameBuildingConnected`，见 §5.2 的说明）：同一建筑内不连通的部分按最近点对连接，跨楼层经 `same-building` 转换节点，`schematicGeometry: true`。
6. **垂直连接**：电梯点按 `elevatorClusterMeters` 聚类成一个连接；楼梯（线或点）按 `stairClusterMeters`；“电梯和楼梯服务本楼所有楼层”规则可关，关掉时只用数据里写明的楼层（`floors` 字段）。
7. **入口**：入口点在建筑轮廓上或 `entranceBuildingMeters` 内 → 属于该建筑；自备数据的入口再放宽到 `entranceNearestMeters`，但要明显比其他楼近；接到本楼最近的通道节点，以及 `entranceOutdoorMeters` 内最近的室外路网顶点。
8. **推定入口**（开关 `syntheticEntrances`）：有轮廓或通道节点、没有入口的建筑，取轮廓离室外路最近的点（≤ `syntheticEntranceOutdoorMeters`），`synthetic: true`。
9. **室外路网**：
   - `osm-snapshot`：读 `ways.json`（库脚本的快照格式）；
   - `overpass`：按 `bounds` 下载（显式命令 `campus-map-builder fetch-osm`，结果存进用户数据目录，带 ODbL 署名；`build` 本身不联网）；
   - `geojson`：用户自己的路线，写进 `edges.geojson`（`mode: 'outdoor'`、`type: 'outdoor'` 节点），不写 `outdoor-network.json`；
   - `none`：不接室外路网。
   OSM 来源写 `outdoor-network.json` 紧凑格式（与库脚本相同）。
   没有室内通道线时，有建筑轮廓和室外路网就能构建：网络部分为空，建筑只经（推定）入口接到室外路。没有配置 `sources.footprints` 时，轮廓取自处理好的 `buildings` 图层。不能作为起终点的建筑列入报告（`building-not-routable`），一栋都不能用时算错误。
   `build` 和 `validate` 另做导航检查（`src/validate/navigability.ts`）：规划器的长途路线从离目的地最近的出口开始，60 米内要有相通的室外路，所以每个出口都靠近主路网的建筑才直接算走得通；其余建筑各向最近和最远的一栋实际规划一次，只通一头的算“只能到一部分建筑”；主路网内用固定种子抽 50 条。每条最多约 0.1 秒，所以不逐对规划。走不通只算警告（`building-cut-off`、`route-sample-failed`），因为校外建筑可能确实隔开。`compare` 不做这项检查。
10. **断开部分合并**（可关）：不同连通分量的通道节点距离 ≤ `gapCandidateMeters` 时连接。
11. **线段属性和状态**：`accessible`、`requiresCard`、`direction`、`environment`、`structure` 默认 `'unknown'`；只在配置的来源（例如非无障碍图层、关闭区域、用户字段映射）明确给出时改写，并记 `evidence`。项目规则见 §5.2，默认值就是 UMN 的设置（全部打开）；用户可以逐条关掉，关掉 `openBothWays` 时状态为 `unknown`。
12. **建筑表** `buildings.json`、**manifest**：`version = DATA_FORMAT_VERSION`、`network.name`、`thresholdsMeters`（全部实际用到的值）、`estimates`、`projectRules`（打开了哪几条，照 §5.2 的原文逐条写入，顺序与库数据相同）、`sources`（每个输入文件及其时间）、`counts`、`needsManualReview`（占位转换列表）。

经纬度换算：阈值判断用局部平面近似，`mPerDegLng = 111195 × cos(两点平均纬度)`；长度用 haversine。有单元测试在 0°、31°、45°、60° 纬度下对照 haversine。

### 5.2 `routing` 配置

```jsonc
"routing": {
  "sources": {                          // 全部可选；每项 { inputs: [{ file, where, layer, sourceName, url, title }], fields, objectId }
    "elevators": …, "accessibleElevators": …, "floorNameChanges": …, "notAccessible": …,
    "stairs": …, "entrances": …, "routeConnections": …, "footprints": …,
    "closures": …, "infoLabels": …, "wayfinding": …, "structures": …
  },
  "segments": { "fields": { "createdAt": …, "updatedAt": …, "environment": …, "siteBuildingFloor": … } },
  "outdoor": { "source": "none" | "osm-snapshot" | "overpass" | "geojson", … },
  "projectRules": {                      // 默认值 = UMN 的设置：全部 true
    "openBothWays": true, "entranceAllFloors": true, "walkFloorCodeChanges": true,
    "joinGaps": true, "verticalAllFloors": true, "syntheticEntrances": true,
    "outdoorUnrestricted": true, "unknownAccessibilityAllowed": true
  },
  "sameBuildingConnected": true,         // 默认 true（与 UMN 相同）；不是 projectRules，不写进 manifest
  "thresholdsMeters": { /* 17 个，默认值与库脚本相同 */ },
  "estimates": { "walkingMetersPerSecond": 1.2, "elevatorFixedSeconds": 45, "…": "…" }
}
```

库数据 `manifest.projectRules` 的 8 条规则每条一个开关，另加“同楼互通”开关，共 9 个。**默认值就是 UMN 的设置：9 个全部打开**，UMN 预设不需要再写规则开关。前 8 个打开时把右列原文写进 `manifest.projectRules`（与库数据逐字相同，顺序也相同）；“同楼互通”不写进 manifest，与库数据一致：

| 开关 | 打开时的效果 | 关闭时 | 写入 `projectRules` 的原文 |
|---|---|---|---|
| `openBothWays` | 所有连接 `status: open`、双向，`statusSource` 写本规则 | `status: 'unknown'`、`direction: 'unknown'`（只有来源数据明说时才写别的值） | `project rule: every connection is open in both directions (no live status is used)` |
| `entranceAllFloors` | 入口接到本楼每一层，进出都可以，不需要刷卡或开门 | 入口只接到它所在的楼层（来源数据给出楼层时），否则只接最近的一层并标 `needsManualReview`；`requiresCard: 'unknown'` | `project rule: an entrance leads to every floor of its building, in and out, with no card or door checks` |
| `walkFloorCodeChanges` | 共享端点处楼层编码变化、附近又没有转换要素时，经占位转换节点按相连处理 | 不建这类连接，只列进 `needsManualReview` | `project rule: floor-code changes are walked as connected` |
| `joinGaps` | 距离 ≤ `gapCandidateMeters` 的断开部分相连 | 不连 | `project rule: line ends closer than the gap threshold are joined` |
| `verticalAllFloors` | 电梯、楼梯接到本楼每一层最近的节点（≤ `verticalFloorLinkMeters`） | 只接数据里写明的楼层 | `project rule: elevators and stairs serve every floor of their building` |
| `syntheticEntrances` | 没有入口的建筑在轮廓离室外路最近的点建推定入口 | 不建；这些建筑不能作为室外路线的起终点 | `project rule: building without a mapped entrance, entered where its footprint is closest to an outdoor way` |
| `outdoorUnrestricted` | 室外路任何人、任何时间、双向可走（OSM 台阶仍不是无障碍） | 室外边的 `status`、`direction` 为 `unknown`，`access`/`foot` 等标签按原样记录 | `project rule: outdoor ways have no restrictions (anyone may walk them)` |
| `unknownAccessibilityAllowed` | 只写说明，**不改变数据**；网站把规划偏好 `allowUnknownAccessibility` 设为 `true` | 网站把它设为 `false` | `project rule: accessibility that is unknown counts as accessible by default (planner option allowUnknownAccessibility)` |
| `sameBuildingConnected` | 同一建筑内不连通的部分按最近点对相连（§5.1 第 5 步），跨楼层经 `same-building` 转换节点 | 不连；同一建筑内断开的部分之间规划不出路线 | **不写入**（与库数据一致；这条假设只记在相关边和节点的 `source`、`connectionMethod` 里） |

说明：

- **第 8 条不是构建规则**：它说的是库规划器的默认值（`graph.ts`、`engine.ts` 里 `allowUnknownAccessibility` 默认 `true`），构建数据时什么都不做。开关只决定 manifest 写不写这句话，以及生成的网站显式传 `true` 还是 `false`。
- **同楼互通不写进 manifest**：库脚本按这条假设添加了 `sameBuilding` 边和转换节点（来源写的是 `derived: same-building rule (project assumption, not in the official data)`），但 `projectRules` 里没有它。本项目照同样的方式处理：只记在这些边和节点上，不写进 `projectRules`。
- **实现时补充（2026-12-10）**：关闭 `walkFloorCodeChanges` 时，第 10 步“断开部分合并”也不跨楼层编码连接，只列进 `needsManualReview`。否则这两条线端会被合并规则用一个“未知”楼层转换重新连上，开关就失去作用。默认设置（全部打开）下与 UMN 完全相同。
- 8 条原文放在一个常量表里统一维护。测试检查：默认配置（也就是 UMN 的设置）输出的 `projectRules`，与已安装包的 `manifest.json` 逐字一致。

**阶段 B 增加的通用选项**（UMN 预设用它们逐条重现库的数据）：

| 选项 | 作用 | UMN 预设 |
|---|---|---|
| `projection.referenceLatitude` | 经度换算成米时用的纬度；默认 null = 两点的当地纬度（任何纬度都准确） | 44.977（库脚本的固定纬度） |
| `environmentByBuildingType` + `footprints.fields.buildingType` | 某类建筑里的线段的 `environment` | `{ "Parking Structure": "unknown" }`，类型取 `BLDG_TYPE` |
| `sources.<类型>.noteName` | 说明文字里怎么称呼这个来源 | 关闭草图 “the official web map”，无障碍电梯 “accessibility map” |
| `sources.routeConnections.idPrefix` / `note` | 这类入口点的 ID 前缀和说明 | `levelConnection` 和库的原文 |
| `sources.structures.fields.structure` | 通道类型（tunnel / skyway / ramp）；`type` 保留数据原文，用于说明 | `Connection_Type` 映射 |
| `segments.fields.siteBuildingFloor` | 线段属性里保留原始编码；字段名也写进 `environmentBasis` | `SITE_BUILDING_FLOOR` |

其他实现上的对应：网络线的来源名称共用的前缀只写一次（“UMN ArcGIS GW_ROUTE / GW_PORTION_DIFFERENT_LEVEL”）；同一处关闭画了几张草图、只有一张带文字时共用这段文字；manifest 写 `snapshotCheck`（显示数据和路线数据来自同一份快照，必然一致）。

### 5.3 校验

1. Ajv（`ajv/dist/2020.js`，`strictTuples: false`）加载包内全部 12 个 Schema，按 `manifest.files` 检查每个文件。
2. `parseRouteData(raw)` → `validateRouteData(data, { bounds, knownSegmentIds, maxSchematicLinkMeters, maxSyntheticLinkMeters })`：`bounds` 用本数据集的；`knownSegmentIds` 用本次生成的显示数据；两个 `max…` 取自配置的 `entranceOutdoorMeters` / `syntheticEntranceOutdoorMeters`。
3. 错误、警告按 `check` 分组写进同一份报告；`validate` 命令有错误时退出码 1。

### 5.4 其他文件格式

- `src/formats/` 把 Shapefile、KML/KMZ、CSV/TSV 读成 GeoJSON FeatureCollection，之后的代码不区分格式。地图数据用 `readMapFile`，对照表用 `readDataFile`（允许没有坐标）。
- 解析都是自己写的，只有投影换算用 `proj4`。它没有基准面转换表时会不加提示地按“无偏移”算，所以只放行与 WGS 84 相差约 2 米以内的基准面，或 `.prj` 自带 `TOWGS84` 的；用 pyproj 抽查过 500 多个 EPSG 投影坐标系，最大差 1.3 米。
- 没有编号的数据补一个 `row`（行号）。KML 的文件夹写进 `folder`，`splitKinds` 用它区分一个文件里的几种数据；名称认不出的面按建筑处理，与单独的文件一致；自己的文件夹名认不出时看外层的，停车场、草坪等不算建筑。
- `.zip` 里只能有一份地图数据，不解压到磁盘。没有图形的行跳过并给出警告；整层都没有图形才是错误。

## 6. 网站模板和生成器

- SvelteKit 3 + Svelte 5 + `@sveltejs/adapter-static` 4（全部预渲染）。SvelteKit 3 去掉了 `$lib`，模板用 Node 的 `imports`（`package.json` 里的 `#lib`），可以直接放到 Vercel、Netlify、GitHub Pages。SvelteKit 3 不再读 `svelte.config.js`（会报 `config_file_unsupported`），配置写在 `vite.config` 的 `sveltekit({ adapter, … })` 里，与库相同；`adapter-static` 3.x 只支持 Kit 2，要用 4.x。
- 页面：全屏地图（`CampusMap variant="fill"`）+ 侧栏：建筑搜索和列表、楼层选择、线段详情；有路线数据时多一个“路线”面板：起点、终点（输入楼名或编号选建筑 + 楼层，或点击地图选择；`places.js` 负责排序、搜索和无名楼的叫法）、“只走无障碍路线”。
- 手机（竖屏）：侧栏改成底部面板，三档高度（`sheet.js`），地图占其余部分，页面本身不滚动；规划后滚到结果。横屏和桌面仍是左右两栏。
- 地图选点：`map-picker.js` 经 `CampusMap` 的 `onMapReady` 接入，不依赖库的新版本。点在建筑轮廓内取该建筑，否则取坐标点；附近没有道路或入口时提示重选。
- 室外分步指引：`directions.js` 用路线的各小段和路网，在转弯、岔路、路名变化和较长的台阶处分步；过马路之类的短折线合并。路名来自 `build` 另写的 `data/routing/way-names.json`（不属于库的数据格式，`manifest` 不列）；没有这个文件时只是不说路名。用户自定义了 `walk-outdoors` 文字时保持一段一句。
- 没有长度的路线：不选楼层时建筑等于它的所有楼层，相邻两栋楼的最近点可能是同一点，规划结果就是 0 米。这是库的端点定义，网站不改结果，只改说法（`directions.js` 的 `pointLeg`、`shortRoute`）：概要写“两栋楼直接相连”等，步骤写“从甲楼直接进入乙楼”，并提示选楼层；长路线里没有跨楼的 0 米步骤略去。
- 定位起点：`location.js` 只在用户点按钮后取一次位置，之后与地图选点走同一流程；浏览器只在 HTTPS 或 localhost 下允许定位。
- 步行导航：`follow.js`（纯函数）把定位对到路线上，得出当前步骤、剩余距离、是否走偏；`following.svelte.js` 保存导航状态，不随路线面板关闭而结束；`FollowBar.svelte` 显示下一步。偏离判定与库的 `matchPositionToRoute` 相同（25 米加定位误差，误差最多再算 25 米），库的结果不含沿路线走了多远，所以自己计算。曾在路线上、误差 ≤ 30 米、不在室内段、连续偏离 10 秒才自动重新规划，两次至少隔 30 秒；其他情况只给按钮。误差 > 60 米时不判断。
- 路线链接：`route-link.js` 把起终点和无障碍选项写进网址 `#` 后面的部分（不发给服务器），规划后更新，打开链接时自动填表并规划。来自定位的一端不写进链接。
- 路线（阶段 B 起）：从 `umn-campus-map/routing/core` 导入，用 `loadRouteGraph({ sources })` 读本数据集的文件，网站构建产物里不带库自带的 UMN 数据（`site` 仍检查并报告）；步骤用 `directionText(labels, d)`，失败原因用 `failedRouteLines(labels, route)`，警告按 `code` 由网站自己的字典给出文字（库的 labels 不含警告）。没有路线数据时 `route.js` 换成空实现，网站不加载路线模块。
- 语言：`zh-CN`、`en` 两套，右上角切换；地图文字用 `labels`（中文以库的 `CAMPUS_MAP_LABELS_ZH_CN` 为底，用户可覆盖），网站自身文字用模板内的两套字典。
- `site.config.json`（由配置文件的 `site` 一节生成）：

```jsonc
{
  "title": { "zh-CN": "…", "en": "…" },
  "networkName": "<网络名称>",           // 默认取 network.name
  "defaultLocale": "zh-CN",
  "labels": { "zh-CN": { … }, "en": { … } },
  "theme": { "primary": "#1f5f8b", "accent": "#f2a541", "…": "…" },  // 中性默认：蓝灰 + 琥珀，不用 UMN 酒红/金色
  "tiles": { "url": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
             "attribution": "&copy; OpenStreetMap contributors", "maxNativeZoom": 19 },
  "bounds": "auto", "center": "auto", "initialZoom": 16, "minZoom": 14, "maxZoom": 22,
  "controls": { "legend": true, "zoom": true, "modeToggle": true, "modeBadge": true, "routeInstructions": true },
  "routing": true                           // 没有路线数据时自动为 false
}
```

- 默认外观可以参考 UMN 网站的布局，但默认标题是“Campus Map”、默认网络名称来自数据、没有任何 UMN 名称、标志和配色；页面底部写底图署名和数据来源（来自 manifest）。
- 生成器：`site` 命令把模板复制到 `out/site/`，写入 `site.config.json`、`static/data/display/*`、`static/data/routing/*`；加 `--build` 时在该目录里 `npm install && npm run build`，输出 `out/site/build/`。

## 7. CLI

```
campus-map-builder create <文件夹> [--name "<网络名称>"] [--no-build]
    一步完成 init、inspect --write、names --write（只有 OSM 建筑时）、build、site --build，直接调用这些命令，
    不另写处理规则；不联网抓取。文件有错或配置不完整时在 build 前停下；可重复运行，只补空缺
campus-map-builder init [dir] [--preset umn] [--name "<网络名称>"]
    生成 campus-map.config.json 骨架（有 --preset 时只写覆盖部分）
campus-map-builder inspect <file...> [--layer 图层] [--write] [--config path]
    列出字段、类型、非空比例、示例值，猜测图层和编码模式（例如 "01-165-04" 形式），
    输出映射草稿和每条的依据，并检查各图层的 buildingId 是否一致；加 --write 时把草稿写进配置
    （写到 layers.<图层>.fields，只补空缺，不覆盖已有的映射，并列出改动）。没有依据的映射留空，不猜。
    室外道路（线或 OSM 快照）和入口、电梯、楼梯的点由文件名或 OSM 字段认出，写进 routing；
    校园边界不当作建筑：看文件名，或看它的几个面是否围住其他文件里多数建筑；
    一个文件里有几种数据时，按 kind 等字段的值拆开，用 where 分别写进配置，列出没有用上的要素；
    build 还用不上的（例如没有室内通道线时的电梯）不写，说明原因，保证写完的配置能用
    提示词里的 map-fields 就是这个命令，不另设别名
campus-map-builder names [--write] [--config path]
    整理没有名称的 OSM 建筑；confirmed 的名称要有两个独立来源且互不矛盾（build 也检查），
    并可与 sources/name-lists.json 里的楼名单比对；名单带坐标时校正整体偏移后按位置配对，只给线索
campus-map-builder build [--config path] [--display-only] [--var K=V]
    显示数据 + 路线数据 + 报告；自动执行 validate
campus-map-builder validate [--config path | --data dir]
    只做 Schema + validateRouteData，也能检查别人给的现成数据集
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
    抓取配置 fetch 一节列出的数据源（联网只在这个命令里；见 §3.6）
campus-map-builder deploy <github|vercel|netlify> [--config path]
    写平台配置和 .gitignore，由平台在每次推送时运行 build 和 site --build（固定本工具的版本，不抓取、不识别新文件）；
    文件已存在时只换版本号，不是本命令写的就停下；不登录平台、不推送
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
    比对两份数据集：显示数据逐要素、路线文件逐条记录、各自的 Schema 和 validateRouteData 结果、
    两边规划的路线（固定路线文件 + 固定种子的随机建筑对）；写 comparison.md / comparison.json，有差异时退出码 1
campus-map-builder site [--config path] [--build]
    生成网站
```

退出码：0 成功；1 数据有错误；2 配置或参数错误；3 内部错误。所有命令有 `--json`（机器可读结果）和 `--lang zh-CN|en`（报告语言）。

## 8. 需要库支持的改动（清单，交给你决定，不在本项目绕过）

1. **`umn-campus-map/routing` 会把 UMN 路线数据打进别人的网站——已实测属实（2026-12-09）。**
   - 原因：`routing.js` 重新导出 `loader.js`，其中 `bundledRouteDataSources` 用 `new URL('../data/routing/…', import.meta.url)` 引用了 9 个文件。Vite 转换这个模块时就会生成这些文件，与代码用没用到无关。
   - 实测方法：系统临时目录里建一个最小的 SvelteKit 3.5 + Vite 8.4 + `adapter-static` 页面，从 Release URL 安装 0.13.0，执行 `vite build`。

     | 页面导入的内容 | 输出里的 UMN 数据文件 | `build/` 大小 |
     |---|---|---|
     | `planHybridRoute`、`DATA_FORMAT_VERSION`（来自 `umn-campus-map/routing`） | 9 个（manifest、nodes、edges、access-points、vertical-connectors、segment-attributes、route-status、outdoor-network、buildings，共约 7.3 MB） | 7.2 MB |
     | 只有 `DATA_FORMAT_VERSION`（来自 `umn-campus-map/routing`） | 9 个 | 7.1 MB |
     | 只有 `CampusMap`（来自主入口 `umn-campus-map`） | 0 个 | 341 KB |

   - **已解决（库 0.15.0 新增 `umn-campus-map/routing/core`）**：网站模板改用这个入口，构建产物里不再有这 9 个文件（UMN 网站从 15.1 MB 降到 8.4 MB）；`site` 仍检查并报告。
2. **室外路网格式只适合 OSM**：`outdoor-network.json` 要求整数 `wayId`/节点 ID，读取后 ID 固定为 `osm:…`、来源说明也是 OSM。**决定：现在不改库。** 非 OSM 的室外路写进 `edges.geojson`，真的遇到文件太大时再提。
3. **路线步骤说明只有英文**：`leg.instructions` 和警告文字是英文。**已解决（库 0.15.0：`leg.directions`、`directionText`）**：中文网站的步骤和失败原因都是中文。警告文字 labels 还不提供，网站自己按 code 写（见第 7 条）。
4. **`parseLocation` 没有导出**：**决定：不导出，本项目自己实现。** 验收的标准答案用库自带的 2.0 显示数据（其中的 `buildingId`、`floor` 本来就是库用 `parseLocation` 生成的），逐个要素比较。
5. **校验默认范围是 UMN**：**已解决（0.15.x 的错误信息提示传 `bounds`）。**
6. **数据格式 2.1.0 加入生成信息 `manifest.generator`**（阶段 B5，2026-12-10）：`{ name, version, preset }`。规范里没有之前，本项目只写进自己的 `build.json` 和报告，不写进 manifest。显示数据的生成信息放在哪里也请库决定。
7. **楼层名称和警告文字跟随 `labels`**：0.15.1 的 `floorLabel(code)` 仍只有英文（网站侧栏自己翻译）；警告没有 labels（网站自己按 code 写）。
8. **包里数据文件的换行符**：0.15.1 的 `dist/data/` 内容与 0.13.0 相同，但换行符是 CRLF；请用 `.gitattributes` 固定为 LF。影响很小（逐字节比较、哈希）。
9. **库脚本的问题**：阶段 B 用 UMN 预设逐条重现了库的数据，没有发现库脚本本身的错误。

（实现过程中再发现的问题，写成可复制的提示词，追加到项目外层文件夹的 `umn-campus-map-change-request.md`。按约定，提示词不放在项目里。）

## 9. 决定记录（2026-12-09）

### 已决定

1. **UMN 显示数据**（2026-12-10 改正）：四层都有官方原始图层（§0 第 3 条），**四层都做端到端验收**：从 `GW_FP_GROSS_AREA`、`GW_CIRCULATION_AREAS`、`GW_ROUTE`、`GW_PORTION_DIFFERENT_LEVEL` 的快照生成，与库自带的数据逐要素比较。原来的“建筑和走廊只验证编码拆分规则”的做法已经取消。
2. **UMN 路线数据的验收标准**：
   - 全部 Schema 和 `validateRouteData` 通过（使用数据自己的 `bounds`，`knownSegmentIds` 取自本次生成的显示数据）；
   - 线段集合与库数据完全一致；
   - `buildings.json` 的建筑 ID 集合与库数据完全一致；
   - `counts` 里的“节点按类型”“边按模式”与库数据相差不超过 ±5%，每一项差异都写进差异说明；
   - Keller Hall `01-165` 4 楼 → 2 楼、`02-322` → `01-165` 两条路线都能规划出来，都通过 `validatePlannedRoute`，方式和长度与库数据的结果相近；
   - 如果 `02-322` → `01-165` 的 `routeStrategy` 是 `full-external-fallback`，差异说明里要写明原因，不能只比较长度。
3. **项目规则**：拆成独立开关（§5.2），打开了哪几条就照原文写进 `manifest.projectRules`。**默认值就是 UMN 的设置（全部打开）**，用户可以逐条关掉。
4. **命令名**：只有 `inspect`，写入配置用 `inspect --write`，不设 `map-fields` 别名。
5. **发布**：阶段 3 再定。默认先和库一样只发 GitHub Release，不查 npm 上的名字。
6. **第二套数据**：不自己编虚构园区，由你之后提供。南北半球、东西经的换算，用单元测试里的手工数据覆盖。
7. **UMN 数据**：只按路径读取，不复制进本项目；找不到路径时跳过 UMN 测试，并在输出里说明。
8. **阶段顺序**：阶段 1 就做出最小的 `build`、`validate`、`site`；阶段 3 补 `init`、`inspect` 和完善；网页界面以后单独出设计。

库相关的决定见 §8。

### 拆规则时发现的两点（2026-12-09 已决定）

- **A. 第 8 条（未知的无障碍按可通行处理）**：保留开关 `unknownAccessibilityAllowed`，默认打开，无障碍未知的连接仍然可走（与库规划器的默认值一致）。它不改变数据，只控制 manifest 里的说明，以及网站传给规划器的 `allowUnknownAccessibility`。
- **B. 同楼互通**：开关 `sameBuildingConnected`，默认打开；**不写进 manifest**，与库数据一致。
- **C. 默认值**：所有规则开关的默认值都和 UMN 一样，UMN 的设置就是默认设置。

## 10. 阶段计划和验收标准

每个阶段结束都会汇报，提交前单独征求你的同意（提交信息不带任何署名）。

### 阶段 0：骨架（约半天）
- `git init -b main`、`package.json`、TS 配置、`node:test`、从 Release URL 安装 umn-campus-map 0.13.0。
- **验收**：`npm test` 通过一个冒烟测试——在 Node 里导入 `umn-campus-map/routing` 的 `DATA_FORMAT_VERSION`（= `2.0.0`）并用 Ajv 编译 12 个 Schema。

### 阶段 1：显示数据 + 只有地图的网站
- 映射表达式、配置读取和预设合并、显示数据规范化和检查、报告、`build --display-only`、`validate`、`site`。
- 单元测试：每种表达式和改写、UMN 编码的四种情况（标准码、名称兜底、`raw:` 兜底、无楼层）、每项检查各一个正例反例。
- **验收**：
  1. UMN（按 §9 决定 1）：`routes`、`different-level` 从 ArcGIS 原始图层**端到端**得到，与库数据在 `buildingId`、`floor`、`buildingName`、`featureId` 和几何上逐要素一致；`buildings`、`hallways` 只做**编码拆分规则验证**（输入是删掉中性属性后的库数据），差异说明里写明这一限制。四个文件都通过 `display-areas`/`display-lines` Schema。
  2. 第二套数据（你提供后）：通过 Schema，报告内容符合预期。
  3. UMN 和第二套数据（到了之后）生成的网站都能 `npm run build`，在浏览器里打开：地图显示、建筑列表正确、楼层切换正确、网络名称和语言切换正确、没有 UMN 名称和配色。
  4. §8 第 1 条已实测属实。库改好之前，`site` 的报告里列出多出的 UMN 文件和大小。

### 阶段 2：路线数据
- §5 的全部规则、室外路网三种来源、`fetch-osm`、路线校验、网站路线面板。
- 单元测试：每条规则用最小的手工数据（几条线、几个点）测试，包括不同纬度下的阈值。
- **验收**：
  1. UMN 和第二套数据的路线数据都通过全部 Schema 和 `validateRouteData`（自己的 `bounds`、`knownSegmentIds`）。
  2. UMN：按 §9 决定 2 的标准（含 `buildings.json` 建筑 ID 集合一致、`validatePlannedRoute`、`full-external-fallback` 原因），与库数据的差异要逐项说明；`projectRules` 应与库数据完全一致。
  3. 第二套数据：至少三条已知路线（同楼跨层、跨楼经网络、经室外路，看数据里有哪些）的规划结果符合预期；`networkNameOf` 返回这套数据自己的网络名称，步骤说明里用的也是这个名字。
  4. 浏览器里，UMN 和第二套数据的网站都能规划并画出路线。

### 阶段 3：使用方式
- `init`、`inspect`（含 `--write`）、`--json`、错误信息打磨；发布方式（默认只发 GitHub Release）在这一阶段确定；中英文文档（快速开始、配置参考、规则说明、部署到 Vercel 的步骤）。
- **验收**：在一个空目录里按文档从零走完第二套数据：`init` → `inspect` → 写配置 → `build` → `site --build` → 本地预览；部署步骤写清（是否实际部署到 Vercel 由你决定）。
- 网页界面（上传、映射、预览、下载）等 CLI 稳定后单独出设计再确认。
- **完成情况（2026-12-23）**：`init`、`inspect`、中英双语的错误信息（`--json` 时也输出错误对象）、四篇中英文文档都已完成；用 ZJUT 屏峰校区的建筑轮廓从空目录走完 `init` → `inspect --write` → `build` → `validate` → `site --build` → 浏览器预览。
- **还没完成**：第二套数据的路线验收（缺室内通道线）。
- **发布方式（已决定）**：编译后把 tgz 附在 GitHub Release，不发 npm（`private: true`）。Node 不对 `node_modules` 里的 `.ts` 做类型剥离，所以 `npm run build` 先把 `src/` 编译到 `dist/`（目录结构相同，相对路径不变），`prepare` 在安装和打包时自动运行。

### 阶段 B：抓取 UMN 数据并完整重现库自带的数据（2026-12-10 完成）

目标：umn-campus-map 附带的 UMN 数据可以由 builder 用 UMN 预设从官方服务抓取、处理得到。本阶段只在 builder 里做，替换库里的数据是之后的阶段。

- **B1 升级库**：0.15.1；网站改用 `routing/core`，步骤和失败原因用 `labels` 生成。
- **B2 抓取**：`fetch` 命令和三种适配器（§3.6）；UMN 预设列出库脚本的 17 个 ArcGIS 图层、网页地图的关闭草图和 OSM 范围（共 19 个数据源）；路径变量 `UMN_SOURCES`。
- **B3 显示数据**：`compare` 命令；四层端到端，与库逐要素一致。
- **B4 路线数据**：§5.2 的阶段 B 选项；离线（库的 `data/sources`）结果每条记录与库一致，固定路线和 50 对随机建筑的规划完全相同。
- **B5 生成信息**：写进 `build.json` 和报告（输入文件的 SHA-256 在 `input.hashes`）；`manifest.generator` 请库在 2.1.0 加入（§8 第 6 条）。
- **验收和报告**：`tests/e2e/umn-display.test.ts`、`umn-routing.test.ts`（离线，需要 `UMN_CAMPUS_MAP_REPO`）、`umn-live.test.ts`（在线，需要 `CMB_LIVE_FETCH=1`）。比对报告用 `compare --out` 重新生成。

