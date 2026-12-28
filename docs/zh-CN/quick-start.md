# 快速开始

**简体中文** | [English](../en-US/quick-start.md)

从一份建筑轮廓（GeoJSON、Shapefile 或 KML）开始，做出一个可以部署的校园地图网站。

## 1. 安装

需要 Node.js 24 或更高版本。

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.16.1/campus-map-builder-0.16.1.tgz
```

之后可以在任何文件夹里使用 `campus-map-builder` 命令。各版本见 [Releases](https://github.com/nhyo/campus-map-builder/releases)。

要修改代码时，从源码安装：

```powershell
git clone https://github.com/nhyo/campus-map-builder.git
cd campus-map-builder
npm install
npm link
```

`npm link` 把命令指向这份代码编译出的 `dist/`，改过代码后运行 `npm run build` 更新。`npm run cli -- <命令>` 直接运行 `src/`，不用编译。

## 2. 准备数据

| 图层 | 内容 | 几何 |
|---|---|---|
| `buildings` | 建筑或楼层轮廓 | 面 |
| `hallways` | 走廊区域 | 面 |
| `routes` | 室内通道线（同一层） | 线 |
| `differentLevel` | 换层的通道线 | 线 |

至少要有 `buildings` 或 `routes`。可以直接使用这些格式：

| 格式 | 说明 |
|---|---|
| GeoJSON | FeatureCollection，坐标为 WGS 84 `[经度, 纬度]` |
| Shapefile | `.shp`、`.dbf`、`.prj` 要放在一起，配置里写 `.shp`。UTM、CGCS2000、Web 墨卡托等坐标自动换算；北京 54、西安 80 要先用 QGIS 转换。打成 `.zip` 的不用解压，一个压缩包装一份数据 |
| KML、KMZ | Google 地球、Google 我的地图等导出的文件。一个文件里有几种数据时，按文件夹（图层）区分，文件夹名写明“道路”“入口”等。停车场、草坪等面不当作建筑；只标了点位的建筑没有轮廓，要另外抓取（见下文） |
| CSV、TSV | 有经度和纬度两列的点（如入口），或带 WKT 列的线和面。Excel 表格先另存为 CSV |

其他格式先用 QGIS 或 `ogr2ogr -t_srs EPSG:4326 out.geojson 文件` 转换，细节见[配置参考](configuration.md#文件格式)。高德、腾讯、百度的坐标不用自己转换，见[配置参考](configuration.md#高德腾讯百度的坐标)。

能规划哪种路线，取决于有哪些数据：

| 数据 | 结果 |
|---|---|
| 只有建筑轮廓 | 展示地图，没有路线 |
| 建筑轮廓和室外道路 | 楼与楼之间的室外步行路线 |
| 再加室内通道线（`routes`、`differentLevel`） | 室内路线、换层，以及室内外结合的路线 |

室外道路、入口、电梯和楼梯不是显示图层，`inspect` 会把它们写进 `routing`，见第 4 步。没有室内通道线时，见[画室内通道线](indoor-lines.md)。

## 一条命令完成

把文件放进一个文件夹（可以有子文件夹），例如 `my-campus/raw/`，然后运行：

```powershell
campus-map-builder create my-campus --name "我的校区"
npm run preview --prefix my-campus/out/site
```

`create` 列出每个文件用作什么，生成数据、报告和网站。请核对这份清单：校园边界会自动认出并跳过，其余的面都当作建筑（文件名像走廊的除外），草坪、停车场这类文件不要放进来；认错的文件要在配置里改。

- 文件有错，或有字段判断不了时，它会停下说明。修正后运行同一条命令。
- 加了新文件也运行同一条命令，已有的配置和映射不会改动。
- 第一次构建网站要联网安装依赖。

下面第 3 到第 6 步是同样过程的分步做法，需要细调时再看。

## 3. 新建配置

```powershell
campus-map-builder init my-campus --name "我的校区"
cd my-campus
```

得到 `my-campus/campus-map.config.json`。`init` 不会覆盖已有的配置。把数据文件放进 `my-campus/raw/`。

## 4. 查看字段，写入映射

```powershell
campus-map-builder inspect raw/buildings.geojson
```

`inspect` 列出每个字段的非空比例、不同值的数量和示例，猜测文件属于哪个图层，并起草映射，每条都写明依据。核对后写进配置：

```powershell
campus-map-builder inspect raw/buildings.geojson --write
```

- 有几个图层时把文件一次给全（`inspect raw/buildings.geojson raw/corridors.geojson`），这样能检查各层的建筑编号是否一致。
- 路线数据也一起给：`inspect raw/buildings.geojson raw/paths.geojson raw/entrances.geojson --write`。室外道路、入口、电梯和楼梯由文件名或 OpenStreetMap 字段认出，写进 `routing`；只有室内通道线时写入 `"routing": {}`。
- 走廊、电梯和楼梯画在一个文件里时，按 `kind` 字段拆开，见[画室内通道线](indoor-lines.md)。
- 暂时用不上的文件不会写入，并说明原因，例如没有室内通道线时的电梯。
- `--write` 只补空缺，不改已有的映射。
- 猜错时加 `--layer` 指定，一次给一种文件：四个图层名，或 `outdoor`、`entrances`、`elevators`、`stairs`。
- 草稿只是猜测。没有把握的字段会留空，请按[配置参考](configuration.md)手工填写。

### 没有数据时：从 OpenStreetMap 抓取

在 [openstreetmap.org](https://www.openstreetmap.org/) 搜学校，打开校区边界，记下网址末尾的 `way/数字` 或 `relation/数字`。把它写进配置（示例是北京大学燕园校区），再抓取：

```json
{
  "fetch": {
    "overpass": {
      "area": { "osm": "way/1330709889" },
      "buildings": true,
      "places": true
    }
  }
}
```

```powershell
campus-map-builder fetch
campus-map-builder inspect sources/osm/buildings.geojson sources/osm/ways.json --write
campus-map-builder names --write
```

`names` 整理没有名称的建筑，并把仍要查证的列进 `sources/names-pending.json`，见[配置参考](configuration.md#没有名称的建筑)。

`fetch` 还会把道路和入口存进 `sources/osm/ways.json`，做路线时要用。

然后直接到第 5 步。数据是否齐全因学校而异，公开时必须署名“© OpenStreetMap contributors”。

## 5. 生成和校验

```powershell
campus-map-builder build
campus-map-builder validate
```

结果在 `out/`。打开 `out/report.md`，处理其中的错误，看一遍警告。有错误时不会写出新数据，原有的输出保持不变。

有路线数据时，报告的“导航检查”一节写明多少栋建筑互相走得通，并列出走不通或只能到一部分建筑的。多半是附近缺一段路，或自己画的路在路口没有共用坐标点。检查不要求无障碍；路线是否符合实际，仍要抽几条走一遍。

配置里有 `routing` 一节时，`build` 同时生成路线数据。`inspect --write` 已经写好，例如：

```json
{
  "routing": {
    "outdoor": { "source": "osm-snapshot", "file": "sources/osm/ways.json" }
  }
}
```

在路线面板里输入楼名或编号选择起点和终点。数据里没有名称的楼显示为“未命名建筑”，并注明靠近哪栋楼。

路线面板会给出一步步的走法：转弯、路名、台阶和每一步的距离。路名取自道路数据的 `name`，没有路名的写作“步行道”或“道路”。

规划后点“开始导航”，地图跟着手机的位置走，面板顶端显示下一步和剩余距离。走偏约 10 秒后，会自动从当前位置重新规划。室内定位不准，走到楼里时只显示当前步骤。位置只在浏览器里使用，不会发给网站。

自己的道路文件是 `{ "source": "geojson", "file": "raw/paths.geojson" }`，线在路口要共用坐标点。只要地图时删掉这一节。建筑没有标出入口时，用轮廓离道路最近的一点代替。默认规则见[规则说明](rules.md)。

## 6. 生成网站

```powershell
campus-map-builder site --build
npm run preview --prefix out/site
```

浏览器打开终端里显示的地址。要上线见[部署](deployment.md)。

## 用内置预设

UMN 预设已经写好了数据源、映射和规则：

```powershell
campus-map-builder init umn-map --preset umn
cd umn-map
campus-map-builder fetch
campus-map-builder build
campus-map-builder site --build
```

`fetch` 从官方服务下载约 19 个数据源。下载的数据有各自的使用条款，不要提交到公开仓库。

## 常见问题

| 现象 | 处理 |
|---|---|
| “缺少 ….dbf（或 .prj）” | 把同名的几个 Shapefile 文件放在一起 |
| “坐标系是 …，不是 WGS 84”或“不能准确换算” | 用 `ogr2ogr -t_srs EPSG:4326` 或 QGIS 转换 |
| 建筑整体偏离底图几百米以上 | 数据多半出自国内地图服务，给输入加 [`crs`](configuration.md#高德腾讯百度的坐标) |
| “坐标顺序疑似写反了” | 修正数据，或设 `"normalize": { "fixAxisOrder": true }` |
| “映射读取 …，但没有任何要素带这个字段” | 字段名写错了，报告里列出了现有字段 |
| `buildingId 对不上` | 各图层要映射到同一种建筑编号 |
| `featureId` 重复 | 换一个唯一字段，或用 `{ "generate": "geometry-hash" }` |
| 在脚本里使用 | 加 `--json`；退出码 0 成功，1 数据有错误，2 配置或参数错误，3 内部错误 |
