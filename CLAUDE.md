# Dr. Dabber Switch 2 & Switch Go — Custom Web App

Web Bluetooth controller for Dr. Dabber Switch 2 and Switch Go. React + TypeScript + Vite, no backend.

## Quick Start

```bash
npm run dev          # dev server
node scripts/build.mjs  # web build → testing/{version} (decimal: 0.1, 0.2...)
node scripts/build-capacitor.mjs  # APK → android test/ + dist-updates/apks/
```

Version state persisted in `scripts/build-state.json`.

## Directory Layout

```
src/
  App.tsx               — main UI: drawers (Settings/Stats/Light), fire button, device bar, profile tabs
  App.css               — all component styles, responsive breakpoints (600px, 380px)
  services/
    index.ts            — IBluetoothService interface + proxy that resolves to web or native BLE
    bluetooth.ts        — Web Bluetooth implementation (all BLE commands, notification handlers, LIGHT_MODES, write queue)
    bluetooth-native.ts — Tauri native BLE via @mnlphlp/plugin-blec (mirrors bluetooth.ts API)
    profileCodec.ts     — encode/decode share codes, validateCurve() for temp/time clamping
  hooks/
    useDevice.ts        — React hook wrapping bluetoothService, exposes state + all actions
  components/
    DeviceCurvePanel.tsx — custom heat curve editor (max 6 points, per-profile or device-wide)
    LightDrawer.tsx      — light settings panel (brightness, stealth toggle, mode picker) — lazy loaded
    StatsDrawer.tsx      — device statistics grid — lazy loaded
    ProfileShare.tsx     — profile export/import modal with curve support — lazy loaded
scripts/
  build.mjs             — build script with auto-incrementing decimal versioning
  build-state.json      — counters for test/release builds
```

## BLE Protocol

### Service & Characteristics

**Switch 2:**
- Advertised & Service: `0000fee7-0000-1000-8000-00805f9b34fb` (Telink)
- Write: `0000fec1-0000-1000-8000-00805f9b34fb`
- Notify: `0000fec2-0000-1000-8000-00805f9b34fb`

**Switch Go (confirmed via BLE probe):**
- Advertised: `000055e4-0000-1000-8000-00805f9b34fb` (for Chrome picker filtering)
- Internal Service: `55535343-fe7d-4ae5-8fa9-9fafd205e455` (Skrunk)
- Write: `49535343-8841-43f4-a8d4-ecbe34729bb3` (Official app char)
- Notify: `49535343-1e4d-4bd9-ba61-23c647249616` (Official app char)

The Go advertises on `000055e4-...` but the actual GATT service is `55535343-...`. The 5-combo brute-force `discoverService()` was replaced with a direct device-type-aware call (no guessing).

### Write Commands (all fire-and-forget via serialized promise queue)

| Cmd | Len | Purpose | Packet |
|-----|-----|---------|--------|
| b1  | 0x09 | Time sync / stats refresh | `[b1, 09, year_hi, year_lo, month, day, hour, min, b1]` |
| b3  | 0x08 | Set profile temp | `[b3, 08, profile, temp_hi, temp_lo, sync_hi, sync_lo, b3]` |
| b5  | 0x05 | Set heat mode | `[b5, 05, profile, mode, b5]` |
| b7  | 0x06 | Set hold time | `[b7, 06, profile, sec_hi, sec_lo, b7]` |
| b9  | 0x14 | Fire/stop/add-time + all settings | `[b9, 14, 00, profile, 00, 01, lightMode, 01, autoShutOff, 0f, heat(0xaa\|0x00), haptic(0xaa\|0x00), addTime(0x01\|0x00), brightness, 00, 00, 00, 00, 00, b9]` |
| ba  | 0x13 | Custom curve points 1-3 | `[ba, 13, profile, pt1(5bytes), pt2(5bytes), pt3(5bytes), ba]` |
| bb  | 0x13 | Custom curve points 4-6 | `[bb, 13, profile, pt4(5bytes), pt5(5bytes), pt6(5bytes), bb]` |
| c6  | 0x04 | Cleaning assist | `[c6, 04, 0xaa\|0x00, c6]` |

Each curve point = 5 bytes: `[F_hi, F_lo, 0x00, C_deg, timeSecs]`.

`timeSecs` is an **absolute position on the session clock**, not a segment
duration — point 1 sits at 0 and each later point means "be at this temp when
the clock reads N". Confirmed against a real device curve (`500°F@0, 485°F@8,
485°F@90`), which is incoherent read as durations. `validateCurve()` has always
assumed this; the old `DEFAULT_POINTS` of `{400,15},{450,15}` did not, and was
simply wrong (as absolute times it describes an instant 50°F jump at t=15).

Profile writes (b3/b5/b7) must target a specific profile (1-5). b9 targets the active profile.

### Settings in b9 Byte Layout

```
Index  Byte     Purpose
0      0xb9     header
1      0x14     length
2      0x00     padding
3      profile  1-5
4      0x00     padding
5      0x01     padding
6      lightMode  see LIGHT_MODES
7      0x01     padding
8      autoShutOff minutes
9      0x0f     padding
10     heat     0xaa=heating, 0x00=stopped
11     haptic   0xaa=on, 0x00=off
12     addTime  0x01=+10s, 0x00=no
13     brightness 0-100
14-18  0x00     padding
19     0xb9     footer
```

### Sync Byte in b3

The device expects a "sync" temp for certain firmware versions.
```
sync = temp >= 496 ? temp - 256 : temp - 196
```
This maps the 250-650 range into a small offset from a base value. Only used by the device internally — the main temp bytes are authoritative.

### Sending Curve Points (ba/bb)

Flow: `b5(0xf1)` → 100ms delay → `ba` → 100ms delay → `bb`.

Both ba and bb use 5 bytes per point. Unused slots are zero-filled. Celsius byte will overflow above ~536°F (282°C) but device reads temp from Fahrenheit bytes only.

### Notifications

All notifications echo from device. Format: `[cmd, len, ...payload..., cmd]`.

| Cmd | Len  | Trigger | Payload |
|-----|------|---------|---------|
| a9  | 17-19 | Periodic status (every ~1s while heating) | `[a9, len, ?, profile, ?, ?, lightMode, ?, autoShutOff, mode, temp_hi, temp_lo, ?, countdown, haptic, ?, battery, ?, brightness(opt)]` |
| a2  | 19   | Stats (on connect + after heat ends) | `[a2, 12, ?, favTemp_hi, favTemp_lo, ?, ?, totalCycles_hi, totalCycles_lo, mostInDay_hi, mostInDay_lo, chargeCycles_hi, chargeCycles_lo, favProfile, ?, ?, ?, favHold, a2]` |
| a2  | 11   | Total time | `[a2, 09, sec24, sec16, sec8, sec0, ?, ?, ?, a2]` |
| a3  | 5    | Profile temp echo (5 packets on connect) | `[a3, 03, profile, temp_hi, temp_lo]` |
| a5  | 4    | Mode echo (5 packets on connect, plus on change) | `[a5, 02, profile, mode]` |
| a7  | 6    | Hold time echo (5 packets on connect) | `[a7, 04, profile, 00, seconds, a7]` |
| aa  | 19   | Curve pts 1-3 echo | `[aa, 11, profile, pt1(5B), pt2(5B), pt3(5B), aa]` |
| ab  | 19   | Curve pts 4-6 echo | `[ab, 11, profile, pt4(5B), pt5(5B), pt6(5B), ab]` |

On connect, the device bursts a3×5 (all profile temps), a5×5 (all modes), a7×5 (all hold times), aa/ab (curve for each custom profile), and then periodic a9 updates.

### Write Queue

All writes go through a serialized promise chain (`writeQueue`). Each write waits for the previous one to complete. This prevents BLE congestion. The queue is per-connection and resets on disconnect.

### CRC

No CRC on individual packets. The device validates packet well-formedness by checking header/footer bytes.

## Key Architecture Decisions

- **Hill (0xe1) / Valley (0xd1) swapped** from original repo to match official app behavior. HEAT_MODE_NAMES reflects this.
- **Light mode byte** is at index 6 in the b9 packet. Values defined in `LIGHT_MODES` (Stealth=0x00, 8 solid colors 0x02-0x09, 13 themes 0x0a-0x1c).
- **Profile settings**: temp (b3), mode (b5), hold time (b7), and curve (ba/bb) are all per-profile (1-5). b9 activates the profile and fires/stops.
- **Custom curve write flow**: must set mode to Custom (0xf1) via b5 FIRST, then ba, then bb. 100ms delays between each.
- **Hold**: saves pre-hold mode + target, stops heat, switches to Steady at current actual temp, restarts heat. On exit: stops heat, restores mode + temp, does NOT restart.
- **Stealth mode**: suppresses brightness updates from a9 notifications. On fire, temporarily sets brightness=100 for the heat packet, restores on next a9.
- **SettingsReceived guard**: b9 uses safe defaults (light=0x1a, brightness=50, haptic=true, autoOff=15) until the first a9 arrives, to avoid clobbering device state.
- **Mode/profile cooldowns**: 2s suppression of a5/a9 mode/profile echoes after sending b5/b9 to avoid UI flicker.
- **Optimistic fire/stop**: `startHeat()`, `stopHeat()`, and `stealthFire()` update `heating` state BEFORE the BLE write completes. The UI flips instantly instead of waiting ~1.5s for the device a9 echo. `handleFire` in App.tsx is also fire-and-forget (no `await`).
- **Stealth toggle non-blocking**: `handleToggleStealthFire` does not `await` `setBrightness()` — the brightness BLE write is fire-and-forget so the fire button is never blocked.
- **Auto-connect guarded by `_scanning` flag**: `startBackgroundScan()` checks `autoconnect` localStorage BEFORE setting `_scanning = true`. `_runScanLoop()` sets `_scanning = false` on early exit. Device-discovery loop also checks `_pickerOpen` and `_userDisconnected` (was only checked in GATT connection loop). Toggle-ON calls `startBackgroundScan()`.
- **Auto-connect localStorage check**: Uses `!== '1'` (not `=== '0'`) so that a missing key (null/never toggled) is treated as OFF. All 6 guard points in `bluetooth.ts` use this pattern. The App UI initializes the toggle to `false` when the key doesn't exist.
- **Lazy-loaded drawers**: StatsDrawer, LightDrawer, and ProfileShare use `React.lazy` + `Suspense` — their code loads on first open, not on page load. Main chunk ~3.4% smaller.
- **React.memo on DeviceCurvePanel**: skips re-renders when props haven't changed.
- **Profile share codec**: 19 bits per profile (9-bit temp-300, 7-bit hold, 3-bit mode) packed into 12-byte main block. Curve points: 2 bytes each (9-bit tempF-250, 7-bit timeSecs), preceded by count byte (variable-length format, no padding). Legacy 12-byte fixed format also supported for backward compat.

## Known Gotchas & Bugs

- **0° readings / 0% battery**: Device FW occasionally reports zero values. Ignore and keep last valid readings.
- **150ms delays in `handleImportProfile`** (App.tsx line 188-199): Rapid sequential b3 → b5 → b7 → ba/bb writes can corrupt device data if too fast.
- **Auto-connect requires Chrome flags**: `chrome://flags/#enable-web-bluetooth-new-permissions-backend` + `chrome://flags/#enable-experimental-web-platform-features`. Without these, `navigator.bluetooth.getDevices()` returns nothing.
- **`_scanning` flag**: `startBackgroundScan()` now checks `autoconnect` localStorage before setting `_scanning = true`. If the flag gets stuck at `true` (e.g., from an early return), toggle auto-connect OFF→ON to reset it.
- **Switch Go UUID probe**: Confirmed via `switch-go-uuid-test.html` standalone page. The Go advertises `000055e4-...` but uses `55535343-...` service + `49535343-...` chars. Does NOT expose the advertised UUID as a real GATT service. Device explorer page still at project root for future re-testing.
- **Celsius byte overflow**: The C byte in curve points overflows above ~536°F (282°C), but the device reads temp from Fahrenheit bytes only, so this is cosmetic. The codec still writes it correctly.
- **Write queue**: All commands serialize through `writeQueue` — be careful not to skip it for bulk writes.
- **Hold protection**: 3s guard after hold entry ignores notification-driven hold exit (the entry sequence does stop→mode→temp→start, which could prematurely cancel hold).
- **Tauri native BLE**: The `bluetooth-native.ts` file mirrors `bluetooth.ts` but uses `@mnlphlp/plugin-blec`. It is loaded only in Tauri builds. The proxy in `services/index.ts` auto-detects Tauri at runtime.
- **Per-profile state**: aa/ab handlers store curves per-profile (not just active profile). Same for a3/a5/a7. All handlers merge into the `profileTemps`/`profileModes`/`profileHoldTimes`/`profileCustomCurves` records.
- **On connect, device sends a3×5, a5×5, a7×5 in a burst**. The app waits for a9ReceivedCount >= 1 and a3ReceivedCount >= 5 (or 8s timeout) before showing profile UI.

## State & Data Flow

```
BLE notification → bluetooth.ts handleNotification()
  → updateState(partial) → stateCallback(partial)
    → useDevice setState(...prev, ...partial)
      → React re-render
```

DeviceState type: see `bluetooth.ts:82-107` or `bluetooth.ts:109-134` for initialState.

Key state fields:
- `temperature` / `targetTemp` — current and target in °F
- `heating` / `countdown` — session state
- `heatMode` — active mode (0xa1-0xf1)
- `profile` — active profile (1-5)
- `profileTemps` / `profileModes` / `profileHoldTimes` / `profileCustomCurves` — per-profile settings (Records keyed by profile number)
- `lightMode` — active light mode value
- `brightness` / `haptic` / `autoShutOff` — settings
- `holdActive` — hold lock state
- `a9ReceivedCount` / `a3ReceivedCount` — counters for profile loading detection

## Coding Conventions

- CSS per component (App.css is the main stylesheet; inline styles avoided)
- BEM-like class names (`.fire-btn`, `.fire-btn-heating`, `.drawer-slider-row`, `.light-mode-btn`, `.info-btn`)
- Mobile-first responsive: breakpoints at 600px (tablet), 380px (small phone)
- No TypeScript strict mode, but prefer explicit types
- Monorepo-style: `@dr-dabber-switch2-custom/web` package name
- localStorage keys prefixed with `switch2_`
- Use `useCallback` for all handlers to minimize re-renders
- No external state management — React state + BLE notification callbacks

---

# Capacitor Android App

Native Android wrapper via Capacitor 8.4. Adds BLE reliability, auto-update, and background operation vs the web version.

## Quick Start

```bash
npm run build:android        # debug APK → dist-updates/apks/
npm run build:android:release # release APK (requires signing)
```

Build outputs to both `android test/` and `dist-updates/apks/`.

## JDK Requirement

Gradle 8.14.3 + AGP 8.13 need **JDK 17-21** (21 preferred). A newer JDK fails with
a misleading Groovy error before compiling anything:

```
BUG! exception in phase 'semantic analysis' in source unit '_BuildScript_'
Unsupported class file major version 69
```

Major version → JDK: `69`=25, `68`=24, `67`=23, `66`=22, `65`=21, `61`=17.

`scripts/find-jdk.mjs` resolves the JVM instead of trusting whatever `JAVA_HOME`
happens to be, and both `release.mjs` and `build-capacitor.mjs` pass it to
gradlew as `JAVA_HOME`. Search order: `ANDROID_JAVA_HOME` → `JAVA_HOME_*` →
Android Studio's bundled JBR → vendor install dirs → existing `JAVA_HOME`. Each
candidate is verified by actually running `java -version`; out-of-range ones are
listed in the error so you can see what you have.

Override with `set ANDROID_JAVA_HOME=C:\path\to\jdk-21`. An explicit override is
never silently ignored — if it's unusable the build fails rather than quietly
using a different JDK.

The check runs in `release.mjs` **preflight**, before the version bump, so a
missing JDK can't leave build.gradle bumped with no APK to match.

## Directory Layout

```
capacitor/
  android/
    app/
      build.gradle                     — versionCode, versionName, deps
      src/main/
        AndroidManifest.xml            — activity, FileProvider, permissions
        res/
          drawable/splash.png          — startup splash (cat icon from public/pfp.webp)
          drawable/ic_launcher_background.xml
          drawable-v24/ic_launcher_foreground.xml
          mipmap-*/ic_launcher*.png    — launcher icon at all densities
          values/styles.xml            — AppTheme, NoActionBarLaunch theme
          values/strings.xml           — app_name, title_activity_main
          xml/file_paths.xml           — FileProvider cache-path for APK install
        java/com/skrunk/dabber/
          MainActivity.java            — registers ApkInstallerPlugin via initialPlugins
          ApkInstallerPlugin.java      — native ACTION_VIEW intent for APK install
  capacitor.config.ts                  — appId, appName, BLE display strings
dist-updates/
  latest.json                          — version check endpoint (served by IONOS)
  apks/skrunkcontrollerv{version}.apk  — downloadable APK files
  altstore.json                        — iOS AltStore source (placeholder)
testing/                               — web builds (decimal versions: 4.1, 4.2...)
  {version}/
    index.html
    assets/
    .htaccess
```

## Android Native Plugin: ApkInstallerPlugin

Registered in `MainActivity.onCreate()` via:
```java
initialPlugins.add(ApkInstallerPlugin.class);
super.onCreate(savedInstanceState);
```
**Must add to `initialPlugins` BEFORE `super.onCreate()`** — `registerPlugin()` after super adds to the builder after `create()` already consumed it.

The plugin (`ApkInstallerPlugin.java`):
- Reads `filePath` from JS call
- If `content://` URI → use directly
- If `file://` URI → convert to `content://` via `FileProvider.getUriForFile()`
- Fires `ACTION_VIEW` with `application/vnd.android.package-archive` MIME + `FLAG_GRANT_READ_URI_PERMISSION`
- Requires `REQUEST_INSTALL_PACKAGES` permission + FileProvider in manifest

## In-App Update Flow

1. `checkForUpdate()` in `update.ts` fetches `https://update.skrunk.org/latest.json`
2. Compares `remote.versionCode > currentVersionCode` (from `App.getInfo().build`)
3. If newer, shows `UpdateDialog` → user presses Update
4. `downloadAndInstall()` streams APK via `fetch`, converts to base64, writes to `Directory.Cache` via `@capacitor/filesystem`
5. Calls `ApkInstaller.install()` which triggers the native Android package installer
6. User taps Install → app updates → next launch sees no update prompt

`latest.json` schema (current: versionCode 6, versionName 1.1.4):
```json
{ "versionCode": 6, "versionName": "1.1.4",
  "apkUrl": "https://update.skrunk.org/apks/skrunkcontrollerv1.1.4.apk",
  "changelog": "..." }
```

Must keep `versionCode` and `versionName` in sync with `capacitor/android/app/build.gradle`. If they drift, the update loop triggers every launch.

## BLE on Capacitor (Web vs Native)

The service proxy in `services/index.ts` auto-detects Capacitor at runtime:
- **Web (`bluetooth.ts`)**: Uses Web Bluetooth API (`navigator.bluetooth`) — active in browser
- **Capacitor (`bluetooth-capacitor.ts`)**: Uses `@capacitor-community/bluetooth-le` native plugin — active in APK

Both implement `IBluetoothService` and share the same command/notification logic. The Capacitor version adds `_userDisconnected` flag to prevent stale disconnect events from killing new connections.

## Splash Screen

Single `drawable/splash.png` (cat icon from `public/pfp.webp`, resized to 1080×1920). No orientation-specific variants. The `AppTheme.NoActionBarLaunch` theme sets `android:background="@drawable/splash"`.

**Theme gotcha**: Activity theme must NOT use `Theme.SplashScreen` as parent — some launchers (Sony Xperia) will hide the app from the app drawer. Use `Theme.AppCompat.DayNight.NoActionBar` instead.

## Known Gotchas (Capacitor)

- **Switch Go UUIDs**: Capacitor's `bluetooth-capacitor.ts` was using wrong char UUIDs (`5833ff02-...` / `5833ff03-...`) for Switch Go. Fixed to `49535343-8841-...` / `49535343-1e4d-...` (confirmed via BLE probe). Service UUID was correct.
- **Plugin registration**: Custom native plugins must be added to `initialPlugins` list in `MainActivity.onCreate()` BEFORE `super.onCreate()`. Adding via `registerPlugin()` after super does nothing — the bridge builder is already consumed.
- **capacitor.plugins.json**: Auto-generated by `npx cap sync`, lists only npm plugins. Custom source plugins added via `initialPlugins` take precedence.
- **Splash theme**: Don't use `Theme.SplashScreen` parent on the main activity — Sony Xperia launcher hides the app.
- **Splash images**: Only one `drawable/splash.png` is needed. Orientation/density variants have been removed.
- **Promo popup**: The "Get the Native App" popup for Android web visitors is gated behind `!isNativeApp` check (using `window.Capacitor.isNativePlatform()`), so it never renders inside the APK.
- **Default launcher icon**: Capacitor ships with a white-on-white adaptive icon (white robot on `#FFFFFF` background). On light-themed launchers this is invisible. Replace the mipmap/* PNGs with a real icon.
- **`_userDisconnected` flag**: Only cleared in `connect()` after the new BLE connection's callback is registered. `handleDisconnect` returns early without clearing state when flag is set, preventing stale device disconnect events from killing the new connection.
