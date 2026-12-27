# 部署

**简体中文** | [English](../en-US/deployment.md)

`campus-map-builder site --build` 在 `out/site/build/` 生成纯静态网站，任何静态托管都可以用。运行时只向底图服务器请求瓦片，不需要后端。

## 上线前检查

- 数据的使用条款允许公开。OpenStreetMap 数据按 ODbL 发布，必须署名。
- 底图默认使用 OpenStreetMap 的公共瓦片，访问量大时请按其[使用政策](https://operations.osmfoundation.org/policies/tiles/)换成其他服务：设置 `site.tiles.url` 和 `site.tiles.attribution`。
- 本地预览正常：`npm run preview --prefix out/site`。
- 用手机打开看一遍。手机上地图在上，面板在下，拖动面板顶端的横条可以收起或展开；横屏和电脑上面板在左侧。
- 有路线面板时用 HTTPS 发布：浏览器只在 HTTPS（或 localhost）下允许“用我的位置作起点”和“开始导航”。

## Vercel

直接上传构建好的文件，Vercel 不需要接触原始数据：

```powershell
npx vercel deploy out/site/build
npx vercel deploy out/site/build --prod
```

第一条生成预览地址，第二条发布到正式地址。首次运行会要求登录并建立项目，构建设置保持默认（没有构建步骤）。

想由 Git 触发部署时，把 `out/site/` 的内容（不含 `node_modules/`、`build/`、`.svelte-kit/`）放进一个单独的仓库再导入 Vercel，Framework Preset 选 Other，Build Command 填 `npm run build`，Output Directory 填 `build`。`static/data/` 会随仓库公开，先确认许可。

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

重新运行 `build`、`validate`、`site --build`，再部署一次。替换前可以用 `compare <旧目录> <新目录>` 看出变化。`site` 会覆盖模板自带的文件，所以样式和文字请改配置的 `site` 一节，不要直接改 `out/site/`。
