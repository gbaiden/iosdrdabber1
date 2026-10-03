import type { DeviceCurvePoint } from "./bluetooth";

/**
 * Turns a profile's (mode, temp, hold) into curve points that can be drawn.
 *
 * The device only stores real curve points for Custom profiles. The five
 * built-in modes are shapes the firmware generates from the target temp and
 * hold time, so to show every profile as a curve we reconstruct them here.
 *
 * Every built-in mode moves at 1°F per second, which means hold time alone
 * determines the full temperature range. A 30s Descent from 500°F ends at
 * 470°F. A 30s Hill rises 15°F and comes back down.
 *
 * timeSecs is an ABSOLUTE position on the session clock, not a segment
 * duration — the same convention the device uses in its ba/bb curve packets.
 * See validateCurve() and the BLE notes in CLAUDE.md.
 *
 * This is a drawing approximation, not a readback from the device.
 */

export const MODE_STEADY = 0xa1;
export const MODE_ASCENT = 0xb1;
export const MODE_DESCENT = 0xc1;
export const MODE_VALLEY = 0xd1;
export const MODE_HILL = 0xe1;
export const MODE_CUSTOM = 0xf1;

// Device limits. Matches the DeviceCurvePoint comments in bluetooth.ts.
const TEMP_MIN = 250;
const TEMP_MAX = 650;
const TIME_MAX = 90;

const clampTemp = (f: number): number =>
  Math.max(TEMP_MIN, Math.min(TEMP_MAX, Math.round(f)));

const clampTime = (s: number): number =>
  Math.max(0, Math.min(TIME_MAX, Math.round(s)));

/** One-line description of each built-in shape, for tooltips. */
export const MODE_SHAPE_TEXT: Record<number, string> = {
  [MODE_STEADY]: "Holds the target temperature",
  [MODE_ASCENT]: "Starts at target, climbs 1°F/sec",
  [MODE_DESCENT]: "Starts at target, drops 1°F/sec",
  [MODE_VALLEY]: "Dips and returns to the starting temperature",
  [MODE_HILL]: "Rises and returns to the starting temperature",
  [MODE_CUSTOM]: "Custom curve",
};

export function modeToCurvePoints(
  mode: number,
  tempF: number,
  holdSecs: number,
  customCurve?: DeviceCurvePoint[],
): DeviceCurvePoint[] {
  const start = clampTemp(tempF);
  const hold = clampTime(holdSecs);

  // A custom profile already has real points; pass them through.
  if (mode === MODE_CUSTOM) {
    if (customCurve && customCurve.length > 0) {
      // Sorted by time, because this is a time series and the renderer draws
      // a polyline straight through the array. An out-of-order point sends the
      // line back on itself and the whole graph reads as a scribble.
      return customCurve
        .map((p) => ({
          tempF: clampTemp(p.tempF),
          timeSecs: clampTime(p.timeSecs),
        }))
        .sort((a, b) => a.timeSecs - b.timeSecs);
    }
    // Custom mode with no points stored yet — draw it flat rather than blank.
    return [{ tempF: start, timeSecs: 0 }];
  }

  // Zero hold has no width to draw, so a single point is the honest answer.
  if (hold <= 0) return [{ tempF: start, timeSecs: 0 }];

  const half = Math.round(hold / 2);

  switch (mode) {
    case MODE_ASCENT:
      return [
        { tempF: start, timeSecs: 0 },
        { tempF: clampTemp(start + hold), timeSecs: hold },
      ];

    case MODE_DESCENT:
      return [
        { tempF: start, timeSecs: 0 },
        { tempF: clampTemp(start - hold), timeSecs: hold },
      ];

    case MODE_HILL:
      return [
        { tempF: start, timeSecs: 0 },
        { tempF: clampTemp(start + half), timeSecs: half },
        { tempF: start, timeSecs: hold },
      ];

    case MODE_VALLEY:
      return [
        { tempF: start, timeSecs: 0 },
        { tempF: clampTemp(start - half), timeSecs: half },
        { tempF: start, timeSecs: hold },
      ];

    case MODE_STEADY:
    default:
      return [
        { tempF: start, timeSecs: 0 },
        { tempF: start, timeSecs: hold },
      ];
  }
}

/**
 * True when clamping actually changed the shape, i.e. the mode would have run
 * past the device's own temperature limits. Useful for showing a small note
 * on the curve instead of silently drawing a flattened top.
 */
export function shapeWasClamped(
  mode: number,
  tempF: number,
  holdSecs: number,
): boolean {
  if (mode === MODE_CUSTOM || mode === MODE_STEADY) return false;
  const hold = clampTime(holdSecs);
  if (hold <= 0) return false;
  const half = Math.round(hold / 2);

  const extreme =
    mode === MODE_ASCENT ? tempF + hold
    : mode === MODE_DESCENT ? tempF - hold
    : mode === MODE_HILL ? tempF + half
    : mode === MODE_VALLEY ? tempF - half
    : tempF;

  return extreme !== clampTemp(extreme);
}
