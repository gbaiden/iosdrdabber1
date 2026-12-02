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
    bluetooth-capacitor.ts — native BLE service, used by the phone apps AND the desktop app
    ble-client.ts       — picks the BleClient: Capacitor plugin (phones) or ble-tauri.ts (desktop)
    ble-tauri.ts        — BleClient stand-in over src-tauri's native BLE, plus the desktop device picker
    profileCodec.ts     — encode/decode share codes, validateCurve() for temp/time clamping
  hooks/
    useDevice.ts        — React hook wrapping bluetoothService, exposes state + all actions
  components/
    DeviceCurvePanel.tsx — custom heat curve editor (max 6 points, per-profile or device-wide)
    LightDrawer.tsx      — the inside of the Lights sheet (brightness, stealth toggle, colour swatches)
    StatsDrawer.tsx      — the inside of the Stats sheet (stat tiles)
    ProfileShare.tsx     — profile export/import modal with curve support — lazy loaded
    Dialog.tsx           — the one popup every dialog is built from (see "UI building blocks")
    Sheet.tsx            — the floating panel Settings / Lights / Stats open in
src-tauri/              — Windows/macOS app (Tauri); src/ble.rs is the btleplug BLE layer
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
| b3  | 0x08 | Set profile temp | `[b3, 08, profile, F_hi, F_lo, C_hi, C_lo, b3]` |
| b5  | 0x05 | Set heat mode | `[b5, 05, profile, mode, b5]` |
| b7  | 0x06 | Set hold time | `[b7, 06, profile, sec_hi, sec_lo, b7]` |
| b9  | 0x14 | Fire/stop/add-time + all settings | `[b9, 14, 00, profile, 00, 01, lightMode, 01, autoShutOff, unit(0x0f\|0x0c), heat(0xaa\|0x00), haptic(0xaa\|0x00), extendCount, brightness, offset, 00, 00, 00, 00, b9]` |
| ba  | 0x13 | Custom curve points 1-3 | `[ba, 13, profile, pt1(5bytes), pt2(5bytes), pt3(5bytes), ba]` |
| bb  | 0x13 | Custom curve points 4-6 | `[bb, 13, profile, pt4(5bytes), pt5(5bytes), pt6(5bytes), bb]` |
| c6  | 0x04 | Cleaning assist | `[c6, 04, 0xaa\|0x00, c6]` |

Each curve point = 5 bytes: `[F_hi, F_lo, C_hi, C_lo, timeSecs]`. °C is
`floor((F - 32) * 5 / 9)`, 16-bit, the same as the official app (see "°C next to
°F" below).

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
9      unit     0x0f=°F, 0x0c=°C (the rig's display unit, SW2-261202+;
                 older firmware: always 0x0f)
10     heat     0xaa=heating, 0x00=stopped
11     haptic   0xaa=on, 0x00=off
12     extend   +10s presses this session (0-9)
13     brightness 0-100
14     offset   quick adjust, signed °F, the TOTAL not the change
                 (+5=05, -5=fb, -10=f6). SW2-261202+ only; 0 otherwise.
                 The official app's stop packet still carries it.
15-18  0x00     padding
19     0xb9     footer
```

### °C next to °F (b3/a3 and curve points)

What used to be called the b3 "sync" bytes are the same temp in °C, 16-bit,
floored: 524 F -> 273, 525 F -> 273, 460 F -> 237 (captured off the official
app on SW2-261202). The old formula here (`temp >= 496 ? temp - 256 : temp -
196`) wrote wrong °C (525 F stored as 269). `celsiusOfF()` in
`services/rigUnits.ts` is the one place it's worked out, for every firmware.
°F stays the source of truth; the app shows °C to the nearest 0.5, like the
official app (display only, so every rig gets it).

### Sending Curve Points (ba/bb)

Flow: `b5(0xf1)` → 100ms delay → `ba` → 100ms delay → `bb`.

Both ba and bb use 5 bytes per point. Unused slots are zero-filled.

### Notifications

All notifications echo from device. Format: `[cmd, len, ...payload..., cmd]`.

| Cmd | Len  | Trigger | Payload |
|-----|------|---------|---------|
| a9  | 17-19 | Periodic status (every ~1s while heating) | `[a9, len, offset, profile, ?, ?, lightMode, heat, autoShutOff, mode, temp_hi, temp_lo, unit, countdown, haptic, extend, battery, charging, brightness(opt)]` |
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
- **Do NOT detect the legacy curve format by tail length.** The original code called it legacy when the tail was exactly `customCount * 12` bytes. A counted tail is `customCount + 2 * totalPoints`, which hits the same number whenever `totalPoints = 5.5 * customCount` — two Custom profiles holding 5 and 6 points is 24 bytes either way. Real codes were read one byte out of phase and decoded to noise (a point at 117s inside a 6s curve). `readCurveBlocks()` now parses as counted and requires an exact fit (every count byte 0-6, tail consumed to the last byte), falling back to legacy only when that fails. Verified exhaustively over all 16806 slot/point-count combinations, plus a hand-built legacy code.

## Known Gotchas & Bugs

- **0° readings / 0% battery**: Device FW occasionally reports zero values. Ignore and keep last valid readings.
- **150ms delays in `handleImportProfile`** (App.tsx line 188-199): Rapid sequential b3 → b5 → b7 → ba/bb writes can corrupt device data if too fast.
- **Auto-connect requires Chrome flags**: `chrome://flags/#enable-web-bluetooth-new-permissions-backend` + `chrome://flags/#enable-experimental-web-platform-features`. Without these, `navigator.bluetooth.getDevices()` returns nothing.
- **`_scanning` flag**: `startBackgroundScan()` now checks `autoconnect` localStorage before setting `_scanning = true`. If the flag gets stuck at `true` (e.g., from an early return), toggle auto-connect OFF→ON to reset it.
- **Switch Go UUID probe**: Confirmed via `switch-go-uuid-test.html` standalone page. The Go advertises `000055e4-...` but uses `55535343-...` service + `49535343-...` chars. Does NOT expose the advertised UUID as a real GATT service. Device explorer page still at project root for future re-testing.
- **SW2-261202 (Dec 2026) firmware**, gated on `isDec2026()` (`services/rigUnits.ts`); an older rig, or one whose firmware hasn't been read yet, gets exactly the old packets:
  - a9 byte 12 is the rig's unit; with 0x0c the live temp (bytes 10-11) is whole °C, converted to °F for state. The °F/°C toggle follows the rig and writes b9 byte 9. Older firmware: the toggle is app-only.
  - Quick adjust: a9 byte 2 is the session's offset (signed °F, also changed by the rig's own buttons, reset to 0 when the session ends). The -/+ beside Target shift the running session 5 °F (to ±50) via b9 byte 14 (`nudgeTemp()`); a session always starts at 0. Older firmware: -/+ stay hidden while firing. Remote API: `quick_adjust`.
  - Lights: Christmas themes (0x12, 0x13, 0x22-0x25). The official app dropped the Halloween ones (0x1d-0x21) from its picker, but the rig still runs them, so we keep them. `lightModeUsable()` is the check (`maxFirmware` exists for a theme a firmware really removes). Older rigs see only Christmas locked with an update note. Calm (0x01) is in the official app's name list but not its picker; we show it, with placeholder colours.
  - Full capture: project doc `claude/firmware-261202-capture.md`.
- **Write queue**: All commands serialize through `writeQueue` — be careful not to skip it for bulk writes.
- **Hold protection**: 3s guard after hold entry ignores notification-driven hold exit (the entry sequence does stop→mode→temp→start, which could prematurely cancel hold).
- **Desktop app (Tauri)**: there is no separate desktop BLE service. `src-tauri/src/ble.rs` (btleplug) exposes commands shaped like the Capacitor BluetoothLe plugin, `ble-tauri.ts` wraps them as a BleClient, and `services/index.ts` loads `bluetooth-capacitor.ts` when it sees `window.__TAURI_INTERNALS__`. Scans report live advertisements only (btleplug's `peripherals()` also lists devices seen earlier that may be off, so it is never used to decide the rig is there). Built by `.github/workflows/desktop.yml`, unsigned.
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

## UI building blocks (Nov 2026 polish pass)

Use these instead of writing a new popup, panel or button style. The CSS for
all of it is the `POLISH (Nov 2026)` block at the end of `App.css`.

- **`Dialog`** (`components/Dialog.tsx`): every popup. Props: `title`,
  `actions` (the buttons), `stackActions`, `onClose`, `keepOnBackdrop`,
  `className`. `onClose` runs on Escape and on a click outside the box; leave
  it out for a popup that must be answered with its own buttons (cleaning in
  progress, an import writing to the rig). `keepOnBackdrop` keeps Escape but
  ignores outside clicks, for popups where closing is a real answer (support
  skrunkle, "Is this your rig?", update). Tab is trapped inside and focus goes
  back to whatever opened it. The old `disclaimer-*` / `clean-*-btn` classes
  are gone.
- **`Sheet`** (`components/Sheet.tsx`): Settings, Lights and Stats. It floats
  over the controller (never pushes it down): a panel under the header icons
  above 600px wide, a bottom sheet with a backdrop at 600px and under. Closes on
  Escape, its X, and any click outside. The header icons that open sheets
  carry `data-sheet-toggle` so that outside-click check leaves them alone.
  Inside a sheet use `.set-group-label` for a section heading and `.set-row`
  (`.set-row-slider` for a label + slider) for each setting.
- **Buttons**: `.btn` plus `.btn-primary` (white), `.btn-secondary` (grey) or
  `.btn-danger` (red); add `.btn-sm` for the 34px size. Primary goes first.
- **One toggle, one slider, one text box**: `.toggle-switch` (the checkbox is
  invisible on top of it, so it still takes focus and the keyboard),
  `.set-slider`, `.text-input`. All neutral white. The profile colour is the
  only accent on the controller and purple (`--social`) is Social's.
- **Messages**: an error from `useDevice` shows as a `.toast` that clears
  itself after 7s. `.banner` is for something that should stay on the page.
- **Icons**: SVGs from `components/Icons.tsx`, not emoji. The Halloween
  decorations are the exception.
- **Tokens** (`:root` in the POLISH and REDESIGN blocks): text sizes
  `--fs-xs` 11, `--fs-sm` 12, `--fs-base` 13, `--fs-md` 14, `--fs-lg` 15,
  `--fs-xl` 16, `--fs-2xl` 18, `--fs-3xl` 22; radii `--r-sm` 6, `--r-md` 10,
  `--r-lg` 16, `--r-pill`; colours `--text` / `--muted` / `--faint`,
  `--surface` / `--surface-2` / `--raised`, `--line` / `--line-strong` /
  `--line-bright`, `--fill-1..3`, `--danger*`, `--ok`, `--warn*`; motion
  `--dur` and `--ease`. Reach for these before a raw px or colour value.
- **Text**: sentence case for titles, labels and buttons ("Cleaning assist",
  "Apply to device"). The support skrunkle popup is lowercase on purpose.
- **Keyboard focus and pressed states** are global rules at the end of the
  POLISH block (`:focus-visible` outline, `:active` scale). Don't add
  `outline: none` to a button.
- **Support popup**: shows once, after 3 finished sessions
  (`SUPPORT_AFTER_SESSIONS` in App.tsx, counted in `switch2_sessions_done`),
  never mid-session.
- **Header**: the connection chip only renders while connected. Disconnected,
  the Switch 2 / Switch Go buttons on the connect screen are the only way in;
  there is no "Select device" popup any more.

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
  latest.json                          — version check endpoint (served by the cPanel host; IONOS is only the domain registrar)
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

---

# Device Info & Naming

The rig stores its own name, serial and model. **Verified against hardware** by
tapping the official web app's BLE traffic on a real Switch 2 (Sept 2026) — the
earlier version of this section was wrong, and the correction matters.

## Reading — the rig pushes c1-c4 on connect, unsolicited

Right after the `b1` time sync, before anything else is written, four
notifications arrive in the connect burst:

| Cmd | Len | Payload | Meaning |
|-----|-----|---------|---------|
| c1 | 0x14 | 17 bytes | name, chars 0-16 |
| c2 | 0x0f | 12 bytes | name, chars 17-28 |
| c3 | 0x0b | 8 bytes | **serial number** |
| c4 | 0x0b | 8 bytes | model string |

Raw, from the capture:

```
c1 14 53 6b 72 75 6e 6b 20 53 77 69 74 63 68 00 00 00 00 c1   "Skrunk Switch"
c2 0f 00 00 00 00 00 00 00 00 00 00 00 00 c2                  (rest of name, empty)
c3 0b 32 35 35 37 30 30 30 36 c3                              "25570006"
c4 0b 53 77 69 74 63 68 20 32 c4                              "Switch 2"
```

Same framing as every other packet: `[cmd, len, ...payload, cmd]`, where `len`
counts the whole packet, so payload length is `len - 3`. Pad with trailing NULs.
This is the `c = d - 0x10` echo pairing (`c1`/`d1`, `c3`/`d3`) seen elsewhere as
`a3`/`b3` and `aa`/`ba` — but these four are **not** echoes of anything. In the
capture the only prior write was `b1`; the app never sent `d3`, and `c3` came
anyway. Nothing needs to be requested.

## Reading — standard GATT, which does NOT work on the web

Device Information Service `0000180a-0000-1000-8000-00805f9b34fb`:

| What | UUID | Web? |
|------|------|------|
| Device name | `00002a00-...` | no (Generic Access is blocklisted) |
| Model number | `00002a24-...` | yes |
| **Serial number** | `00002a25-...` | **NO — blocklisted** |
| Hardware revision | `00002a27-...` | yes |
| Software revision | `00002a28-...` | yes |
| Manufacturer | `00002a29-...` | yes |

Battery Service `0000180f-...`, level at `00002a19-...`.

`0x2a25` (Serial Number String) is on the [Web Bluetooth blocklist] as a full
exclude, for fingerprinting reasons. Chrome does not merely fail the read — it
omits the characteristic from `getCharacteristics()` entirely, so a probe looks
exactly like "this rig has no serial". In the capture, the Device Information
Service returned only `2a24, 2a27, 2a28, 2a29`.

That is why `getDeviceSerial()` reads `c3` and not GATT. The vendor
characteristic `0000fec2-...` is not on any blocklist, so the same code path
works on web and on native, and the two service implementations stay identical.

[Web Bluetooth blocklist]: https://github.com/WebBluetoothCG/registries/blob/master/gatt_blocklist.txt

Battery still comes from the `a9` notification rather than `0x2a19`.

## Writing the name — two packets, d1 then d2, 100ms apart

Name is up to **29 characters**, split across two writes:

| Cmd | Len | Packet |
|-----|-----|--------|
| d1 | 0x14 | `[d1, 14, name[0..16] (17 bytes), d1]` |
| d2 | 0x0f | `[d2, 0f, name[17..28] (12 bytes), d2]` |

Characters past the end of the string zero-fill (`charCodeAt(n) || 0`).
Writing the name produces `c1`/`c2` echoes back — confirmed in the capture.

`d3` (serial) and `d4` (model) exist in the official bundle as the same shape,
but were never exercised in the capture, so the write side of those two is
unverified. Don't write them: the serial is the rig's identity, and this app
only ever reads it.

**Byte collision worth knowing:** `0xd1` is also the **Valley** heat mode VALUE
inside a `b5` packet. As a packet header it means "set device name"; as a mode
byte inside b5 it means Valley. No real conflict — different position, different
meaning — but they look identical in a hex dump.

## Preset names

The official app picks a random default from a fixed list, so a rig may already
carry one: Sir Dabs-a-Lot, The Puffinator 3000, Dab Vader, Switch McRipface,
The Dank Engine, R2-Dab2, Glob Goblin, Turbo Toke 2.0, The Dabfather, Dabtron
9000, Globby Bryant, Nebula Drip, The Terp Lord, Lil Heatstroke, Dr.
Dabbenstein's Monster, Dabraham Lincoln, The Terpenator, Hitbot 9000, Dabzilla²,
and about twenty more.

Not protocol, but it means "the name on the rig" is usually something the user
either chose or was given, rather than a bare model string.

---

# The connect burst — everything a Switch 2 sends, verified

Captured live off the official web app, Sept 2026, one Switch 2, from subscribe
to idle. Every distinct `cmd/len` pair that arrived:

| Cmd | Len | Count | Meaning |
|-----|-----|-------|---------|
| `a1` | 0x09 | 1 | echo of the `b1` time sync |
| `a2` | 0x13 | 1 | stats block A — lifetime counters |
| `a2` | 0x0b | 1 | stats block B |
| `a2` | 0x0d | 1 | stats block C |
| `a3` | 0x08 | 5 | profile temp + hold, one per profile |
| `a5` | 0x05 | 5 | profile heat mode, one per profile |
| `a7` | 0x06 | 5 | profile something-else, one per profile |
| `a9` | 0x14 | 924 | live state — streams continuously while connected |
| `aa` | 0x13 | 5 | custom curve points 1-3, one per profile |
| `ab` | 0x13 | 5 | custom curve points 4-6, one per profile |
| `ad` | 0x06 | 1 | RGB slot 1 — payload `ff 00 00` |
| `ae` | 0x06 | 1 | RGB slot 2 — payload `00 ff 00` |
| `af` | 0x06 | 1 | RGB slot 3 — payload `00 00 ff` |
| `c1`-`c4` | — | 1 ea | name / serial / model, see above |

Two things worth pulling out:

- **`a2` comes in three different lengths, and we only handle two.**
  `bluetooth.ts` branches on total length: 19 (`0x13`, the main counters) and
  11 (`0x0b`, total seconds). The 13-byte `0x0d` variant is dropped on the
  floor. Its payload is five 16-bit values — from the capture,
  `0085 0015 0005 001a 0071` = 133, 21, 5, 26, 113. Five numbers, five
  profiles, so per-profile use counts is the obvious guess, but it IS a guess:
  nothing has been done to confirm it. Worth capturing a second rig before
  building anything on it.
- **`a9` is 99% of all traffic.** It is the only packet that repeats, so any
  per-notification work (state diffing, React updates) is on a hot path.

The `ad`/`ae`/`af` triple is pure red, green, blue in order, which reads as the
stored light colours rather than anything live. Not currently used here.

---

# Remote control API (branch `remote-control`)

Lets people drive their own rig from scripts, Home Assistant, OBS and Stream
Deck through the app. Full write-up: project doc `claude/remote-control.md`
and `docs/remote-api.md`. Public docs page: `site/api-body.html` -> `/api`.

```
caller --API key--> supabase/functions/rig-api --> remote_commands row
  --Realtime (+2.5s sweep)--> app: src/remote/useRemoteControl.ts
  --> runRemote() in src/remote/executor.ts (the button rules) --> rig
app --remote_publish_state every 1s--> remote_state
readers --remote_read_state(key)--> remote_state   (database read, not an edge call)
```

- **Rule:** the API does exactly what the app's buttons allow, nothing more.
  While firing, set_temperature / set_mode / set_curve / set_hold_time /
  set_profile are refused for every profile (`HEAT_LOCKED` in executor.ts).
  Add any new command there, with the same limits and `disabled` condition as
  its button; refuse with a reason, never clamp.
- SQL: part31 (tables, RLS, claim within 6s), part32 (prune every 15 min),
  part33 (`remote_read_state`), part34 (500 calls/account/day).
- `rig-api` must be deployed with JWT verification off (callers send an API
  key, not a login).
- Free plan: 500k edge calls a month. Only commands and GET /v1/state use
  them; everything that reads state often (overlays, Stream Deck, OBS script,
  tester, docs' Home Assistant example) uses `remote_read_state` with the
  public anon key.
- UI: Social > Profile > Advanced (`src/components/SocialRemote.tsx`), per
  device switch in `src/remote/enabled.ts` (`switch2_remote_enabled`).
- **Paid access (part35):** making keys needs a row in `api_access`. Bought via
  a BMC Extra (buymeacoffee.com/skrunkle) whose question asks for the buyer's
  friend code: `supabase/functions/bmc-webhook` (JWT verification off, secret
  `BMC_WEBHOOK_SECRET`, optional `BMC_EXTRA_IDS`) checks `x-signature-sha256`
  and calls `bmc_record()`, which matches the code. Accounts are anonymous, so
  the BMC email can never match; unmatched purchases wait in the admin panel's
  API access tab, which can also give/remove access. Removing access (refund
  or admin) deletes the account's live keys via a trigger, so `rig-api` and
  `remote_read_state` needed no changes. Link + price: `src/services/bmc.ts`.
- Extras: `tools/` (API tester, OBS overlays incl. the cat), `streamdeck/`
  (Elgato plugin, SDK 2.1.2, needs the createRequire banner in build.mjs),
  `site/files/obs-rig-control.py`.
