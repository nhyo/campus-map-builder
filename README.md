# campus-map-builder

**简体中文** | [English](README.en.md)

[![CI](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/nhyo/campus-map-builder/actions/workflows/ci.yml)
[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![数据格式 2.0.0](https://img.shields.io/badge/data%20format-2.0.0-2563eb)](https://github.com/nhyo/campus-map-builder)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

把校园的建筑轮廓和道路数据变成可以导航的校园地图：处理和校验数据，生成路线，输出一个静态网站。结果也可以直接放进使用 [umn-campus-map](https://github.com/nhyo/umn-campus-map) 的应用。

## 快速开始

需要 Node.js 24 或更高版本。

```powershell
npm install -g https://github.com/nhyo/campus-map-builder/releases/download/v0.18.0/campus-map-builder-0.18.0.tgz
```

把 GeoJSON、Shapefile、KML 或 CSV 文件放进一个文件夹，一条命令生成网站：

```powershell
campus-map-builder create my-campus --name "我的校区"
npm run preview --prefix my-campus/out/site
```

没有数据时，可以从 OpenStreetMap 抓取，见[快速开始](docs/zh-CN/quick-start.md)。

## 用 AI 完成

- **还没有数据**：对能浏览网页和运行命令的 AI 说“按 https://raw.githubusercontent.com/nhyo/campus-map-builder/main/FIND_MAP_DATA_PROMPT.md 的固定流程，做【学校 · 校区】的校园地图”。
- **已有数据，或要修改本项目**：让 AI 先读 [AI.md](AI.md)，再告诉它输入文件和要做的事。

## 命令

| 命令 | 作用 |
|---|---|
| `create` | 从一个数据文件夹直接生成网站，依次运行下面几步 |
| `init` | 新建配置 |
| `inspect` | 查看数据字段，起草映射 |
| `fetch` | 抓取 ArcGIS 和 OpenStreetMap 数据 |
| `names` | 整理没有名称的建筑 |
| `build` | 生成地图数据、路线数据和报告 |
| `validate` | 校验结果 |
| `site` | 生成静态网站 |
| `deploy` | 设置推送后自动部署 |
| `compare` | 比较两份结果 |

参数见[命令说明](docs/zh-CN/commands.md)。

## 文档

- [快速开始](docs/zh-CN/quick-start.md)
- [命令](docs/zh-CN/commands.md)
- [配置参考](docs/zh-CN/configuration.md)
- [画室内通道线](docs/zh-CN/indoor-lines.md)
- [路线规则](docs/zh-CN/rules.md)
- [接入地图应用](docs/zh-CN/integration.md)
- [部署](docs/zh-CN/deployment.md)

## 许可证

代码采用 [MIT](LICENSE) 许可。地图数据遵循各自来源的条款；使用 OpenStreetMap 数据时必须署名“© OpenStreetMap contributors”。
