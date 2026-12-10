# UMN 数据集比对报告（阶段 B）

比对日期：2026-12-10。参照：已安装的 umn-campus-map 0.15.1 包里的 `dist/data/gopher-way/*`（显示数据）和 `dist/data/routing/*`（路线数据）。0.15.1 的这些文件与 0.13.0 内容相同，只是换行符变成了 CRLF，所以比对按 JSON 内容进行，不按字节。

比较了两份输入：

- **离线**：umn-campus-map 仓库现有的快照 `data/sources/`（ArcGIS 2026-12-03 抓取，`GW_FP_GROSS_AREA`、`GW_CIRCULATION_AREAS` 两层 12-10 补抓；OSM 基准时间 2026-12-03）。这是库自带的数据当初所用的输入。
- **在线**：`campus-map-builder fetch` 在 2026-12-10 从官方服务重新抓取的全部 19 个数据源（17 个 ArcGIS 图层、网页地图里的关闭草图、OSM），写在系统临时目录，未保存。

复现方法：

```sh
campus-map-builder fetch                       # 配置：{ "preset": "umn", "vars": { "UMN_SOURCES": "sources" } }
campus-map-builder build
campus-map-builder compare out node_modules/umn-campus-map/dist/data --routes tests/e2e/umn-routes.json --sample 50
```

自动化测试：`tests/e2e/umn-display.test.ts`、`tests/e2e/umn-routing.test.ts`（离线，需要 `UMN_CAMPUS_MAP_REPO`），`tests/e2e/umn-live.test.ts`（在线，需要 `CMB_LIVE_FETCH=1`）。

## 1. 显示数据

四个文件都从官方原始图层**端到端**生成，与库自带的文件逐要素比较 `buildingId`、`floor`、`buildingName`、`featureId` 和几何。

| 库里的文件 | 官方图层 | 要素数 | 离线 | 在线 |
|---|---|---|---|---|
| buildings.geojson | GW_FP_GROSS_AREA/FeatureServer/8 | 89 | 全部相同 | 全部相同 |
| hallways.geojson | GW_CIRCULATION_AREAS/FeatureServer/7 | 845 | 全部相同 | 全部相同 |
| routes.geojson | GW_ROUTE/FeatureServer/4 | 121 | 全部相同 | 全部相同 |
| different-level.geojson | GW_PORTION_DIFFERENT_LEVEL/FeatureServer/3 | 27 | 全部相同 | 全部相同 |

显示数据**没有差异**。之前设计稿写的“没有分楼层的原始图层、建筑和走廊只能验证编码规则”是错的，已改正。

## 2. 路线数据

### 2.1 离线（库现有的快照）

| 项目 | 结果 |
|---|---|
| 各类数量（节点按类型、边按模式、垂直连接、入口点、建筑、室外路网等） | 全部相同：节点 1268，边 1737，垂直连接 401，入口点 626，可作起终点的建筑 304，室外节点 29490、室外边 43528 |
| 8 个文件的 ID 集合 | 全部相同 |
| 8 个文件的每一条记录（生成时间除外） | 全部相同 |
| Schema 和 `validateRouteData` | 两边都是 0 个错误、1 条警告（8 个占位楼层转换需要人工确认） |
| manifest | 只差 `snapshotCheck.bundledSnapshot`：库写的是它自己的路径 `src/lib/data/gopher-way/…`，builder 写 `data/display/…` |
| 路线规划：9 条固定路线 + 50 对随机建筑 | 59 条的状态、策略、距离、楼层顺序、各段模式、失败原因完全相同，全部通过 `validatePlannedRoute` |

说明：库现有的建筑轮廓快照只抓了 `OBJECTID,SITE_BUILDING,BLDG_NAME_LABEL` 三个字段，没有建筑类型（库从自己的 building-info 表读类型）。离线测试从已安装包的 `umn-campus-map/building-info` 给临时副本补上 `BLDG_TYPE`；不补时，9 条停车楼里的线段 `environment` 会是 `indoor` 而不是 `unknown`。在线抓取时 builder 直接多取 `BLDG_TYPE` 字段，不需要补。

固定路线（`tests/e2e/umn-routes.json`）：

| 路线 | 结果（两边相同） |
|---|---|
| Keller Hall 4 楼 → 2 楼 | gopher-way-only，约 18 米，一段电梯 |
| The Barn（01-050）→ Centennial Hall（01-068） | gopher-way-with-outdoor-connector，约 988 米 |
| Coffey Hall（St. Paul）→ Keller Hall，默认设置 | no-route，原因 `full-fallback-not-allowed` |
| Coffey Hall（St. Paul）→ Keller Hall，允许全程室外 | full-external-fallback，4826 米 |
| Borlaug Hall（St. Paul）→ Coffman Union，允许全程室外 | full-external-fallback |
| Keller Hall 4 楼 → Walter Library，无障碍 | 两边相同 |
| 同上，只用确认无障碍的连接（`allowUnknownAccessibility: false`） | 两边相同 |
| Coffman Union → Mayo，无障碍 | 两边相同 |
| Coffman Union → Mayo，避开楼梯和换层 | 两边相同 |

`02-322 → 01-165` 为什么是 `full-external-fallback`：Coffey Hall 在 St. Paul 校区，离 Keller Hall 约 5 公里，两地之间没有 Gopher Way，也没有短的室外连接段（单段室外步行默认不超过 350 米）。默认设置下规划器返回 no-route；只有允许全程室外路线时才给出结果。

### 2.2 在线（2026-12-10 重新抓取）

| 项目 | 结果 |
|---|---|
| 节点、边、垂直连接、入口点、线段属性、状态的数量 | 相同 |
| 线段属性（148 条）、垂直连接（401）、入口点（626）、状态（1175） | 每条记录都相同（停车楼也相同，因为抓取时取了 `BLDG_TYPE`） |
| 节点、边 | 各有 1 条只在一边（见下表第 2 行）；167 个 OSM 入口节点的 `sourceUpdatedAt` 不同 |
| 建筑表 | 304 栋相同；01-229 的入口节点不同 |
| 室外路网 | 43541 条边对 43528：74 条内容不同、31 条只在 builder、18 条只在库 |
| 路线规划（9 条固定 + 50 对随机） | 58 条相同，1 条不同（见下表第 4 行） |

为了确认差异的来源，用新抓取的 ArcGIS 数据加上库旧的 OSM 快照再生成一次：8 个文件的每一条记录都与库相同，59 条路线全部相同，manifest 只差抓取时间、建筑轮廓图层的编辑时间和 `snapshotCheck` 路径。所以在线的全部差异都来自数据源的更新：

| # | 差异 | 归类 | 原因 |
|---|---|---|---|
| 1 | 167 个 OSM 入口节点的 `sourceUpdatedAt`、manifest 的 `outdoorSource`（`osmBase`、`retrievedAt`） | 数据源更新 | OSM 基准时间从 2026-12-03 变为 2026-12-10 |
| 2 | 01-229 多了 OSM 入口节点 `entrance:osm:1706592143`，少了推定入口 `entrance:building:01-229`（以及各自的室外连接边） | 数据源更新 | OSM 新增 `entrance=main` 节点 1706592143；这栋楼有了标出的入口，就不再需要推定入口 |
| 3 | 室外路网 74 条边内容不同、31 条只在 builder、18 条只在库；OSM 道路 16692 → 16694 条 | 数据源更新 | OSM 的编辑，例如人行道 way 431328205 被删除 |
| 4 | 随机路线 01-180 → 02-376：builder 的结果是 provider-error（本地 OSM 路网不连通），库是 full-external-fallback 4310 米 | 数据源更新 | 同上：OSM 编辑后，这两点之间的室外路网断开。用旧 OSM 快照时结果与库相同 |
| 5 | manifest 的 `sourceRetrievedAt`、`sources[].retrievedAt` | 数据源更新 | 抓取时间不同 |
| 6 | manifest 的 `sourceUpdatedAt`、`sources` 里建筑轮廓图层的 `dataLastEditDate`（2026-12-02 → 2026-12-09） | 数据源更新 | 官方图层的编辑时间变了；所取字段的内容（几何、`SITE_BUILDING`、`BLDG_NAME_LABEL`）没有变化 |
| 7 | manifest 的 `snapshotCheck.bundledSnapshot` | 路径不同（不是错误） | 库写自己的路径，builder 写 `data/display/…` |

**builder 的问题**：比对过程中发现并已修好（都在阶段 B 的提交里）：来源说明的写法、要素没有编辑时间时取图层的编辑时间、经纬度换算的纬度（新增 `projection.referenceLatitude`）、停车楼的 `environment`（新增 `environmentByBuildingType`）、几处说明文字（新增 `noteName`、`idPrefix`、`note`、`structure`）、同一处关闭的多张草图共用文字、`snapshotCheck`。修好之后离线没有剩余差异。

**库原有脚本的问题**：没有发现。

## 3. 需要库支持的改动

见设计稿 §8 第 6–8 条，可复制的提示词在项目外层文件夹的 `umn-campus-map-change-request.md`：`manifest.generator`（数据格式 2.1.0）、楼层名称和警告文字跟随 `labels`、包里数据文件的换行符。
