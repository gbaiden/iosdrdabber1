---
name: deploy
description: Deploy Dr Dabber Switch 2 controller builds to servers — switch.skrunk.org (web) and update.skrunk.org (APK updates). Covers latest.json schema, file copy paths, directory structure. Load when deploying builds.
---

## Server Endpoints

- `switch.skrunk.org` — web app (web builds live here)
- `update.skrunk.org` — APK auto-update endpoint (`latest.json` + APK files)
- Both hosted on cPanel (IONOS is only the domain registrar, not the host)

## Key Files

- `dist-updates/latest.json` — update check endpoint
- `dist-updates/apks/skrunkcontrollerv{version}.apk` — downloadable APK files
- `testing/{version}/` — web build output (decimal versions)

## Web Deployment

`testing/{version}/` (or `release/{version}/`) is laid out exactly like the
server, by `scripts/site.mjs`: the homepage at the root, the web app in `app/`.
Upload its contents to the switch.skrunk.org web root as they are:

```
switch.skrunk.org/
  index.html          homepage (site/index.html + site/faq.json, rendered)
  changelog.html      from CHANGELOG.md
  llms.txt, robots.txt, sitemap.xml, .well-known/, fonts/, img/
  pfp.webp, og-image.png
  .htaccess           homepage (no SPA rewrite)
  app/                the web app (vite build), with its own .htaccess
```

Everyone lands on the homepage at `/` (no forwarding, by choice); the web
app is at `/app/`. Homepage source lives in
`site/`; `npm run build:site` builds both into `dist-site/` for a local look.

## APK Deployment

1. Update `dist-updates/latest.json`:
```json
{
  "versionCode": 7,
  "versionName": "1.1.5",
  "apkUrl": "https://update.skrunk.org/apks/skrunkcontrollerv1.1.5.apk",
  "changelog": "..."
}
```

2. Copy APK to `dist-updates/apks/skrunkcontrollerv{versionName}.apk`
3. Deploy `latest.json` + APK to `update.skrunk.org`
4. `apkUrl` must be absolute URL pointing to `update.skrunk.org`

## OG Meta Tags (index.html)

```html
<meta property="og:title" content="Tracking free Switch 2 controller made by Skrunkle">
<meta property="og:description" content="Tracking free Switch 2 controller made by Skrunkle">
<meta property="og:image" content="http://switch.skrunk.org/pfp.webp">
```

Image URL is absolute path to `switch.skrunk.org/pfp.webp`.

## Deploy Workflow (step-by-step)

### Web
1. Build web: `node scripts/build.mjs` → outputs to `testing/{version}/`
2. Copy `testing/{version}/` contents to `switch.skrunk.org` web root
3. Verify by visiting `switch.skrunk.org` in browser

### APK
1. Build APK: `node scripts/build-capacitor.mjs`
2. Update `dist-updates/latest.json` (versionCode, versionName, apkUrl, changelog)
3. Copy `latest.json` + APK to `update.skrunk.org`
4. Verify by checking `https://update.skrunk.org/latest.json` serves correct version

## Never Do

- Never deploy `latest.json` with versionCode that doesn't match `build.gradle` — causes update loop on every launch
- Never use relative `apkUrl` — must be absolute `https://update.skrunk.org/...`