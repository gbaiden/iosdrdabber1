# Build commands

Two folders. They build independently and never write into each other.

| | Social worktree | Main |
|---|---|---|
| Path | `Documents\drdabber-social` | `Documents\drdabber app` |
| Branch | `social` | `main` |
| Web output | `testing\s0.1`, `s0.2` … | `testing\4.1`, `4.2` … |
| Android app id | `com.skrunk.dabber.social` | `com.skrunk.dabber` |
| Launcher name | Skrunk Social | Skrunk Switch Controller |
| Releasing | blocked | allowed |

---

## Social worktree

```powershell
cd C:\Users\owl65\Documents\drdabber-social

npx tsc -b              # typecheck only, fastest way to catch a mistake
npm run dev             # dev server, hot reload, does NOT typecheck
npm run build           # web build -> testing\s0.1
npm run build:android   # APK -> "android test\" + dist-updates\apks\
```

First APK from a fresh worktree needs this once, since `capacitor\android\`
is untracked and doesn't come across in a checkout:

```powershell
node scripts\social-android-setup.mjs
```

It generates the Android project, copies your native sources (MainActivity,
ApkInstallerPlugin, manifest, splash, icons) from the main folder, sets the
social app id, and points Gradle at the SDK. Re-runnable, skips what's done.

`npm run release` is **blocked here on purpose.** It rewrites
`dist-updates\latest.json`, which `update.skrunk.org` serves to every real
user, so releasing from the test branch would auto-update everyone into it.

## Main folder

```powershell
cd "C:\Users\owl65\Documents\drdabber app"

npm run build           # web build -> testing\4.x
npm run build:android   # test APK

npm run release         # full: web + APK + latest.json
npm run release:web     # web only, skips the APK
npm run release:dry     # preflight only, changes nothing
```

Then upload per the `deploy` skill: web to `switch.skrunk.org`, and
`dist-updates\` (latest.json + the APK) to `update.skrunk.org`.

---

## Requirements

- **JDK 17-21** (21 preferred). `scripts\find-jdk.mjs` resolves it; a newer JDK
  fails with a misleading Groovy error about "class file major version".
- **Android SDK platform 36** (`compileSdkVersion` in `variables.gradle`).
  Set `ANDROID_HOME` so a fresh worktree finds it without help.

If Gradle says **SDK location not found**, that means either no
`local.properties` or one whose `sdk.dir` points at a path that no longer
exists. Both produce the identical message, which makes it look like nothing
you do is taking effect.

## Notes

- `npm run dev` does not typecheck. Vite strips types with esbuild without
  checking them, so run `npx tsc -b` before trusting a build.
- `npm run build` runs `tsc -b` first, so a passing build is a passing typecheck.
- The social branch isn't merged, so a release from main today ships without it.
