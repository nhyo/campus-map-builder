# 部署

**简体中文** | [English](../en-US/deployment.md)

`campus-map-builder site --build` 在 `out/site/build/` 生成纯静态网站，任何静态托管都可以用。运行时只向底图服务器请求瓦片，不需要后端。

## 上线前检查

- 数据的使用条款允许公开。OpenStreetMap 数据按 ODbL 发布，必须署名。
- 底图默认使用 OpenStreetMap 的公共瓦片，访问量大时请按其[使用政策](https://operations.osmfoundation.org/policies/tiles/)换成其他服务：设置 `site.tiles.url` 和 `site.tiles.attribution`。
- 本地预览正常：`npm run preview --prefix out/site`。
- 用手机打开看一遍。手机上地图在上，面板在下，拖动面板顶端的横条可以收起或展开；横屏和电脑上面板在左侧。
- 有路线面板时用 HTTPS 发布：浏览器只在 HTTPS（或 localhost）下允许“用我的位置作起点”和“开始导航”。

## 推送后自动部署

`deploy` 写好平台需要的配置。以后每次推送（例如加了新数据），平台都会用同一版本的 builder 重新生成数据和网站：

```powershell
campus-map-builder deploy github --config my-campus/campus-map.config.json
```

| 平台 | 生成的文件 | 只做一次的设置 |
|---|---|---|
| `github`（GitHub Pages） | `.github/workflows/deploy-map.yml` | 仓库的 Settings > Pages > Source 选 GitHub Actions |
| `vercel` | `vercel.json` | 在 Vercel 新建项目并导入仓库 |
| `netlify` | `netlify.toml` | 在 Netlify 新建项目并导入仓库 |

还没有仓库时，在数据文件夹里建一个，再推送到 GitHub：

```powershell
cd my-campus
git init -b main
git add .
git commit -m "Campus map"
```

- 配置和它用到的文件都要提交，包括 `fetch` 下载的和 `sources/` 里的楼名。生成的 `out/` 会写进 `.gitignore`，不用提交。平台只运行 `build` 和 `site --build`，不会重新抓取数据，也不会识别新文件：加了文件先在本地运行 `create` 或 `inspect --write`，再提交。
- 仓库公开时，原始数据也就公开了，先确认许可。免费账号的 GitHub Pages 要求仓库公开；Vercel 和 Netlify 可以用私有仓库，平台能读到其中的数据。
- 数据有错时部署停止，网站保持原样，原因在平台的日志里。
- 数据文件夹是仓库的子文件夹时，Vercel 和 Netlify 的根目录设置（Root/Base directory）填这个子文件夹。
- 推送 `main` 或 `master` 时部署 GitHub Pages；子路径自动设置，自定义域名也不用改配置。
- 升级 builder 后再运行一次 `deploy`，它只改文件里的版本号，保留你的其他改动。要重新生成，先删掉那个文件。

下面是不经过仓库、直接上传的做法。

## Vercel

直接上传构建好的文件，Vercel 不需要接触原始数据：

```powershell
npx vercel deploy out/site/build
npx vercel deploy out/site/build --prod
```

第一条生成预览地址，第二条发布到正式地址。首次运行会要求登录并建立项目，构建设置保持默认（没有构建步骤）。

不想把原始数据交给平台、又要由 Git 触发部署时，把 `out/site/` 的内容（不含 `node_modules/`、`build/`、`.svelte-kit/`）放进一个单独的仓库再导入 Vercel，Framework Preset 选 Other，Build Command 填 `npm run build`，Output Directory 填 `build`。`static/data/` 会随仓库公开。

## Netlify

```powershell
npx netlify deploy --dir out/site/build
npx netlify deploy --dir out/site/build --prod
```

## GitHub Pages 和子路径

网站放在子路径下（例如 `https://<用户>.github.io/campus-map/`）时，构建前设置 `BASE_PATH`：

```powershell
$env:BASE_PATH = '/campus-map'
campus-map-builder site --build
```

把 `out/site/build/` 的内容发布到 Pages，并在发布目录里放一个空的 `.nojekyll` 文件，否则 GitHub 会忽略 `_app/`。

## 更新数据

用 `deploy` 设好自动部署时，提交并推送改动即可。直接上传时：重新运行 `build`、`validate`、`site --build`，再部署一次。替换前可以用 `compare <旧目录> <新目录>` 看出变化。`site` 会覆盖模板自带的文件，所以样式和文字请改配置的 `site` 一节，不要直接改 `out/site/`。
