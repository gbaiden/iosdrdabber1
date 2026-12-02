import { useState, useEffect, useRef, memo, useCallback } from "react";
import type { DeviceCurvePoint } from "../services";
import { validateCurve } from "../services/profileCodec";
import { selectAllProps } from "../inputHelpers";
import { IconLock, IconUnlock, IconClose, IconChevron } from "./Icons";
import { halfC } from "../services/rigUnits";

const STORAGE_KEY = "switch2_device_curve";
// Per-profile "lock curve shape" flags, as {"1": true, ...}. Device-local on
// purpose: it is an editing aid, not a setting worth syncing to the account.
const LOCK_KEY = "switch2_curve_lock";
// Used to remember whether the panel was open. It no longer does; the key is
// cleared on first mount so it doesn't sit in storage forever.
const OLD_COLLAPSED_KEY = "switch2_curve_collapsed";

function readLocks(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch { /* ignore */ }
  return {};
}

const MIN_TEMP_F = 250;
const MAX_TEMP_F = 650;
const MAX_TIME = 90;   // device caps a curve point at 90s
const MIN_SEG = 1;     // minimum seconds between adjacent points
const MAX_POINTS = 6;  // device stores 6 curve slots (ba = 1-3, bb = 4-6)

// Physical limits of the Switch2 heater, per Dr. Dabber's own docs:
// +10 °F/s heating, -3 °F/s cooling. Tune here if firmware ever changes.
const MAX_RISE_RATE = 10;
const MAX_FALL_RATE = 3;

/* ---------------------------------------------------------------------------
 * TIME MODEL
 *
 * timeSecs on a curve point is an ABSOLUTE position on the session clock, not
 * the duration of a segment. Point 1 sits at 0, and each later point says
 * "be at this temperature when the clock reads N seconds".
 *
 * This was ambiguous for a while — the old DEFAULT_POINTS ({400,15},{450,15})
 * read like durations, which is what made it look that way. It isn't: a real
 * curve off the device reads [500°F@0, 485°F@8, 485°F@90], which is only
 * coherent as absolute times, and validateCurve() in profileCodec has always
 * done its rate math the same way. The old defaults were simply wrong (as
 * absolute times they describe an instant 50°F jump at t=15).
 *
 * So the graph's X axis IS timeSecs, with no conversion. normalize() enforces
 * the invariants everything else relies on: point 1 at 0, strictly increasing,
 * in range.
 * ------------------------------------------------------------------------- */

const DEFAULT_POINTS: DeviceCurvePoint[] = [
  { tempF: 400, timeSecs: 0 },
  { tempF: 450, timeSecs: 15 },
];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Force a curve into the shape the editor assumes: temps in range, point 1 at
 * t=0, times strictly increasing by at least MIN_SEG, nothing past MAX_TIME.
 * Applied to data arriving from localStorage or the device — not to live edits,
 * which maintain these invariants themselves.
 */
function normalize(pts: DeviceCurvePoint[]): DeviceCurvePoint[] {
  const out: DeviceCurvePoint[] = [];
  for (let i = 0; i < pts.length && out.length < MAX_POINTS; i++) {
    const tempF = clamp(Math.round(pts[i].tempF), MIN_TEMP_F, MAX_TEMP_F);
    let t = clamp(Math.round(pts[i].timeSecs), 0, MAX_TIME);
    if (out.length === 0) t = 0;
    else {
      const min = out[out.length - 1].timeSecs + MIN_SEG;
      if (t < min) t = min;
      if (t > MAX_TIME) break; // no room left on the clock
    }
    out.push({ tempF, timeSecs: t });
  }
  return out.length ? out : DEFAULT_POINTS;
}

const clocksOf = (pts: DeviceCurvePoint[]) => pts.map(p => p.timeSecs);

const buildPoints = (clocks: number[], temps: number[]): DeviceCurvePoint[] =>
  clocks.map((c, i) => ({
    tempF: clamp(Math.round(temps[i]), MIN_TEMP_F, MAX_TEMP_F),
    timeSecs: clamp(Math.round(c), 0, MAX_TIME),
  }));

/* --- graph geometry -------------------------------------------------------- */

const VB_W = 320;
const VB_H = 168;
const PAD = { l: 10, r: 10, t: 12, b: 12 };
const PLOT_W = VB_W - PAD.l - PAD.r;
const PLOT_H = VB_H - PAD.t - PAD.b;
const TEMP_SPAN = MAX_TEMP_F - MIN_TEMP_F;

/**
 * The X axis rescales to the curve so a short curve still fills the width.
 * Snapping to a fixed ladder (rather than tracking the last point exactly)
 * means the axis changes in occasional discrete jumps instead of sliding
 * around continuously while you drag.
 */
const AXIS_STEPS = [10, 15, 20, 30, 45, 60, 90];
function niceAxisMax(lastClock: number): number {
  for (const s of AXIS_STEPS) if (lastClock <= s) return s;
  return MAX_TIME;
}

/**
 * How close a press has to land to count as grabbing a node, in viewBox units.
 * The canvas is rendered at a fixed 320:168 aspect (see .dcg-canvas) so viewBox
 * units scale uniformly and this stays circular. 26 keeps the target at or
 * above the 44px accessibility guideline down to a 320px-wide screen; the
 * visible dot alone would only give you about 11px.
 */
const GRAB_RADIUS = 26;

/**
 * Edge zoom: holding the last point against the right edge of the plot grows
 * the time axis so the curve can keep getting longer while the point stays
 * under your finger. Starts slow for precise nudges, then speeds up.
 */
const EDGE_ZONE = 15;        // viewBox units (~px) from the right edge that count as "at the edge"
const EDGE_START_SPEED = 1;  // seconds of axis per second held, at first
const EDGE_SLOW_FOR = 0.6;   // seconds held before it starts speeding up
const EDGE_ACCEL = 7;        // seconds/sec added per second after that
const EDGE_MAX_SPEED = 15;   // seconds/sec cap
const MIN_AXIS = 10;         // never zoom in tighter than this
const REFIT_MS = 250;        // zoom-in animation after letting go

const xFor = (t: number, axisMax: number) => PAD.l + (t / axisMax) * PLOT_W;
const tFor = (x: number, axisMax: number) => ((x - PAD.l) / PLOT_W) * axisMax;
const yFor = (f: number) => PAD.t + (1 - (f - MIN_TEMP_F) / TEMP_SPAN) * PLOT_H;
const fFor = (y: number) => MAX_TEMP_F - ((y - PAD.t) / PLOT_H) * TEMP_SPAN;

/* --- rate-of-change clamping ---------------------------------------------- */

interface Bounds { tLo: number; tHi: number; fLo: number; fHi: number; }

/**
 * Legal (time, temp) envelope for point `i` if it sits at clock `tAt`.
 * Both adjacent segments are constrained: rising is capped by MAX_RISE_RATE,
 * falling by MAX_FALL_RATE. Neighbours are treated as fixed, so clamping the
 * dragged point alone is enough to keep the whole curve legal — no cascade.
 */
function boundsFor(temps: number[], clocks: number[], i: number, tAt: number): Bounds {
  const last = clocks.length - 1;
  const tLo = i > 0 ? clocks[i - 1] + MIN_SEG : 0;
  const tHi = i < last ? clocks[i + 1] - MIN_SEG : MAX_TIME;

  let fLo = MIN_TEMP_F;
  let fHi = MAX_TEMP_F;

  if (i > 0) {
    const dt = Math.max(0, tAt - clocks[i - 1]);
    fHi = Math.min(fHi, temps[i - 1] + MAX_RISE_RATE * dt);
    fLo = Math.max(fLo, temps[i - 1] - MAX_FALL_RATE * dt);
  }
  if (i < last) {
    const dt = Math.max(0, clocks[i + 1] - tAt);
    // Going up into the next point is a rise; coming down into it is a fall.
    fLo = Math.max(fLo, temps[i + 1] - MAX_RISE_RATE * dt);
    fHi = Math.min(fHi, temps[i + 1] + MAX_FALL_RATE * dt);
  }

  if (fLo > fHi) fLo = fHi; // degenerate (dt ~ 0): pin to the only legal value
  return { tLo: Math.max(0, tLo), tHi: Math.min(MAX_TIME, tHi), fLo, fHi };
}

interface TransitionViolation {
  fromIdx: number;
  rate: number;
  dir: "rise" | "fall";
  maxRate: number;
}

interface Props {
  connectionKey: number;            // increments on each new BLE connection
  profile: number;                  // which profile (1-5) the curve belongs to
  deviceCurve: DeviceCurvePoint[];  // curve read back from device via AA/AB
  onApply: (points: DeviceCurvePoint[]) => void;
  disabled?: boolean;
  useCelsius?: boolean;
}

// °C shown to the nearest 0.5, the same as the official app; °F stays the truth.
function fToC(f: number): number { return halfC(f); }
function cToF(c: number): number { return Math.round(c * 9 / 5 + 32); }

export const DeviceCurvePanel = memo(function DeviceCurvePanel({
  connectionKey, profile, deviceCurve, onApply, disabled, useCelsius,
}: Props) {
  // Always starts closed. Whether it was open last time is deliberately not
  // remembered any more.
  const [collapsed, setCollapsed] = useState(true);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollOnOpen = useRef(false);

  const toggleCollapsed = useCallback(() => {
    setCollapsed(c => {
      if (c) scrollOnOpen.current = true;
      return !c;
    });
  }, []);

  useEffect(() => {
    try { localStorage.removeItem(OLD_COLLAPSED_KEY); } catch { /* ignore */ }
  }, []);

  // When the user opens the panel, bring the graph into view if it landed
  // off screen. "nearest" does nothing when it's already visible; a panel
  // taller than the viewport aligns to its top instead so the header and
  // graph are what you see, not the buttons at the bottom.
  useEffect(() => {
    if (collapsed || !scrollOnOpen.current) return;
    scrollOnOpen.current = false;
    const id = requestAnimationFrame(() => {
      const el = panelRef.current;
      if (!el) return;
      const tall = el.getBoundingClientRect().height > window.innerHeight;
      el.scrollIntoView({ behavior: "smooth", block: tall ? "start" : "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [collapsed]);

  // Lock curve shape, remembered per profile. While locked, moving any point
  // moves the whole curve up or down by the same amount; times never change.
  const [locks, setLocks] = useState<Record<string, boolean>>(readLocks);
  const locked = !!locks[String(profile)];
  const toggleLock = useCallback(() => {
    setLocks(prev => {
      const next = { ...prev, [String(profile)]: !prev[String(profile)] };
      if (!next[String(profile)]) delete next[String(profile)];
      try { localStorage.setItem(LOCK_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [profile]);

  const [points, setPoints] = useState<DeviceCurvePoint[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: DeviceCurvePoint[] = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 1) return normalize(parsed);
      }
    } catch { /* ignore */ }
    return DEFAULT_POINTS;
  });

  const [selected, setSelected] = useState(0);

  // Axis length the user left the plot at after an edge zoom. Kept exactly
  // as they left it; dropped when the curve is replaced from outside.
  const [userAxis, setUserAxis] = useState<number | null>(null);

  // Track whether the user has manually edited the curve. While false, keep
  // syncing from device so we pick up both the AA (pts 1-3) and the AB (pts
  // 4-6) packets, which arrive as separate notifications on connect.
  const userEdited = useRef(false);

  // Reset on a new connection AND on a profile change. Profile used to be
  // missing from this, which meant that once you edited profile 4's curve,
  // switching to profile 5 left userEdited true, the sync effect below
  // returned early, and the editor went on showing profile 4's points for the
  // rest of the connection. Editing then wrote them onto profile 5.
  const curveOwner = `${connectionKey}:${profile}`;
  const [prevOwner, setPrevOwner] = useState(curveOwner);
  if (curveOwner !== prevOwner) {
    // Adjusting state during render rather than in an effect, so the new
    // profile never paints with the old profile's curve first.
    setPrevOwner(curveOwner);
    userEdited.current = false;
    // An empty curve means this profile has no points stored yet. Falling
    // through would leave the previous profile's shape on screen, which reads
    // as "profile 5 looks like that" rather than "profile 5 is empty".
    setPoints(deviceCurve && deviceCurve.length >= 1
      ? normalize(deviceCurve)
      : DEFAULT_POINTS);
    setSelected(0);
    setUserAxis(null);
  }

  useEffect(() => {
    if (!userEdited.current && deviceCurve && deviceCurve.length >= 1) {
      setPoints(normalize(deviceCurve));
      setSelected(0);
      setUserAxis(null);
    }
  }, [deviceCurve]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(points)); } catch { /* ignore */ }
  }, [points]);

  const clocks = clocksOf(points);
  const temps = points.map(p => p.tempF);
  const lastIdx = points.length - 1;

  const displayTemp = (f: number) => (useCelsius ? fToC(f) : f);
  const unitLabel = useCelsius ? "°C" : "°F";

  /* --- axis scaling ------------------------------------------------------- */

  // Frozen at pointerdown (null when not dragging) so the coordinate mapping
  // can't shift underneath a drag. The ONLY thing that changes it mid-drag is
  // the edge zoom, which grows it smoothly while the finger holds the last
  // point at the right edge. It used to jump to the next ladder step instead
  // (45 -> 60), which threw the point back across the plot.
  const [frozenAxis, setFrozenAxis] = useState<number | null>(null);
  const lastClock = clocks[lastIdx] ?? 0;
  const fittedAxis = userAxis != null && userAxis >= lastClock && userAxis <= MAX_TIME
    ? userAxis
    : niceAxisMax(lastClock);
  const axisMax = frozenAxis ?? fittedAxis;
  // Mirror for the edge-zoom animation loop, which can't wait for a render.
  const axisRef = useRef(axisMax);

  const X = useCallback((t: number) => xFor(t, axisMax), [axisMax]);
  const T = useCallback((x: number) => tFor(x, axisMax), [axisMax]);

  const coords = points.map((p, i) => ({ x: X(clocks[i]), y: yFor(p.tempF) }));

  /** Index of the node closest to a point, or -1 if nothing is within reach. */
  const nearestNode = (vx: number, vy: number) => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = Math.hypot(coords[i].x - vx, coords[i].y - vy);
      if (d < bestD) { bestD = d; best = i; }
    }
    return bestD <= GRAB_RADIUS ? best : -1;
  };

  /* --- mutations ---------------------------------------------------------- */

  const commit = useCallback((fn: (p: DeviceCurvePoint[]) => DeviceCurvePoint[]) => {
    userEdited.current = true;
    setPoints(fn);
  }, []);

  /**
   * Locked-mode edit: put point `i` at `targetF` by moving EVERY point by the
   * same amount. The move stops at the temp limits rather than squashing the
   * curve against them, and since every gap between points is unchanged the
   * ramp rates can't change either.
   */
  const shiftTo = (prev: DeviceCurvePoint[], i: number, targetF: number): DeviceCurvePoint[] => {
    const tp = prev.map(p => p.tempF);
    const lo = Math.min(...tp);
    const hi = Math.max(...tp);
    const d = clamp(Math.round(targetF) - tp[i], MIN_TEMP_F - lo, MAX_TEMP_F - hi);
    if (d === 0) return prev;
    return prev.map(p => ({ ...p, tempF: p.tempF + d }));
  };

  /**
   * Locked-mode time edit: scale every point's time so the last point lands
   * on `targetT`. Point 1 stays at 0 and temps never change. Always computed
   * from `base` (the curve as it was when the drag started) so rounding
   * doesn't build up while you drag back and forth.
   *
   * Squishing makes each segment steeper, so the target is walked back toward
   * the original length until the result is legal: at least MIN_SEG between
   * points, and no segment faster than the heater can go. A segment that was
   * already over the limit (a curve read off the rig) is allowed to stay as
   * bad as it was, but not get worse.
   */
  const stretchTo = (base: DeviceCurvePoint[], targetT: number): DeviceCurvePoint[] => {
    const last = base.length - 1;
    const baseLen = base[last]?.timeSecs ?? 0;
    if (last < 1 || baseLen <= 0) return base;

    const rateOf = (a: DeviceCurvePoint, b: DeviceCurvePoint) => {
      const dt = b.timeSecs - a.timeSecs;
      return dt > 0 ? (b.tempF - a.tempF) / dt : Infinity;
    };
    const scaled = (len: number): DeviceCurvePoint[] | null => {
      const out = base.map(p => ({ ...p, timeSecs: Math.round(p.timeSecs * len / baseLen) }));
      out[last].timeSecs = len;
      for (let k = 1; k <= last; k++) {
        if (out[k].timeSecs - out[k - 1].timeSecs < MIN_SEG) return null;
        const r = rateOf(out[k - 1], out[k]);
        const was = rateOf(base[k - 1], base[k]);
        if (r > 0 && r > MAX_RISE_RATE && r > was + 1e-9) return null;
        if (r < 0 && -r > MAX_FALL_RATE && r < was - 1e-9) return null;
      }
      return out;
    };

    // The legal range is found by walking OUT from the starting length and
    // stopping at the first bad one, not by walking back from the target.
    // Rounding makes legality patchy near the limit (31 ok, 32 not, 33 ok),
    // and walking back from the finger landed on a different "limit"
    // depending on how far past it you were, which read as jumping.
    let lo = baseLen;
    while (lo - 1 >= 1 && scaled(lo - 1)) lo--;
    let hi = baseLen;
    while (hi + 1 <= MAX_TIME && scaled(hi + 1)) hi++;

    const len = clamp(Math.round(targetT), lo, hi);
    return len === baseLen ? base : (scaled(len) ?? base);
  };

  const svgRef = useRef<SVGSVGElement | null>(null);
  // mode is only used while locked on the last point: it starts null and is
  // decided by which way the finger first moves (B: stretch OR shift, never
  // both). base is the curve as it was at pointerdown, for stretchTo.
  const dragRef = useRef<{
    i: number; dx: number; dy: number;
    sx: number; sy: number;
    mode: null | "shift" | "stretch";
    base: DeviceCurvePoint[];
    fx: number; fy: number;   // latest finger position, for the edge-zoom loop
    hold: number;             // seconds held at the edge in a row
    lastT: number;            // previous animation frame time
    grew: boolean;            // the edge zoom changed the axis this drag
  } | null>(null);
  const edgeRaf = useRef<number | null>(null);

  // Belt and braces against the page scrolling out from under a drag.
  // `touch-action: none` on .dcg-canvas is the primary defence, but React
  // registers its onTouchMove passively, so it could never cancel a scroll that
  // did start. This listener is explicitly non-passive and swallows touchmove
  // for the duration of a drag. Re-runs on `collapsed` because the <svg> only
  // exists while the panel is open.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (dragRef.current) e.preventDefault(); };
    el.addEventListener("touchmove", block, { passive: false });
    return () => el.removeEventListener("touchmove", block);
  }, [collapsed]);

  const toVB = useCallback((clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * VB_W,
      y: ((clientY - r.top) / r.height) * VB_H,
    };
  }, []);

  const moveTo = useCallback((i: number, vx: number, vy: number, ax: number) => {
    if (locked) {
      commit(prev => shiftTo(prev, i, fFor(vy)));
      return;
    }
    commit(prev => {
      const cl = clocksOf(prev);
      const tp = prev.map(p => p.tempF);

      // 1. clamp time (point 1 is hard-anchored at t = 0)
      const b0 = boundsFor(tp, cl, i, cl[i]);
      const t = i === 0 ? 0 : clamp(Math.round(tFor(vx, ax)), b0.tLo, b0.tHi);
      cl[i] = t;

      // 2. clamp temp against the ramp-rate envelope at the NEW time
      const b = boundsFor(tp, cl, i, t);
      tp[i] = clamp(Math.round(fFor(vy)), b.fLo, b.fHi);

      return buildPoints(cl, tp);
    });
  }, [commit, locked]);

  /** Puts the dragged point wherever the finger is, at the current axis. */
  const applyDrag = (g: NonNullable<typeof dragRef.current>) => {
    const ax = axisRef.current;
    // Never past the plot edge: going further is what the edge zoom is for.
    const vx = Math.min(g.fx + g.dx, PAD.l + PLOT_W);
    if (g.mode === "stretch") {
      const base = g.base;
      const t = tFor(vx, ax);
      commit(() => stretchTo(base, t));
      return;
    }
    moveTo(g.i, vx, g.fy + g.dy, ax);
  };

  /** One animation frame of the edge zoom. Runs for the whole drag. */
  const edgeTick = (now: number) => {
    const g = dragRef.current;
    if (!g) { edgeRaf.current = null; return; }
    const dt = g.lastT ? Math.min(0.1, (now - g.lastT) / 1000) : 0;
    g.lastT = now;

    const lastPoint = g.i === lastIdx && g.i > 0;
    const zooms = lastPoint && (!locked || g.mode === "stretch");
    const atEdge = g.fx + g.dx >= PAD.l + PLOT_W - EDGE_ZONE;

    if (zooms && atEdge && axisRef.current < MAX_TIME) {
      g.hold += dt;
      const speed = g.hold < EDGE_SLOW_FOR
        ? EDGE_START_SPEED
        : Math.min(EDGE_MAX_SPEED, EDGE_START_SPEED + EDGE_ACCEL * (g.hold - EDGE_SLOW_FOR));
      axisRef.current = Math.min(MAX_TIME, axisRef.current + speed * dt);
      g.grew = true;
      setFrozenAxis(axisRef.current);
      applyDrag(g);
    } else {
      g.hold = 0;
    }
    edgeRaf.current = requestAnimationFrame(t => edgeTickRef.current(t));
  };
  // The loop always calls the latest edgeTick, so it sees current points,
  // lock state and handlers rather than the ones from when the drag began.
  const edgeTickRef = useRef(edgeTick);
  useEffect(() => { edgeTickRef.current = edgeTick; });
  useEffect(() => () => {
    if (edgeRaf.current != null) cancelAnimationFrame(edgeRaf.current);
  }, []);

  // Pointer handling lives on the <svg>, not on each <circle>. Hit-testing by
  // nearest node means you only have to press NEAR a dot to grab it, which is
  // the difference between usable and infuriating on a touchscreen.
  const onCanvasPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (disabled) return;
    const { x, y } = toVB(e.clientX, e.clientY);
    const i = nearestNode(x, y);
    if (i < 0) return; // empty space — leave it for double-click-to-add
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    // Remember where the press landed relative to the node so grabbing from
    // 20px away doesn't teleport the point under your finger.
    dragRef.current = {
      i, dx: coords[i].x - x, dy: coords[i].y - y, sx: x, sy: y,
      mode: null, base: points,
      fx: x, fy: y, hold: 0, lastT: 0, grew: false,
    };
    axisRef.current = axisMax;
    setFrozenAxis(axisMax);
    setSelected(i);
    if (edgeRaf.current != null) cancelAnimationFrame(edgeRaf.current);
    edgeRaf.current = requestAnimationFrame(t => edgeTickRef.current(t));
  };

  /** Smoothly moves the axis from where it is to `target`, then leaves it there. */
  const animateAxisTo = (target: number) => {
    const from = axisRef.current;
    if (Math.abs(from - target) < 0.5) {
      setUserAxis(target);
      setFrozenAxis(null);
      return;
    }
    let start = 0;
    const step = (now: number) => {
      if (dragRef.current) { edgeRaf.current = null; return; } // a new drag took over
      if (!start) start = now;
      const k = Math.min(1, (now - start) / REFIT_MS);
      const eased = 1 - (1 - k) * (1 - k);
      axisRef.current = from + (target - from) * eased;
      if (k < 1) {
        setFrozenAxis(axisRef.current);
        edgeRaf.current = requestAnimationFrame(step);
      } else {
        edgeRaf.current = null;
        setUserAxis(target);
        setFrozenAxis(null);
      }
    };
    edgeRaf.current = requestAnimationFrame(step);
  };

  const onCanvasPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const g = dragRef.current;
    if (!g) return;
    e.preventDefault();
    const { x, y } = toVB(e.clientX, e.clientY);
    g.fx = x;
    g.fy = y;
    if (locked && g.i === lastIdx && g.i > 0 && !g.mode) {
      const mx = x - g.sx;
      const my = y - g.sy;
      if (Math.hypot(mx, my) < 4) return; // not sure which way yet
      g.mode = Math.abs(mx) > Math.abs(my) ? "stretch" : "shift";
    }
    applyDrag(g);
  };

  const onCanvasPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const g = dragRef.current;
    if (!g) return;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    dragRef.current = null;
    if (edgeRaf.current != null) { cancelAnimationFrame(edgeRaf.current); edgeRaf.current = null; }
    // Letting go of the last point fits the plot to it, so the point ends up
    // at the right edge: after an edge zoom that's exactly where it already
    // is, and after dragging it back the plot zooms back in to match.
    // Shifting a locked curve up/down doesn't change its length, so it
    // doesn't refit.
    const lengthDrag = g.i === lastIdx && g.i > 0 && (!locked || g.mode === "stretch");
    if (lengthDrag) {
      animateAxisTo(Math.max(MIN_AXIS, Math.min(MAX_TIME, clocks[lastIdx])));
      return;
    }
    if (g.grew) setUserAxis(Math.round(axisRef.current));
    setFrozenAxis(null);
  };

  const insertAt = useCallback((idx: number, clock: number, tempF: number) => {
    if (locked) return;
    commit(prev => {
      if (prev.length >= MAX_POINTS) return prev;
      const cl = clocksOf(prev);
      const tp = prev.map(p => p.tempF);
      cl.splice(idx, 0, Math.round(clock));
      tp.splice(idx, 0, Math.round(tempF));
      return buildPoints(cl, tp);
    });
    setSelected(idx);
  }, [commit, locked]);

  /** Drop a new point into the widest gap (including the tail out to MAX_TIME). */
  const addPoint = useCallback(() => {
    if (disabled || locked || points.length >= MAX_POINTS) return;
    let bestIdx = lastIdx;
    let bestGap = MAX_TIME - clocks[lastIdx];
    for (let i = 0; i < lastIdx; i++) {
      const g = clocks[i + 1] - clocks[i];
      if (g > bestGap) { bestGap = g; bestIdx = i; }
    }
    if (bestGap < MIN_SEG * 2) return;

    if (bestIdx === lastIdx) {
      insertAt(lastIdx + 1, clocks[lastIdx] + Math.round(bestGap / 2), temps[lastIdx]);
    } else {
      const t = clocks[bestIdx] + Math.round(bestGap / 2);
      const frac = (t - clocks[bestIdx]) / bestGap;
      insertAt(bestIdx + 1, t, temps[bestIdx] + (temps[bestIdx + 1] - temps[bestIdx]) * frac);
    }
  }, [disabled, locked, points.length, lastIdx, clocks, temps, insertAt]);

  /** Double-click on empty canvas inserts a point there. */
  const onCanvasDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (disabled || locked || points.length >= MAX_POINTS) return;
    const { x, y } = toVB(e.clientX, e.clientY);
    if (nearestNode(x, y) >= 0) return; // double-tapping an existing node isn't "add here"
    const t = clamp(Math.round(T(x)), MIN_SEG, MAX_TIME);
    let idx = points.length;
    for (let i = 0; i < points.length; i++) {
      if (t < clocks[i]) { idx = i; break; }
    }
    if (idx === 0) return; // can't insert before the anchored start point
    const lo = clocks[idx - 1] + MIN_SEG;
    const hi = idx < points.length ? clocks[idx] - MIN_SEG : MAX_TIME;
    if (lo > hi) return;
    insertAt(idx, clamp(t, lo, hi), clamp(Math.round(fFor(y)), MIN_TEMP_F, MAX_TEMP_F));
  };

  const removePoint = useCallback((i: number) => {
    if (locked || i === 0 || points.length <= 2) return;
    commit(prev => {
      const cl = clocksOf(prev);
      const tp = prev.map(p => p.tempF);
      cl.splice(i, 1);
      tp.splice(i, 1);
      return buildPoints(cl, tp);
    });
    setSelected(s => (s >= i && s > 0 ? s - 1 : s));
  }, [commit, locked, points.length]);

  // Inline numeric editing on the selected row
  const [rawTemp, setRawTemp] = useState<string | null>(null);
  const [rawTime, setRawTime] = useState<string | null>(null);
  useEffect(() => { setRawTemp(null); setRawTime(null); }, [selected]);

  const commitTemp = (i: number, val: string) => {
    setRawTemp(null);
    const v = useCelsius ? parseFloat(val.replace(',', '.')) : parseInt(val, 10);
    if (isNaN(v)) return;
    const asF = useCelsius ? cToF(v) : v;
    if (locked) {
      commit(prev => shiftTo(prev, i, asF));
      return;
    }
    commit(prev => {
      const cl = clocksOf(prev);
      const tp = prev.map(p => p.tempF);
      const b = boundsFor(tp, cl, i, cl[i]);
      tp[i] = clamp(asF, b.fLo, b.fHi);
      return buildPoints(cl, tp);
    });
  };

  const commitTime = (i: number, val: string) => {
    setRawTime(null);
    const v = parseInt(val, 10);
    if (isNaN(v) || i === 0) return;
    if (locked) {
      if (i !== lastIdx) return;
      commit(prev => stretchTo(prev, v));
      return;
    }
    commit(prev => {
      const cl = clocksOf(prev);
      const tp = prev.map(p => p.tempF);
      const b = boundsFor(tp, cl, i, cl[i]);
      const t = clamp(v, b.tLo, b.tHi);
      cl[i] = t;
      const b2 = boundsFor(tp, cl, i, t);
      tp[i] = clamp(tp[i], b2.fLo, b2.fHi);
      return buildPoints(cl, tp);
    });
  };

  /* --- violations (only reachable via device-loaded curves) ---------------- */

  const violations: TransitionViolation[] = [];
  for (let i = 0; i < lastIdx; i++) {
    const dt = clocks[i + 1] - clocks[i];
    if (dt <= 0) continue;
    const delta = temps[i + 1] - temps[i];
    const rate = Math.abs(delta) / dt;
    if (delta > 0 && rate > MAX_RISE_RATE) {
      violations.push({ fromIdx: i, rate, dir: "rise", maxRate: MAX_RISE_RATE });
    } else if (delta < 0 && rate > MAX_FALL_RATE) {
      violations.push({ fromIdx: i, rate, dir: "fall", maxRate: MAX_FALL_RATE });
    }
  }
  const violatedRows = new Set(violations.flatMap(v => [v.fromIdx, v.fromIdx + 1]));

  const handleApply = () => {
    if (points.length < 1 || disabled || violations.length > 0) return;
    onApply(validateCurve(points));
  };

  /* --- paths -------------------------------------------------------------- */

  const baseY = PAD.t + PLOT_H;
  const linePath = coords.length
    ? coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(2)},${c.y.toFixed(2)}`).join(" ")
    : "";
  const areaPath = coords.length >= 2
    ? `${linePath} L${coords[coords.length - 1].x.toFixed(2)},${baseY} L${coords[0].x.toFixed(2)},${baseY} Z`
    : "";

  const gridCols = 6;
  const gridY = [250, 350, 450, 550, 650];

  const timeLabel = (i: number) => (i === 0 ? "Start" : `${clocks[i]}s`);

  return (
    <div ref={panelRef} className={`device-curve-panel${collapsed ? " device-curve-collapsed" : ""}`}>
      <button className="device-curve-header device-curve-toggle" onClick={toggleCollapsed}>
        <span className="device-curve-title">Custom curve</span>
        {/* An SVG, not a text character: "⌄" isn't in Inter, and the fallback
            font on Windows drew it below the button, where clicks missed. */}
        <span className="device-curve-chevron"><IconChevron /></span>
      </button>

      {!collapsed && (
        <>
          <div className="dcg-axis-label">Plot max: {Math.round(axisMax)}s</div>

          <div className="dcg-canvas-wrap">
            <svg
              ref={svgRef}
              className="dcg-canvas"
              viewBox={`0 0 ${VB_W} ${VB_H}`}
              preserveAspectRatio="none"
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              onPointerCancel={onCanvasPointerUp}
              onDoubleClick={onCanvasDoubleClick}
            >
              <defs>
                <linearGradient id="dcgFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {Array.from({ length: gridCols + 1 }, (_, k) => {
                const gx = PAD.l + (k / gridCols) * PLOT_W;
                return <line key={`gx${k}`} className="dcg-grid" x1={gx} y1={PAD.t} x2={gx} y2={baseY} />;
              })}
              {gridY.map(f => (
                <line
                  key={`gy${f}`} className="dcg-grid"
                  x1={PAD.l} y1={yFor(f)} x2={PAD.l + PLOT_W} y2={yFor(f)}
                />
              ))}

              {areaPath && <path className="dcg-area" d={areaPath} fill="url(#dcgFill)" />}
              {linePath && <path className="dcg-line" d={linePath} />}

              {/* Nodes are painted only — the <svg> owns all pointer handling. */}
              {coords.map((c, i) => (
                <g key={i} className="dcg-node-g">
                  {i === selected && <circle className="dcg-node-halo" cx={c.x} cy={c.y} r={13} />}
                  <circle
                    className={
                      "dcg-node" +
                      (i === selected ? " dcg-node-sel" : "") +
                      (violatedRows.has(i) ? " dcg-node-warn" : "") +
                      (locked && i > 0 ? " dcg-node-locked" : "") +
                      (disabled ? " dcg-node-disabled" : "")
                    }
                    cx={c.x}
                    cy={c.y}
                    r={i === selected ? 7 : 6}
                  />
                </g>
              ))}
            </svg>
          </div>

          <div className="dcg-list">
            {points.map((pt, i) => {
              const isSel = i === selected;
              const rowLocked = locked && i > 0;
              return (
                <div key={i} className={`dcg-item${isSel ? " dcg-item-sel" : ""}${violatedRows.has(i) ? " dcg-item-warn" : ""}${rowLocked ? " dcg-item-locked" : ""}`}>
                  <button
                    className="dcg-item-main"
                    onClick={e => {
                      const opening = selected !== i;
                      setSelected(s => (s === i ? -1 : i));
                      // Opening a point near the bottom puts its edit fields
                      // under the nav; bring the whole row into view.
                      if (opening) {
                        const row = e.currentTarget.parentElement;
                        requestAnimationFrame(() => row?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
                      }
                    }}
                  >
                    <span className="dcg-item-idx">{i + 1}</span>
                    <span className="dcg-item-label">
                      {displayTemp(pt.tempF)}{unitLabel} @ {timeLabel(i)}
                    </span>
                  </button>
                  {i === 0 ? (
                    // Point 1 can never be removed, so its slot holds the lock
                    // instead. Only while the row is closed; open, the lock
                    // lives in place of the Time field below.
                    isSel ? (
                      <span className="dcg-item-lock-spacer" aria-hidden="true" />
                    ) : (
                      <button
                        className={`dcg-item-lock${locked ? " dcg-item-lock-on" : ""}`}
                        onClick={toggleLock}
                        aria-pressed={locked}
                        title={locked ? "Curve shape locked: tap to unlock" : "Lock curve shape"}
                      >{locked ? <IconLock /> : <IconUnlock />}</button>
                    )
                  ) : rowLocked ? (
                    <span className="dcg-item-locked-icon" title="Curve shape is locked"><IconLock /></span>
                  ) : (
                    <button
                      className="dcg-item-rm"
                      onClick={() => removePoint(i)}
                      disabled={disabled || points.length <= 2}
                      title="Remove point"
                      aria-label="Remove point"
                    ><IconClose /></button>
                  )}

                  {isSel && (
                    <div className="dcg-edit">
                      <label className="dcg-edit-field">
                        <span>Temp ({unitLabel})</span>
                        {/* type=text, not number: WebKit refuses to select the
                            contents of a number input. Dropping min/max costs
                            nothing — they never constrained typed values, and
                            commitTemp clamps to the device range and the
                            ramp-rate envelope regardless. */}
                        <input
                          type="text" inputMode={useCelsius ? "decimal" : "numeric"} pattern={useCelsius ? "[0-9]*[.,]?[0-9]*" : "[0-9]*"}
                          disabled={disabled}
                          value={rawTemp ?? displayTemp(pt.tempF)}
                          {...selectAllProps}
                          onChange={e => setRawTemp(e.target.value)}
                          onBlur={e => commitTemp(i, e.target.value)}
                          onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        />
                      </label>
                      {i === 0 ? (
                        <div className="dcg-edit-field">
                          <span>Lock shape</span>
                          <button
                            className={`dcg-lock-toggle${locked ? " dcg-lock-toggle-on" : ""}`}
                            onClick={toggleLock}
                            aria-pressed={locked}
                            title={locked ? "Curve shape locked: tap to unlock" : "Lock curve shape"}
                          >{locked ? <IconLock /> : <IconUnlock />}</button>
                        </div>
                      ) : (
                      <label className="dcg-edit-field">
                        <span>Time (s)</span>
                        {/* type=text: see the temp field above. commitTime clamps. */}
                        <input
                          type="text" inputMode="numeric" pattern="[0-9]*"
                          disabled={disabled || (locked && i !== lastIdx)}
                          value={rawTime ?? clocks[i]}
                          {...selectAllProps}
                          onChange={e => setRawTime(e.target.value)}
                          onBlur={e => commitTime(i, e.target.value)}
                          onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        />
                      </label>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {violations.length > 0 && (
            <div className="dcr-violation-msg">
              Transition too fast — the device can only heat {MAX_RISE_RATE}°F/s and cool {MAX_FALL_RATE}°F/s.
            </div>
          )}

          <div className="device-curve-actions">
            <button
              className="dcr-add-btn"
              onClick={addPoint}
              disabled={disabled || locked || points.length >= MAX_POINTS}
              title={locked ? "Unlock the curve shape to add points" : undefined}
            >
              + Add point
            </button>
            <button
              className="dcr-apply-btn"
              onClick={handleApply}
              disabled={disabled || points.length < 1 || violations.length > 0}
              title={violations.length > 0 ? "Fix rate violations before applying" : undefined}
            >
              Apply to device
            </button>
          </div>
        </>
      )}
    </div>
  );
});
