import type { DeviceCurvePoint } from "../services";

/**
 * Plot geometry shared by the curve editor and the read-only curve preview.
 *
 * Lifted out of DeviceCurvePanel so a friend's curve in the social viewer is
 * drawn by exactly the same math as your own in the editor. If these two ever
 * drift apart, the same curve renders differently depending on where you look
 * at it, which is the kind of bug nobody reports because it just looks wrong.
 *
 * X axis is timeSecs directly. timeSecs is an ABSOLUTE position on the session
 * clock, not a segment duration — see the TIME MODEL note in DeviceCurvePanel.
 */

export const MIN_TEMP_F = 250;
export const MAX_TEMP_F = 650;
export const MAX_TIME = 90; // device caps a curve point at 90s

export const VB_W = 320;
export const VB_H = 168;
export const PAD = { l: 10, r: 10, t: 12, b: 12 };
export const PLOT_W = VB_W - PAD.l - PAD.r;
export const PLOT_H = VB_H - PAD.t - PAD.b;
export const TEMP_SPAN = MAX_TEMP_F - MIN_TEMP_F;

export const BASE_Y = PAD.t + PLOT_H;

/**
 * The X axis rescales to the curve so a short curve still fills the width.
 * Snapping to a fixed ladder (rather than tracking the last point exactly)
 * means the axis changes in occasional discrete jumps instead of sliding
 * around continuously while you drag.
 */
export const AXIS_STEPS = [10, 15, 20, 30, 45, 60, 90];

export function niceAxisMax(lastClock: number): number {
  for (const s of AXIS_STEPS) if (lastClock <= s) return s;
  return MAX_TIME;
}

export const xFor = (t: number, axisMax: number) => PAD.l + (t / axisMax) * PLOT_W;
export const tFor = (x: number, axisMax: number) => ((x - PAD.l) / PLOT_W) * axisMax;
export const yFor = (f: number) => PAD.t + (1 - (f - MIN_TEMP_F) / TEMP_SPAN) * PLOT_H;
export const fFor = (y: number) => MAX_TEMP_F - ((y - PAD.t) / PLOT_H) * TEMP_SPAN;

export const GRID_COLS = 6;
export const GRID_TEMPS = [250, 350, 450, 550, 650];

export interface Coord { x: number; y: number; }

export function coordsFor(points: DeviceCurvePoint[], axisMax: number): Coord[] {
  return points.map(p => ({ x: xFor(p.timeSecs, axisMax), y: yFor(p.tempF) }));
}

/** Line path, plus the closed area beneath it for the gradient fill. */
export function pathsFor(coords: Coord[]): { line: string; area: string } {
  if (!coords.length) return { line: "", area: "" };

  const line = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(2)},${c.y.toFixed(2)}`)
    .join(" ");

  const area =
    coords.length >= 2
      ? `${line} L${coords[coords.length - 1].x.toFixed(2)},${BASE_Y} ` +
        `L${coords[0].x.toFixed(2)},${BASE_Y} Z`
      : "";

  return { line, area };
}
