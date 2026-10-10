---
name: profile-codec
description: Profile share code encoding/decoding for Dr Dabber Switch 2 — 19-bit per-profile format, 12-byte main block, curve point encoding, legacy format compatibility, validCurve clamping. Load when working with profileCodec.ts or ProfileShare.tsx.
---

## Key Files

- `src/services/profileCodec.ts` — encode/decode share codes, `validateCurve()` for temp/time clamping
- `src/components/ProfileShare.tsx` — profile export/import modal with curve support (lazy loaded)

## Encoding Format

### Per-profile (19 bits)
- 9 bits: temp - 300 (range 250-650 maps to 0-350)
- 7 bits: hold time (seconds)
- 3 bits: heat mode (0-7)

### Main Block (12 bytes)
All 5 profiles packed into 12 bytes (5 × 19 bits = 95 bits, padded to 96 bits = 12 bytes).

### Curve Points (variable-length)
- Count byte first (number of curve points)
- Each point: 2 bytes
  - 9 bits: tempF - 250
  - 7 bits: timeSecs
- No padding between points (variable-length format)

### Legacy Format (12 bytes fixed)
Older share codes used a fixed 12-byte format without curve support. The codec detects and supports both for backward compat.

## validCurve() Clamping

`validateCurve()` in `profileCodec.ts` clamps:
- Temp: 250-650°F range
- Time: 0-127 seconds (7-bit max)
- Points: max 6 per profile

Celsius byte in curve points overflows above ~536°F (282°C), but device reads temp from Fahrenheit bytes only — cosmetic only.

## Known Gotchas

- **150ms delays in `handleImportProfile`** (App.tsx ~line 188-199): Rapid sequential b3 → b5 → b7 → ba/bb writes can corrupt device data if too fast. Import must pace writes.
- **`setProfileTemperature` clamps at 600°F max** while codec allows up to 650°F. Per-profile temp setting on device seems capped at 600.
- **Legacy codes**: Shorter share codes (12 bytes only, no curve prefix) must still decode correctly. Codec checks length to auto-detect format.