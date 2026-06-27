# Dr. Dabber Switch 2 — Custom Web App

Web Bluetooth controller for Dr. Dabber Switch 2 (and Switch Go). React + TypeScript + Vite, no backend.

## Quick Start

```bash
npm run dev          # dev server
npm run build        # build to testing/{version} (decimal: 0.1, 0.2...)
npm run build:release # build to release/{version} (1.1, 1.2...)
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
- Service: `0000fee7-0000-1000-8000-00805f9b34fb` (Telink)
- Write: `0000fec1-0000-1000-8000-00805f9b34fb`
- Notify: `0000fec2-0000-1000-8000-00805f9b34fb`
- Switch Go uses different UUIDs (see `discoverService()` in bluetooth.ts)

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
- **Lazy-loaded drawers**: StatsDrawer, LightDrawer, and ProfileShare use `React.lazy` + `Suspense` — their code loads on first open, not on page load. Main chunk ~3.4% smaller.
- **React.memo on DeviceCurvePanel**: skips re-renders when props haven't changed.
- **Profile share codec**: 19 bits per profile (9-bit temp-300, 7-bit hold, 3-bit mode) packed into 12-byte main block. Curve points: 2 bytes each (9-bit tempF-250, 7-bit timeSecs), preceded by count byte (variable-length format, no padding). Legacy 12-byte fixed format also supported for backward compat.

## Known Gotchas & Bugs

- **0° readings / 0% battery**: Device FW occasionally reports zero values. Ignore and keep last valid readings.
- **`setProfileTemperature` clamps at 600°F max** (line 1148), while all other temp setters clamp at 650°F. This is intentional — the device's per-profile temp setting seems capped at 600.
- **150ms delays in `handleImportProfile`** (App.tsx line 188-199): Rapid sequential b3 → b5 → b7 → ba/bb writes can corrupt device data if too fast.
- **Auto-connect requires Chrome flags**: `chrome://flags/#enable-web-bluetooth-new-permissions-backend` + `chrome://flags/#enable-experimental-web-platform-features`. Without these, `navigator.bluetooth.getDevices()` returns nothing.
- **`_scanning` flag**: `startBackgroundScan()` now checks `autoconnect` localStorage before setting `_scanning = true`. If the flag gets stuck at `true` (e.g., from an early return), toggle auto-connect OFF→ON to reset it.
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
