# 快速开始

**简体中文** | [English](../en-US/quick-start.md)

从一份建筑轮廓 GeoJSON 开始，做出一个可以部署的校园地图网站。

## 1. 安装

需要 Node.js 24 或更高版本。

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.8.0/campus-map-builder-0.8.0.tgz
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

至少要有 `buildings` 或 `routes`。文件必须是 GeoJSON FeatureCollection，坐标为 WGS 84 `[经度, 纬度]`。其他格式可以先用 QGIS 或 `ogr2ogr -t_srs EPSG:4326 out.geojson in.shp` 转换。高德、腾讯、百度的坐标不用自己转换，见[配置参考](configuration.md#高德腾讯百度的坐标)。

只有建筑轮廓时可以做展示地图，不能做路线。路线数据由 `routes` 或 `differentLevel` 的线生成，室外步道不能代替它们。没有这种数据时，见[画室内通道线](indoor-lines.md)。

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
- `--write` 只补空缺，不改已有的映射。
- 图层猜错时加 `--layer routes` 指定。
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
campus-map-builder fetch --only osm-buildings,osm-places
campus-map-builder inspect sources/osm/buildings.geojson --write
campus-map-builder names --write
```

`names` 整理没有名称的建筑，并把仍要查证的列进 `sources/names-pending.json`，见[配置参考](configuration.md#没有名称的建筑)。

然后直接到第 5 步。数据是否齐全因学校而异，公开时必须署名“© OpenStreetMap contributors”。

## 5. 生成和校验

```powershell
campus-map-builder build
campus-map-builder validate
```

结果在 `out/`。打开 `out/report.md`，处理其中的错误，看一遍警告。有错误时不会写出新数据，原有的输出保持不变。

需要路线时，在配置里加一节 `"routing": {}` 再运行 `build`，默认规则见[规则说明](rules.md)。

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
| “坐标系是 …，不是 WGS 84” | 用 `ogr2ogr -t_srs EPSG:4326` 或 QGIS 转换 |
| 建筑整体偏离底图几百米以上 | 数据多半出自国内地图服务，给输入加 [`crs`](configuration.md#高德腾讯百度的坐标) |
| “坐标顺序疑似写反了” | 修正数据，或设 `"normalize": { "fixAxisOrder": true }` |
| “映射读取 …，但没有任何要素带这个字段” | 字段名写错了，报告里列出了现有字段 |
| `buildingId 对不上` | 各图层要映射到同一种建筑编号 |
| `featureId` 重复 | 换一个唯一字段，或用 `{ "generate": "geometry-hash" }` |
| 在脚本里使用 | 加 `--json`；退出码 0 成功，1 数据有错误，2 配置或参数错误，3 内部错误 |
