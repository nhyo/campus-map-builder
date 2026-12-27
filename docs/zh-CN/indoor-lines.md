# 画室内通道线

**简体中文** | [English](../en-US/indoor-lines.md)

室内导航需要室内通道线（只在室外走的路线不需要，见[快速开始](quick-start.md)）。多数学校没有公开这种数据，要自己画。先画一两栋相连的楼，跑通后再扩大。

开始前先按[快速开始](quick-start.md)做出只有建筑的地图，画线时要用它的建筑轮廓和建筑编号。

## 1. 准备底图

- **平面图**：各层平面图或疏散图。先确认你有权使用，受限的图纸不要公开。
- **没有平面图**：实地走一遍，记下走廊走向、连廊所在楼层、楼梯和电梯的位置。
- **坐标**：以建筑轮廓为准对齐。高德、百度等国内地图的坐标有几十到几百米的偏移，不要照着它们描。

| 工具 | 适合 |
|---|---|
| [QGIS](https://qgis.org/) | 有平面图。用“地理配准”把图片对到轮廓上，再打开“捕捉”（顶点）画线 |
| [geojson.io](https://geojson.io/) | 没有平面图、线不多。先打开建筑轮廓文件，再照着画 |

## 2. 要画什么

全部画在一个文件里，用 `kind` 区分：

| `kind` | 几何 | 画法 | 属性 |
|---|---|---|---|
| `hallway` | 线 | 沿走廊中线，每层分别画 | `building`、`floor` |
| `elevator` | 点 | 电梯停靠的每一层各一个点，位置相同，离通道线 3 米以内 | `building`、`floor` |
| `stairs` | 点 | 每部楼梯在任意一层画一个点，离通道线 10 米以内 | `building`、`floor` |

- `building`：与建筑轮廓的编号完全一致。来自 OpenStreetMap 的轮廓用 `osmId`，例如 `way/123`。
- `floor`：照楼里的标牌写，例如 `1`、`2`、`B1`。两栋楼的层号可以不同。
- 只画走廊、连廊和大厅里能走的线，不用画房间。
- 知道门的位置时，可以加 `kind` 为 `entrance` 的点。
- 室外道路可以画在同一个文件里，`kind` 写 `path`。已有室外道路文件时不要重复画：室外道路只能有一个来源。

## 3. 接头怎么画

**只有线的端点能接上别的线。** 画错不会报错：`build` 会自己补一段连接，路线看起来能走，位置和距离却是错的。

| 情况 | 正确画法 | 画错的结果 |
|---|---|---|
| 走廊分岔、十字路口 | 在路口把每条线断开，所有端点落在同一点 | 线只是交叉或搭在中间，不算相通；同一栋楼会改从最近的端点补接 |
| 连廊、地下通道 | 单独一条线，归到两栋楼中的一栋，两端落在两边走廊的端点上 | 归成单独的编号，会多出一栋可选的“建筑” |
| 连廊两端层号不同 | 照实写各自的层号，端点仍然重合 | 改成一样的层号，会接到错误的楼层 |
| 连廊口上下几层的走廊重合 | 只让相通的那一层与连廊端点重合，其他楼层的端点退开 1 米左右 | 端点重合的每一层都会与连廊直接相通 |
| 上下楼 | 画电梯和楼梯的点 | 不画时，会在两层最近的端点处假定能换层 |
| 各层走廊形状相同 | 可以整层复制，再改 `floor` | 忘了改 `floor`，会报 `featureId` 重复 |

工具不能捕捉顶点时，端点很难完全重合。在 `routing` 里设 `"snapEndpointsMeters": 1`，同一层相距 1 米以内的端点会自动接上。

## 4. 写进配置

导出 WGS 84（EPSG:4326）的 GeoJSON（Shapefile 和 KML 也可以），存为校园文件夹里的 `raw/indoor.geojson`，在它的上一级运行：

```powershell
campus-map-builder create my-campus
```

`create` 按 `kind` 把文件拆开，分别写进配置，再生成数据和网站。认不出的值和没有填 `kind` 的要素会列出来。只想写配置时，在校园文件夹里运行：

```powershell
campus-map-builder inspect raw/buildings.geojson raw/indoor.geojson --write
```

写出来的是下面这几节，需要时可以手工修改：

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

没有画电梯或楼梯时，删掉对应的一节。

## 5. 检查

```powershell
campus-map-builder build
campus-map-builder validate
campus-map-builder site --build
```

1. 看 `out/report.md`：建筑编号对不上时，会提示各图层没有共同的编号。
2. 在网站上规划三条你走过的路线，至少一条经过连廊、一条要换层，对照距离和经过的地方。
3. 路线出现穿墙的直线，或者绕远，多半是那里的接头没有断开或没有重合。
4. 看 `out/data/routing/manifest.json` 里的 `needsManualReview`：层号不同的连廊会列在这里。连廊的每一端最多一条，核对两边的楼层是否真的相通。

都对了再画下一栋。各条连接规则和开关见[路线规则](rules.md)。
