/**
 * Shared by bluetooth.ts and bluetooth-capacitor.ts: the Dec 2026 firmware
 * (SW2-261202) additions. See project doc claude/firmware-261202-capture.md.
 *
 * Everything new is gated on the rig reporting this firmware or newer. An
 * older rig, or one whose version hasn't been read yet, gets exactly the
 * packets it always got.
 */

/** Firmware build date (YYMMDD) that added °C on the rig, quick adjust and the 2026 holiday lights. */
export const DEC2026_FIRMWARE = 261202;

export function isDec2026(fwDate: number | null): boolean {
  return fwDate !== null && fwDate >= DEC2026_FIRMWARE;
}

/** b9 byte 9 / a9 byte 12: the rig's display unit. */
export const UNIT_F = 0x0f;
export const UNIT_C = 0x0c;

/**
 * The °C the rig stores next to every °F (b3/a3 and curve points): the
 * official app floors it (524 F -> 273, 525 F -> 273, 460 F -> 237).
 */
export function celsiusOfF(f: number): number {
  return Math.floor(((f - 32) * 5) / 9);
}

/** a9 live temp arrives in whole °C when the rig is set to °C. */
export function fahrenheitOfC(c: number): number {
  return Math.round((c * 9) / 5 + 32);
}

/**
 * °C as the app shows it: °F stays the source of truth and °C is rounded to
 * the nearest 0.5, the same as the official app (524 F shows as 273.5).
 * App-only, so it applies to every rig.
 */
export function halfC(f: number): number {
  return Math.round(((f - 32) * 5) / 9 * 2) / 2;
}

/** a9 byte 2 / b9 byte 14 are signed (two's complement). */
export function toSigned8(b: number): number {
  return b > 127 ? b - 256 : b;
}
export function fromSigned8(n: number): number {
  return n & 0xff;
}

/** Quick adjust: each press moves the running session 5 °F, up to ±50 °F. */
export const NUDGE_STEP_F = 5;
export const NUDGE_MAX_F = 50;
