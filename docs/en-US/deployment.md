# Deployment

[简体中文](../zh-CN/deployment.md) | **English**

`campus-map-builder site --build` writes a fully static site to `out/site/build/`. Any static host can serve it. At run time it only requests base map tiles; there is no back end.

## Before you publish

- The terms of your data allow it. OpenStreetMap data is under the ODbL and needs attribution.
- The base map uses OpenStreetMap's public tiles by default. For heavier traffic, follow their [usage policy](https://operations.osmfoundation.org/policies/tiles/) and switch services with `site.tiles.url` and `site.tiles.attribution`.
- The local preview works: `npm run preview --prefix out/site`.
- Look at it on a phone too. There the map is on top and the panel below; drag the bar at the top of the panel to close or open it. On a phone held sideways and on a computer, the panel is on the left.
- With a route panel, serve the site over HTTPS: browsers allow "Start from my location" and "Start navigation" only on HTTPS (or localhost).

## Vercel

Upload the built files; Vercel never sees the source data:

```powershell
npx vercel deploy out/site/build
npx vercel deploy out/site/build --prod
```

The first command makes a preview, the second publishes to the production address. The first run asks you to sign in and create a project; keep the default build settings (there is no build step).

To deploy from Git, put the content of `out/site/` (without `node_modules/`, `build/` and `.svelte-kit/`) in its own repository and import it in Vercel with Framework Preset "Other", Build Command `npm run build` and Output Directory `build`. `static/data/` becomes public with the repository, so check its license first.

## Netlify

```powershell
npx netlify deploy --dir out/site/build
npx netlify deploy --dir out/site/build --prod
```

## GitHub Pages and sub-folders

When the site is served from a sub-folder, such as `https://<user>.github.io/campus-map/`, set `BASE_PATH` before building:

```powershell
$env:BASE_PATH = '/campus-map'
campus-map-builder site --build
```

Publish the content of `out/site/build/` to Pages, with an empty `.nojekyll` file in the published folder; without it GitHub ignores `_app/`.

## Updating the data

Run `build`, `validate` and `site --build` again, then deploy. `compare <old> <new>` shows what changed before you replace anything. `site` overwrites the files of the template, so change looks and texts in the config's `site` section, not in `out/site/`.
