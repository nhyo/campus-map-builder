# UMN 数据集与 umn-campus-map 自带数据的差异说明

对照对象：已安装的 umn-campus-map 0.13.0 包里的 `dist/data/gopher-way/*`（显示数据）和 `dist/data/routing/*`（路线数据）。
本项目的输入：umn-campus-map 仓库的 `data/sources/arcgis/*.geojson`、`data/sources/osm/ways.json`，以及 `umn` 预设。UMN 数据只按路径读取，不复制进本项目。

验收测试：`tests/e2e/umn-display.test.ts`、`tests/e2e/umn-routing.test.ts`，需要设置 `UMN_CAMPUS_MAP_REPO`。

## 1. 显示数据

| 图层 | 验收方式 | 结果 |
|---|---|---|
| `routes` | **端到端**：从 ArcGIS `GW_ROUTE` 转换 | 121 个要素的 `buildingId`、`floor`、`buildingName`、`featureId` 和几何与库数据完全一致 |
| `different-level` | **端到端**：从 ArcGIS `GW_PORTION_DIFFERENT_LEVEL` 转换 | 27 个要素完全一致 |
| `buildings` | **只验证编码拆分规则** | 89 个要素的四个中性属性一致 |
| `hallways` | **只验证编码拆分规则** | 845 个要素的四个中性属性一致 |

**限制**：ArcGIS 服务没有按楼层划分的建筑轮廓和走廊面。`buildings`、`hallways` 的输入是库自带的文件去掉 `buildingId`、`floor`、`buildingName`、`featureId` 后的版本。这只能说明预设拆分 `SITE_BUILDING_FLOOR` 的规则与库一致，**不能说明这两层可以从原始数据得到**，因此不称为端到端验收。这两层最早来自 GopherGo 课程项目，本项目不使用那个项目。

## 2. 路线数据

### 验收结果

| 标准 | 结果 |
|---|---|
| 全部 Schema、`validateRouteData`（本数据集自己的 bounds、本次生成的线段 ID） | 通过；只有 1 条警告：8 个占位楼层转换需要人工确认，与库数据相同 |
| 线段集合 | 148 个，与库数据完全一致 |
| `buildings.json` 的建筑 ID 集合 | 304 个，完全一致 |
| 节点按类型、边按模式的数量（允许 ±5%） | **全部相同**：节点 1268（junction 328、endpoint 22、elevator 223、floor-transition 48、wayfinding 3、stairs 51、entrance 593），边 1737（network 211、elevator 332、building-connection 46、floor-transition 84、hallway 12、stairs 69、outdoor-connection 593、entrance-connection 390） |
| `manifest.projectRules` | 8 条，逐字相同，顺序相同 |
| Keller Hall `01-165` 4 楼 → 2 楼 | 两份数据都是 `gopher-way-only`，约 18 米，一段电梯；都通过 `validatePlannedRoute` |
| `02-322` → `01-165` | 两份数据都是 `full-external-fallback`，4826 米，一段室外步行；都通过 `validatePlannedRoute` |

**`02-322` → `01-165` 为什么是 `full-external-fallback`**：`02-322`（Coffey Hall）在圣保罗校区，离明尼阿波利斯东岸的 Keller Hall 约 5 公里。两地之间没有 Gopher Way，也没有短的室外连接段（单段室外步行默认不超过 350 米）。默认设置下规划器返回 `no-route`，原因是“不允许全程室外路线（allowFullExternalFallback: false）”；只有传入 `allowFullExternalFallback: true` 才会给出全程室外路线。测试同时检查了这两种结果。

另外，节点、边、垂直连接、建筑表、线段属性的 ID 集合也与库数据完全一致；阈值、估算值、需要人工确认的清单、`outdoor-network.json` 的全部边都完全相同。

### 逐条记录的差异

以下是按记录比较后仍然不同的地方，都不影响上面的验收标准：

1. **来源说明不完整**：库数据从 ArcGIS 的 `index.json` 读取每层的更新时间（`sourceUpdatedAt`）和来源时间（`sourceRetrievedAt`），并写入 `manifest.snapshotCheck`（自带快照与官方图层的对照）。本项目不读这个 UMN 专用的索引文件：各层的 URL 和标题写在预设里，更新时间只取自要素自己的编辑时间字段（例如 `EditDate`、`LAST_EDITED_DATE`）。因此部分记录没有 `sourceUpdatedAt`，manifest 里没有 `snapshotCheck`。
2. **坐标最后一两位小数**：库脚本按固定纬度 44.977° 把经度换算成米；本项目按两点的平均纬度换算，这样在任何纬度都准确。结果是电梯投影点的坐标在第 10 位小数上有差异（2 个节点），12 条电梯边的距离说明相差 0.01 米（例如 2.37 米和 2.38 米），9 条边的估算时间相差 0.1 秒。
3. **停车楼的 `environment`**：库数据把停车楼（9 条线段）标为 `unknown`，依据是库内部的建筑信息表 `building-info`。这张表不是数据文件，本项目读不到，所以这 9 条线段是默认值 `indoor`。如果其他数据集需要，可以用 `routing.segments.fields.environment` 从源数据映射。
4. **少量说明文字**：通道类型说明用的是映射后的值（`tunnel`）而不是 ArcGIS 原文（“Accessible Pedestrian Tunnel”）；关闭区域说明里少了“on the official web map”几个词；无楼层记录的无障碍电梯写的是“the source layer does not record floors”。
5. **楼层连接点的 ID 前缀**：库数据是 `levelConnection:GOPHER_WAY_LEVEL_CONNECTIONS:<id>`，本项目是通用的 `connection:GOPHER_WAY_LEVEL_CONNECTIONS:<id>`（共 162 个入口点）。这些 ID 没有被其他记录引用。

## 3. 本项目新增、库脚本没有的部分

- 8 条项目规则各有一个开关，另有“同楼互通”开关；默认值就是 UMN 的设置（全部打开）。
- `snapEndpointsMeters`：把距离很近的线端连起来，默认关闭（与 UMN 一致）。
- 关闭 `walkFloorCodeChanges` 时，“断开部分合并”也不会跨楼层编码连接（否则这条规则会被绕过）。
- 室外路网除了 OSM 快照，也可以用自己的 GeoJSON 线（写进 `edges.geojson`）。
