# Social branch worktree

A second working copy of the app on a `social` branch, so you can build and test
the social feature without touching the app you actually ship.

## Run it

Double click `setup-social-worktree.bat`, or from a terminal in this folder:

```
setup-social-worktree.bat
```

It creates `C:\Users\owl65\Documents\drdabber-social`, installs dependencies in
both the app and `capacitor/`, and applies the branch config. Your main folder is
not modified.

Afterwards, add the new folder in the Claude desktop app so Claude can edit it.

## What the branch config changes

| Thing | Main | Social |
|---|---|---|
| Android app id | `com.skrunk.dabber` | `com.skrunk.dabber.social` |
| Launcher name | Skrunk Switch Controller | Skrunk Social |
| Web build output | `testing/4.1` | `testing/s0.1` (inside the worktree) |
| APK output | `android test/` | `android test/` (inside the worktree) |
| `npm run release` | works | **blocked** |

Different app id means the social APK installs **alongside** the real one
instead of overwriting it. You can have both on your phone at once.

## Three things worth knowing

**`scripts/build.mjs` had a hardcoded absolute path.** It wrote to
`C:\Users\owl65\Documents\drdabber app\testing` no matter where it ran from, so
a second copy of the repo would have built into your main app's folders. The
social copy uses a version that resolves relative to its own repo. Worth fixing
on main too at some point.

**Releasing is blocked from the worktree.** `release.mjs` rewrites
`dist-updates/latest.json`, which is what `update.skrunk.org` serves to every
real user. If you ran a release from the social copy and uploaded it, everyone
with the app would auto-update into the test build. The guard makes that
impossible. Run releases from the main folder.

**The social APK's versionCode is 9000.** Not a typo. The in-app updater compares
against the real `latest.json` (currently versionCode 25), so a normal number
would make the social app try to update itself into the production APK. A high
number means it never sees an update. When we wire up the real thing we can
point the social build at its own update endpoint or turn the check off.

## How the config stays out of main

Every file the setup patched is marked `--skip-worktree`, so git ignores your
local changes to it and they can never be committed or merged back. `package.json`
is deliberately left alone, since you will be adding real dependencies
(`@supabase/supabase-js`) on this branch and those need to commit normally.

To see what is marked:

```
git ls-files -v | findstr "^S"
```

To undo it for one file:

```
git update-index --no-skip-worktree scripts/build.mjs
```

## Removing the worktree later

```
git worktree remove ../drdabber-social
git branch -d social
```
