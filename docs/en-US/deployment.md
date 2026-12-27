# Deployment

[简体中文](../zh-CN/deployment.md) | **English**

`campus-map-builder site --build` writes a fully static site to `out/site/build/`. Any static host can serve it. At run time it only requests base map tiles; there is no back end.

## Before you publish

- The terms of your data allow it. OpenStreetMap data is under the ODbL and needs attribution.
- The base map uses OpenStreetMap's public tiles by default. For heavier traffic, follow their [usage policy](https://operations.osmfoundation.org/policies/tiles/) and switch services with `site.tiles.url` and `site.tiles.attribution`.
- The local preview works: `npm run preview --prefix out/site`.
- Look at it on a phone too. There the map is on top and the panel below; drag the bar at the top of the panel to close or open it. On a phone held sideways and on a computer, the panel is on the left.
- With a route panel, serve the site over HTTPS: browsers allow "Start from my location" and "Start navigation" only on HTTPS (or localhost).

## Publish on every push

`deploy` writes the settings a host needs. From then on every push, for example with new data, rebuilds the data and the site with the same version of the builder:

```powershell
campus-map-builder deploy github --config my-campus/campus-map.config.json
```

| Host | File written | To set up once |
|---|---|---|
| `github` (GitHub Pages) | `.github/workflows/deploy-map.yml` | Set Settings > Pages > Source of the repository to GitHub Actions |
| `vercel` | `vercel.json` | Make a new project in Vercel from the repository |
| `netlify` | `netlify.toml` | Make a new project in Netlify from the repository |

Without a repository yet, make one in the data folder and push it to GitHub:

```powershell
cd my-campus
git init -b main
git add .
git commit -m "Campus map"
```

- Commit the config and every file it uses, including what `fetch` downloaded and the names in `sources/`. The output in `out/` goes into `.gitignore` and is not committed. The host only runs `build` and `site --build`. It does not download data again or recognise new files: after adding files, run `create` or `inspect --write` on your computer first, then commit.
- In a public repository the source data is public too, so check its license first. GitHub Pages needs a public repository on a free account; Vercel and Netlify work with private ones and can read the data in them.
- If the data has errors the deployment stops and the site stays as it was; the host's log says why.
- If the data folder is a sub-folder of the repository, enter it as the root (base) directory in Vercel or Netlify.
- GitHub Pages is published on a push to `main` or `master`. The sub-folder in the address is set automatically, and a custom domain needs no change.
- After upgrading the builder, run `deploy` again: it only changes the version in the file and keeps your own changes. To write the file afresh, delete it first.

The sections below upload the site directly, without a repository.

## Vercel

Upload the built files; Vercel never sees the source data:

```powershell
npx vercel deploy out/site/build
npx vercel deploy out/site/build --prod
```

The first command makes a preview, the second publishes to the production address. The first run asks you to sign in and create a project; keep the default build settings (there is no build step).

To deploy from Git without giving the host the source data, put the content of `out/site/` (without `node_modules/`, `build/` and `.svelte-kit/`) in its own repository and import it in Vercel with Framework Preset "Other", Build Command `npm run build` and Output Directory `build`. `static/data/` becomes public with the repository.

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

With `deploy` set up, commit and push the changes. When uploading directly: run `build`, `validate` and `site --build` again, then deploy. `compare <old> <new>` shows what changed before you replace anything. `site` overwrites the files of the template, so change looks and texts in the config's `site` section, not in `out/site/`.
