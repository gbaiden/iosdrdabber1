---
name: build-web
description: Build the web version of Dr Dabber Switch 2 controller. Covers decimal versioning in build-state.json, build script invocation, output to testing/ directory. Load when building web updates.
---

## Key Files

- `scripts/build.mjs` — web build script with auto-incrementing decimal versioning
- `scripts/build-state.json` — counters (`testCount`, `releaseCount`)
- `testing/` — output directory (decimal versions: 7.8, 7.9, 8.0, 8.1, 8.2...)

## Build Command

```bash
node scripts/build.mjs
```

Auto-increments `testCount` in `build-state.json`, outputs to `testing/{version}/`.

Current state: testCount 77, latest build at `testing/8.2`

## Output Structure

```
testing/{version}/
  index.html
  assets/
  .htaccess
```

## Build Workflow (step-by-step)

1. Run `node scripts/build.mjs`
2. Verify new `testing/{version}/` directory created
3. Confirm `scripts/build-state.json` testCount incremented
4. Deploy to server (see deploy skill) — copy `testing/{version}/` to web root

## Never Do

- Never run web build + APK build in parallel — they fight over `dist/`
- Never use `vite build` directly — the build script handles versioning, .htaccess, output paths