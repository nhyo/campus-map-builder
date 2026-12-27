# 配置参考

**简体中文** | [English](../en-US/configuration.md)

配置文件是 `campus-map.config.json`。`init` 写入的 `$schema` 让编辑器能补全和检查。不认识的键会报错，并提示最接近的写法。

## 完整例子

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

相对路径从配置文件所在的文件夹算起。

## 最外层的键

| 键 | 默认 | 说明 |
|---|---|---|
| `$schema` | — | 供编辑器使用 |
| `preset` | 无 | 内置预设，例如 `"umn"`。本文件盖在预设之上：对象逐键合并，数组整个替换 |
| `vars` | `{}` | 文件路径里 `${NAME}` 的值；`--var NAME=value` 优先 |
| `network.name` | 必填 | 网络名称，出现在路线步骤里 |
| `inputs` | 必填 | 每个图层的输入文件，至少有 `buildings` 或 `routes` |
| `fields` | — | 所有图层共用的映射 |
| `layers.<图层>.fields` | — | 单个图层的映射，优先于 `fields` |
| `floors` | — | 楼层名称和顺序 |
| `lookups` | — | 映射里用到的对照表 |
| `bounds` | `"auto"` | 坐标范围 `{ south, west, north, east }`；`"auto"` 是数据范围外扩 |
| `boundsMarginMeters` | 300 | `"auto"` 外扩的米数 |
| `keepSourceProperties` | `true` | 在输出里保留原始字段 |
| `normalize.dropDuplicatePoints` | `true` | 删除连续重复的坐标点 |
| `normalize.fixAxisOrder` | `false` | 整层坐标写反时自动交换 |
| `routing` | 无 | 有这一节才生成路线数据，`{}` 表示全用默认值 |
| `fetch` | 无 | `fetch` 命令要下载的数据源 |
| `site` | — | 网站的标题、外观和地图选项 |
| `output.dir` | `"out"` | 输出目录 |

## 输入文件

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

`where` 只保留字段等于给定值的要素，数组表示其中任意一个。`layer`、`sourceName`、`url`、`title` 是可选的来源信息，会写进路线数据。

### 高德、腾讯、百度的坐标

国内地图服务的坐标是偏移过的，看起来像普通经纬度，叠到地图上会差几百米到一公里多。给这样的文件写上 `crs`，构建时会转换成 WGS 84：

```json
{
  "inputs": {
    "buildings": [{ "file": "raw/areas.geojson", "crs": "BD-09" }]
  }
}
```

- `GCJ-02`：高德、腾讯。`BD-09`：百度。不写表示文件已经是 WGS 84。
- 每个文件单独设置，`routing.sources` 的输入和 `routing.outdoor`（`geojson`）也能用。`bounds` 等配置里的坐标始终是 WGS 84。
- 文件本身看不出用的是哪种。拿不准时先不写，生成网站后和底图比较：偏几百米多半是 GCJ-02，偏一公里左右多半是 BD-09。改好后再核对一次。
- 公开的偏移公式是近似的，适合在地图上显示和做校园路线，不适合测绘。百度的米制坐标（BD-09MC）要先换成经纬度。

## 映射

| 目标 | 要求 | 说明 |
|---|---|---|
| `buildingId` | 必填 | 建筑编号，各图层必须一致 |
| `floor` | 必填 | 楼层编码；没有楼层的数据写 `{ "const": "unspecified" }` |
| `featureId` | 线图层必填 | 本层唯一的线编号 |
| `buildingName` | 可选 | 建筑名称 |
| `floorName`、`floorOrder` | 可选 | 楼层名称和排序，也可以用 `floors` 统一写 |

值可以是字段名，也可以是表达式，`null` 表示不用。表达式按下表的顺序求值，`field`、`const`、`firstOf`、`generate` 必须写且只能写一个：

| 键 | 作用 | 例 |
|---|---|---|
| `field` | 读取字段，支持 `a.b` | `{ "field": "BLDG" }` |
| `const` | 固定值 | `{ "const": "1" }` |
| `firstOf` | 取第一个非空结果 | `{ "firstOf": ["name:zh", "name"] }` |
| `generate` | 由几何生成编号 | `{ "generate": "geometry-hash" }` |
| `transform` | 依次改写：`trim`、`upper`、`lower`、`collapseSpaces`、`padStart`、`replace`、`toNumber`、`toString` | `["trim", { "padStart": [3, "0"] }]` |
| `match`、`value` | 正则匹配，用 `$1`、`$2` 组合；不匹配时结果为空 | 见下 |
| `map` | 值对照表，`"*"` 是其他值 | `{ "G": "1", "*": "2" }` |
| `lookup` | 在 `lookups` 的表里查 | `"names"` |
| `prefix`、`suffix` | 非空时加前后缀 | `"B-"` |
| `default` | 结果为空时的值 | `"unspecified"` |

从 `01-165-04` 这样的编码里取出建筑 `01-165` 和楼层 `4`：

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

## 楼层名称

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

`default.name` 里 `{code}` 是楼层编码，`{n}` 是去掉前导零的数字。`numericOnly` 为 `true` 时只用于数字楼层。查找顺序是 `byBuilding`、`codes`、`default`。

## 对照表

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

`file` 可以是数组、GeoJSON 或对象。前两种要用 `key` 指定键字段，`value` 指定取哪个字段。

## 路线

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

- `sources` 每一种都是可选的：`elevators`、`accessibleElevators`、`floorNameChanges`、`notAccessible`、`stairs`、`entrances`、`routeConnections`、`footprints`、`closures`、`infoLabels`、`wayfinding`、`structures`。数据越多，规则需要猜的越少。
- `sources.<类型>.objectId` 指定要素编号，默认用 `OBJECTID`，没有时用在文件中的位置。
- `outdoor.source`：`none`、`osm-snapshot`（`fetch` 写出的 OSM 快照）或 `geojson`（自己的线，交点处要共用坐标）。
- `segments.fields` 读取线要素的 `createdAt`、`updatedAt`、`environment`、`siteBuildingFloor`。
- `environmentByBuildingType` 按建筑类型设定线段的环境。
- `projection.referenceLatitude` 固定经度换算用的纬度，默认按当地纬度，一般不用设。
- `manifest` 写入来源名称、覆盖范围和数据过期提示。
- `projectRules`、`sameBuildingConnected`、`snapEndpointsMeters`、`thresholdsMeters`、`estimates` 见[规则说明](rules.md)。

各来源可以映射的字段：

| 来源 | 必填 | 可选 |
|---|---|---|
| `elevators` | `buildingId`、`floor` | `updatedAt` |
| `accessibleElevators` | — | `device`、`site`、`updatedAt` |
| `floorNameChanges` | — | `name`、`updatedAt` |
| `notAccessible` | — | `updatedAt` |
| `stairs` | `buildingId`、`floor` | `updatedAt` |
| `entrances` | — | `accessible`、`poweredDoor`、`interiorConnection`、`name`、`site`、`updatedAt` |
| `routeConnections` | — | `name`、`level`、`updatedAt` |
| `footprints` | `buildingId` | `buildingName`、`buildingType`、`updatedAt` |
| `closures` | — | `label`、`text` |
| `infoLabels` | `text` | — |
| `wayfinding` | — | `name`、`description`、`updatedAt` |
| `structures` | `type` | `structure` |

## 抓取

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

三类数据源都是可选的：`arcgis`（FeatureServer 图层）、`webMapSketches`（ArcGIS 网页地图里的手绘图层）和 `overpass`（OpenStreetMap 道路、入口和建筑轮廓）。结果默认写进 `sources/`。先用 `fetch --dry-run` 核对。

`overpass` 的主要选项：

| 选项 | 说明 |
|---|---|
| `area` | 范围，三选一：`{ "osm": "way/123" }` 或 `{ "osm": "relation/123" }`（校区在 OSM 里的边界）、`{ "bbox": [南, 西, 北, 东] }`、`{ "polygon": [[纬度, 经度], …] }` |
| `buildings` | `true` 时把建筑轮廓写进 `osm/buildings.geojson`；用 `{ "path": "…" }` 换位置 |
| `places` | `true` 时把有名称的园区、机构等写进 `osm/places.geojson`，供 `names` 命令使用；用 `{ "path": "…" }` 换位置 |
| `path` | 道路和入口快照的位置，默认 `osm/ways.json` |

- 查校区编号：在 [openstreetmap.org](https://www.openstreetmap.org/) 搜学校，打开校区边界，网址末尾就是 `way/数字` 或 `relation/数字`。
- 建筑保留 OSM 的全部标签，另加唯一的 `osmId`。一半以上的轮廓点在范围内才收录。轮廓不闭合的建筑不收录，编号列在文件的 `source.skipped`。
- 只要建筑时用 `fetch --only osm-buildings`。
- OSM 数据按 ODbL 发布，公开时必须署名“© OpenStreetMap contributors”。

### 没有名称的建筑

`campus-map-builder names` 把 OSM 里没有名称的建筑分类，`--write` 写出两个文件并接进配置：

- `sources/names.json`：对照表。补充的名称优先于数据里的名称，`partOf` 把轮廓归并到所属的楼。
- `sources/names-pending.json`：待核对清单，按面积从大到小排列，附位置和线索。

| `status` | 含义 |
|---|---|
| `confirmed` | 人工查实。自己添加，要写 `evidence` 和 `source` |
| `checked` | 查过但没有找到名称，例如官方地图也没有标注。自己添加，在 `evidence` 里写明查了什么 |
| `part` | 八成以上在另一栋有名称的楼里，归并过去 |
| `function` | 只标用途，例如“自行车棚” |
| `address` | OSM 地址里有楼名，或同时有园区和楼栋号，例如“东中区24栋”。只有街道门牌的不用 |
| `occupant` | 楼内唯一有名称的地点是一家机构，用它的名称 |
| `area` | 只知道在哪个园区，标成“……内建筑（名称待补）” |
| `qualified` | 与别的园区的楼重名，加上了所在园区。都在同一园区的不改，只提示重名 |

查实一栋后，在 `names.json` 里加一行：

```text
[
  {
    "osmId": "way/123",
    "status": "confirmed",
    "name": "科学楼",
    "evidence": "官方地图标注，东侧和北侧的邻楼一致",
    "source": "https://www.example.edu/map"
  }
]
```

再次运行 `names --write` 会保留 `confirmed` 和 `checked`，其余重新计算。标注的语言跟随 `--lang`。

## 网站

| 键 | 默认 | 说明 |
|---|---|---|
| `title` | `校园地图` / `Campus Map` | 字符串，或 `{ "zh-CN": …, "en": … }` |
| `networkName` | `network.name` | 网站上显示的网络名称 |
| `defaultLocale` | `"zh-CN"` | 初始语言，`zh-CN` 或 `en` |
| `labels` | — | 按语言覆盖地图文字 |
| `theme` | 蓝灰配琥珀 | 颜色：`primary`、`onPrimary`、`accent`、`buildingOutline`、`hallwayFill`、`hallwayOutline`、`routeModes` |
| `tiles` | OpenStreetMap | `url`、`attribution`、`maxNativeZoom` |
| `bounds` | `"auto"` | 地图可移动的范围，`null` 表示不限 |
| `center` | `"auto"` | `[纬度, 经度]` |
| `initialZoom`、`minZoom`、`maxZoom` | 16、14、22 | 缩放级别 |
| `controls` | 全部 `true` | `legend`、`zoom`、`modeToggle`、`modeBadge` |
| `startInNetworkMode` | `true` | 打开时显示网络图层 |
| `libraryVersion` | 构建时的版本 | 网站安装的 umn-campus-map 版本 |
