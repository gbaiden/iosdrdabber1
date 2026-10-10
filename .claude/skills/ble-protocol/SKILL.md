---
name: ble-protocol
description: Dr Dabber Switch 2 & Switch Go BLE protocol reference — service/char UUIDs, write commands, notification formats, write queue, curve encoding, auto-connect flow. Load when working with bluetooth.ts, bluetooth-capacitor.ts, or useDevice.ts.
---

## Key Files

- `src/services/bluetooth.ts` — Web Bluetooth implementation (all BLE commands, notification handlers, write queue)
- `src/services/bluetooth-capacitor.ts` — Capacitor native BLE (mirrors bluetooth.ts via @capacitor-community/bluetooth-le)
- `src/services/index.ts` — IBluetoothService interface + proxy (auto-detects Capacitor vs web at runtime)
- `src/hooks/useDevice.ts` — React hook wrapping bluetoothService, exposes state + actions

## BLE UUIDs

### Switch 2
- Advertised & Service: `0000fee7-0000-1000-8000-00805f9b34fb` (Telink)
- Write: `0000fec1-0000-1000-8000-00805f9b34fb`
- Notify: `0000fec2-0000-1000-8000-00805f9b34fb`

### Switch Go (confirmed via BLE probe)
- Advertised: `000055e4-0000-1000-8000-00805f9b34fb` (for Chrome picker filtering only)
- Internal Service: `55535343-fe7d-4ae5-8fa9-9fafd205e455`
- Write: `49535343-8841-43f4-a8d4-ecbe34729bb3`
- Notify: `49535343-1e4d-4bd9-ba61-23c647249616`

CRITICAL: The Go does NOT expose the advertised UUID as a real GATT service. `optionalServices` in Web Bluetooth `requestDevice()` must NOT include the advertised UUID — it breaks Chromium.

## Write Commands

All fire-and-forget via serialized promise queue (`writeQueue`). Each write waits for previous to complete. Queue is per-connection, resets on disconnect.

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

Profile writes (b3/b5/b7) target specific profile (1-5). b9 targets active profile.

## b9 Byte Layout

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

## Sync Byte in b3

```
sync = temp >= 496 ? temp - 256 : temp - 196
```

Maps 250-650 range into small offset from base. Only used internally — main temp bytes are authoritative.

## Sync Byte in b3

## Curve Write Flow

`b5(0xf1)` → 100ms delay → `ba` → 100ms delay → `bb`

Each curve point = 5 bytes: `[F_hi, F_lo, 0x00, C_deg, timeSecs]`. Unused slots zero-filled. Celsius byte overflows above ~536°F (282°C) but device reads temp from Fahrenheit bytes only — cosmetic.

## Notifications

Format: `[cmd, len, ...payload..., cmd]`

| Cmd | Len  | Trigger | Payload |
|-----|------|---------|---------|
| a9  | 17-19 | Periodic status (~1s while heating) | `[a9, len, ?, profile, ?, ?, lightMode, ?, autoShutOff, mode, temp_hi, temp_lo, ?, countdown, haptic, ?, battery, ?, brightness(opt)]` |
| a2  | 19   | Stats (on connect + after heat ends) | profile temp, total cycles, etc. |
| a2  | 11   | Total time | `[a2, 09, sec24, sec16, sec8, sec0, ?, ?, ?, a2]` |
| a3  | 5    | Profile temp echo (5 packets on connect) | `[a3, 03, profile, temp_hi, temp_lo]` |
| a5  | 4    | Mode echo (5 on connect, plus on change) | `[a5, 02, profile, mode]` |
| a7  | 6    | Hold time echo (5 on connect) | `[a7, 04, profile, 00, seconds, a7]` |
| aa  | 19   | Curve pts 1-3 echo | per-profile curves |
| ab  | 19   | Curve pts 4-6 echo | per-profile curves |

On connect, device bursts a3×5, a5×5, a7×5, aa/ab (curves), then periodic a9. App waits for a9ReceivedCount >= 1 AND a3ReceivedCount >= 5 (or 8s timeout) before showing profile UI.

## Key Architecture Decisions

- **Hill (0xe1) / Valley (0xd1) swapped** from original repo to match official app. HEAT_MODE_NAMES reflects this.
- **Light mode byte** at index 6 in b9. LIGHT_MODES: Stealth=0x00, 8 solid colors 0x02-0x09, 13 themes 0x0a-0x1c.
- **SettingsReceived guard**: b9 uses safe defaults (light=0x1a, brightness=50, haptic=true, autoOff=15) until first a9 arrives.
- **Optimistic fire/stop**: `startHeat()`, `stopHeat()`, `stealthFire()` update `heating` state BEFORE BLE write completes. UI flips instantly. `handleFire` in App.tsx is fire-and-forget (no await).
- **Mode/profile cooldowns**: 2s suppression of a5/a9 mode/profile echoes after sending b5/b9 to avoid UI flicker.
- **Auto-connect guarded by `_scanning` flag**: checks `autoconnect` localStorage (`!== '1'` pattern) BEFORE setting `_scanning = true`. Toggle OFF→ON resets stuck flag.
- **Stealth mode**: suppresses brightness updates from a9. On fire, temporarily sets brightness=100, restores on next a9.
- **Hold**: saves pre-hold mode + target, stops heat, switches to Steady at current actual temp, restarts heat. On exit: stops heat, restores mode + temp, does NOT restart.

## Known Gotchas

- **0°/0% readings**: Device FW occasionally reports zero values. Ignore, keep last valid.
- **`setProfileTemperature`** clamps at 650°F (same as all other temp setters). The b3 packet + sync-byte formula (`temp >= 496 ? temp - 256 : temp - 196`) support up to 650.
- **150ms delays in `handleImportProfile`** (App.tsx ~line 188-199): Rapid sequential b3 → b5 → b7 → ba/bb writes can corrupt device data if too fast.
- **Auto-connect requires Chrome flags**: `chrome://flags/#enable-web-bluetooth-new-permissions-backend` + `chrome://flags/#enable-experimental-web-platform-features`. Without these, `navigator.bluetooth.getDevices()` returns nothing.
- **`_scanning` flag**: If stuck at true (early return), toggle auto-connect OFF→ON to reset.
- **Per-profile state**: aa/ab handlers store curves per-profile. Same for a3/a5/a7. All merge into `profileTemps`/`profileModes`/`profileHoldTimes`/`profileCustomCurves` records.
- **Capacitor `_userDisconnected` flag**: Only cleared in `connect()` after new BLE connection callback registered. `handleDisconnect` returns early when flag set, preventing stale disconnect events.