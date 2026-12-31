# 命令

**简体中文** | [English](../en-US/commands.md)

所有命令都支持 `--lang zh-CN|en` 和 `--json`（供脚本读取）。`--config` 默认是当前文件夹里的 `campus-map.config.json`。

## `create`

```text
campus-map-builder create <文件夹> [--name 名称] [--no-build]
```

依次完成 `init`、`inspect --write`、`names --write`（只有 OSM 建筑时）、`build` 和 `site --build`。配置写在这个文件夹里，结果在它的 `out/`。列出每个文件用作什么、哪些没有用上。文件有错或映射不全时停下说明；修正后运行同一条命令，已有的配置不会被覆盖。`--no-build` 只生成网站项目，不运行 npm。

## `init`

```text
campus-map-builder init [dir] [--preset umn] [--name 名称]
```

新建 `campus-map.config.json`，不会覆盖已有的配置。使用预设时只写需要覆盖的部分。

## `inspect`

```text
campus-map-builder inspect <file...> [--layer 图层] [--write] [--config path]
```

列出地图文件（GeoJSON、Shapefile、KML、CSV）的字段、非空比例和示例值，猜测图层并起草映射，同时检查各图层的建筑编号是否一致。室外道路、入口、电梯和楼梯的文件会认作路线数据，写进 `routing`。`--write` 把草稿写进配置，只补空缺，不改已有的映射。

## `fetch`

```text
campus-map-builder fetch [--config path] [--out dir] [--only a,b] [--dry-run]
```

抓取 ArcGIS 图层、网页地图草图和 OSM 数据（道路、入口，以及可选的建筑轮廓），输出 GeoJSON、OSM 快照以及 `arcgis/index.json`。每个源先写入临时文件；失败时不会留下半个文件，也不会替换已有的旧快照。已有快照非空而这次抓到 0 个要素时也算失败（网页地图草图除外）；确认数据源真的清空了，就删掉旧文件再抓。

## `names`

```text
campus-map-builder names [--write] [--config path]
```

整理没有名称的 OSM 建筑：归并属于同一栋楼的轮廓，标出车棚、厕所等用途和所在园区，给重名的楼加上园区，其余列成待核对清单。查到的名称要有至少两个独立来源且互不矛盾才进地图，还可以与学校的楼名单比对，规则见[配置参考](configuration.md#没有名称的建筑)。`--write` 写出 `sources/names.json`、`sources/names-pending.json` 和 `sources/names-check.json`，并接进配置。

## `build`

```text
campus-map-builder build [--config path] [--display-only]
```

从原始快照生成四个显示文件、路线数据、`build.json` 和报告。构建先在临时目录完成，校验通过后才发布到 `out/`；失败时保留已有的有效输出。有路线数据时还会实际规划路线，在报告里写明多少栋建筑互相走得通、哪些走不通。`--display-only` 可以跳过路线数据构建。

## `validate`

```text
campus-map-builder validate [--config path] [--data dir] [--bounds south,west,north,east]
```

检查显示数据和路线数据的 JSON Schema，执行 `validateRouteData`，并检查建筑之间能否规划出路线。使用 `--data` 可以校验复制到其他位置的生成目录，不需要原始配置路径仍然存在。没有给 `--bounds`、目录里也没有生成时的范围时，按数据自己的范围检查坐标，离显示数据约 10 公里以外的路线坐标算错误；要查得更严，用 `--bounds` 指定。

## `deploy`

```text
campus-map-builder deploy <github|vercel|netlify> [--config path]
```

把平台需要的配置写进数据文件夹或仓库，之后每次推送都会重新生成并发布网站。配置用到的文件不在仓库里，或文件名大小写不一致时会停下说明。见[部署](deployment.md#推送后自动部署)。

## `compare`

```text
campus-map-builder compare <A> <B> [--routes file] [--sample n] [--seed s] [--out dir]
```

比较两套数据的显示要素、路线文件、manifest、校验结果和路线规划结果。`--out` 会写出 `comparison.md` 和 `comparison.json`。

## `site`

```text
campus-map-builder site [--config path] [--out dir] [--build]
```

从已经完成的 build 输出生成 SvelteKit 静态网站。网站运行时从生成目录中的 `static/data/routing` 加载路线数据，并通过路由核心规划路线，不隐式使用依赖包自带的数据。
