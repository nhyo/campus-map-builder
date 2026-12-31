# 接入地图应用

**简体中文** | [English](../en-US/integration.md)

`build` 的结果可以直接放进使用 [umn-campus-map](https://github.com/nhyo/umn-campus-map) 的应用，显示地图并规划路线。

## 交接的文件

把整个 `out/` 交给应用（`site/` 除外），不要只交其中一部分：

```text
out/
├─ data/display/       # buildings、hallways、routes、different-level 四个 GeoJSON
├─ data/routing/       # manifest.json 和它列出的文件；没有路线数据时没有这个文件夹
├─ build.json          # 网络名称、范围、版本、输入文件和校验状态
├─ report.json
└─ report.md
```

- 显示组件读取 `data/display/` 的四个文件。
- 路线组件先读 `data/routing/manifest.json`，再按其中的 `files` 加载其余文件。
- 路径都是相对路径，可以整个复制或压缩。复制后可以再校验一次：`campus-map-builder validate --data <文件夹>`。
- `build.json` 的 `input.hashes` 是每个输入文件的 SHA-256，用来确认数据出自哪一份快照。
- 应用不需要原始快照。

## Svelte 示例

把 `out/data/` 和 `out/build.json` 复制到应用的静态目录，成为 `/data/display/`、`/data/routing/` 和 `/data/build.json`：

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

`site` 生成的网站就是一个完整的接入例子，源码在 [templates/site/](../../templates/site/)。

## 更新数据

1. 把新快照抓取到新的文件夹，保留旧的。
2. 用同一份配置运行 `build` 和 `validate`。
3. 用 `compare` 比较新旧两份结果，检查建筑、入口、无障碍属性和常用路线。
4. 看完报告里需要人工确认的项目，再替换应用里的数据。

校验通过只说明结构和规则没有问题。推断的楼层转换、未知的无障碍状态和数据许可仍要人工确认。
