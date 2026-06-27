# Dr. Dabber Switch 2 - Custom Web Controller

Web-based controller for the Dr. Dabber Switch 2 (and Switch Go) using Web Bluetooth. Built with React + Vite + TypeScript.

**For educational purposes only. No warranty. Use at your own risk.**

---

## BLE Protocol

## Service & Characteristics

GATT Service: `0000fec0-0000-1000-8000-00805f9b34fb`

| Role | UUID Suffix | Use |
|------|-------------|-----|
| Write | `0000fec1-...` | Send commands |
| Notify | `0000fec2-...` | Receive status updates |

## Write Commands

All commands are 20 bytes sent to the write characteristic. Format:

```
[cmd_id] [payload...] [cmd_id as checksum byte]
```

The last byte is the command ID again as a simple checksum. Padding bytes between payload end and checksum are 0x00.

### b1 - Time Sync

8 bytes: command ID, length, year (2 bytes BE), month, day, hour, minute, checksum.

```
b1 09 [year_hi] [year_lo] [month] [day] [hour] [minute] b1
```

### b3 - Set Temperature

8 bytes: command ID, length, profile, temperature (2 bytes LE), sync (2 bytes LE), checksum.

```
b3 08 [profile] [temp_lo] [temp_hi] [sync_lo] [sync_hi] b3
```

Temp range: 250-650 F. The sync value is derived from temperature:
- if temp >= 496: sync = temp - 256
- else: sync = temp - 196

This only configures the profile. Use b9 to activate.

### b5 - Set Heat Mode

5 bytes: command ID, length, profile, mode, checksum.

```
b5 05 [profile] [mode] b5
```

Modes:
| ID | Name |
|----|------|
| a1 | Steady |
| b1 | Ascent |
| c1 | Descent |
| d1 | Valley |
| e1 | Hill |
| f1 | Custom |

### b7 - Set Hold Time

6 bytes: command ID, length, 0x01, 0x00, seconds, checksum.

```
b7 06 01 00 [seconds] b7
```

Range: 1-90 seconds.

### b9 - Settings / Control

20-byte multi-purpose command. Manages profile selection, heat start/stop, brightness, haptics, light mode.

```
b9 14 00 [profile] [00] [01] [light_mode] [01] [auto_shutoff] [0f] [heat] [haptic] [add_time] [brightness] [00 00 00 00 00] b9
```

| Byte | Field | Notes |
|------|-------|-------|
| 3 | Profile | 1-5 |
| 6 | Light mode | 0x00-0x1c |
| 8 | Auto shutoff | Minutes |
| 10 | Session control | 0xaa = heating/start, 0x00 = stop |
| 11 | Haptic feedback | 0xaa = on, 0x00 = off |
| 12 | Session extend | Cumulative count 0-9 (+10s each) |
| 13 | Brightness | 0-100 |

To switch profiles: send b9 with the target profile byte. To start heat: set byte 10 = 0xaa. To stop: set byte 10 = 0x00.

### ba / bb - Custom Curve Write

Write custom curve points for Custom heat mode (f1). ba writes points 1-3, bb writes points 4-6.

```
ba 13 [profile] [pt1_temp_hi] [pt1_temp_lo] [00] [pt1_celsius] [pt1_time] [pt2...] [pt3...] ba
bb 13 [profile] [pt4_temp_hi] [pt4_temp_lo] [00] [pt4_celsius] [pt4_time] [pt5...] [pt6...] bb
```

Each point is 5 bytes: temp (2 bytes BE), 0x00, celsius, timeSecs.
- Temp range: 250-650 F
- Time range: 0-90 seconds (cumulative)
- Max 6 points. Unused points = zeroed (00 00 00 00 00).

Must first set mode to custom (b5 with 0xf1), then send ba, then bb.

### c6 - Cleaning Mode

```
c6 04 [01=on / 00=off] c6
```

## Status Notifications

Device sends notifications on the notify characteristic. First byte is the notification type.

### a9 - Main Status (20 bytes)

Primary status packet sent frequently during heating and on state changes.

| Byte | Field | Notes |
|------|-------|-------|
| 0 | 0xa9 | Notification header |
| 1 | Length (0x14) | 20 bytes |
| 2 | 0x00 | Padding |
| 3 | Preset (Profile) | 1-5 |
| 4-5 | 0x00 | Padding |
| 6 | Light mode | 0x00-0x1c |
| 7 | Session enable | 0xaa = heating, 0x00 = idle |
| 8 | Auto shutoff | Minutes configured |
| 9 | Auto shutoff remaining | Minutes until auto-off |
| 10-11 | Temperature | Current temp °F (big-endian) |
| 12 | Temp unit | 15 = °F, 12 = °C |
| 13 | Session time remaining | Seconds remaining |
| 14 | Haptic feedback | 0xaa = on |
| 15 | Session extend | +10s count (0-9) |
| 16 | Battery | 0-100 |
| 17 | Charging status | 0xaa = charging |
| 18 | Light brightness | 0-100 |
| 19 | 0xa9 | Footer |

### a2 - Statistics (2 sub-types)

**Main stats** (19 bytes): favorite temp, total cycles, most in a day, charge cycles, favorite profile, favorite hold time.

```
a2 11 [fav_temp_lo] [fav_temp_hi] [00] [00] [total_cycles_lo] [total_cycles_hi] [most_day_lo] [most_day_hi] [charge_lo] [charge_hi] [fav_profile] [00 00 00 00] [fav_hold] a2
```

**Total time** (11 bytes): lifetime usage in seconds (uint32 BE).

```
a2 07 [secs_hi] [secs_mid_hi] [secs_mid_lo] [secs_lo] [00] a2
```

### a3 - Profile Temperature Notification

Sent on connect for all 5 profiles (burst of 5 packets), then on temperature changes.

```
a3 [len] [profile] [temp_lo] [temp_hi] [00 00 ...] a3
```

### a5 - Profile Mode Notification

Sent on connect for all 5 profiles (burst of 5 packets), then on mode changes. Has a 2-second cooldown filter to avoid stale echoes.

```
a5 [len] [profile] [mode] [00 00 ...] a5
```

### a7 - Hold Time Notification

Sent on connect for all 5 profiles.

```
a7 [len] [profile] 00 [seconds] a7
```

### aa / ab - Custom Curve Echo

Sent by device after ba/bb writes to confirm received curve data. aa echoes points 1-3, ab echoes points 4-6.

```
aa 11 [profile] [pt1_temp_hi] [pt1_temp_lo] 00 [pt1_celsius] [pt1_time] [pt2...] [pt3...] aa
ab 11 [profile] [pt4_temp_hi] [pt4_temp_lo] 00 [pt4_celsius] [pt4_time] [pt5...] [pt6...] ab
```

Same 5-byte-per-point format as ba/bb writes.

## Key Protocol Rule

You cannot set temperature and start heating in one step. The device firmware requires:

1. Configure a profile (b3, b5, b7)
2. Activate the profile and start heating (b9 with profile selection + heat flag = 0xaa)

## CRC

Commands longer than 8 bytes use CRC-16/MCRF4XX over bytes 0-17 (pad unused bytes with 0x00). Shorter commands use the command ID as checksum.

```
poly = 0x8408  (reflected 0x1021)
init = 0x0000
reflect input/output = true
xor out = 0x0000
```

## Light Modes

| ID | Name | Type |
|----|------|------|
| 00 | Off/Stealth | Solid |
| 01 | White | Solid |
| 02 | Red | Solid |
| 03 | Orange | Solid |
| 04 | Yellow | Solid |
| 05 | Green | Solid |
| 06 | Cyan | Solid |
| 07 | Blue | Solid |
| 08 | Purple | Solid |
| 09 | Sunrise | Theme |
| 0a | Sunset | Theme |
| 0b | Heat | Theme |
| 0c | Cool | Theme |
| 0d | Rainbow | Theme |
| 0e | Ocean | Theme |
| 0f | Forest | Theme |
| 10 | Cotton Candy | Theme |
| 11 | Cyberpunk | Theme |
| 12 | Pastel | Theme |
| 13 | Fire | Theme |
| 14 | Galaxy | Theme |
| 15 | Lavender | Theme |
