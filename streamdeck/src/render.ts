/**
 * Key and dial images, drawn as SVG.
 *
 * Stream Deck renders these with a fairly basic SVG engine, so everything
 * here is plain shapes and text: no filters, no emoji, no web fonts.
 * Keys are 144x144, the dial's touch strip is 200x100.
 */
import type { Phase, ProfileInfo, View } from "./rig.js";

const FONT = "Arial, Helvetica, sans-serif";

/** Background and text for each phase. Green ready, red firing, yellow
 *  problem, grey asleep / off. */
const LOOK: Record<Phase, { bg: string; fg: string; dim: string }> = {
  ready:   { bg: "#15803d", fg: "#ffffff", dim: "#bbf7d0" },
  heating: { bg: "#b91c1c", fg: "#ffffff", dim: "#fecaca" },
  firing:  { bg: "#b91c1c", fg: "#ffffff", dim: "#fecaca" },
  asleep:  { bg: "#3f3f46", fg: "#d4d4d8", dim: "#a1a1aa" },
  appoff:  { bg: "#3f3f46", fg: "#d4d4d8", dim: "#a1a1aa" },
  nokey:   { bg: "#ca8a04", fg: "#111111", dim: "#3f2d00" },
  badkey:  { bg: "#ca8a04", fg: "#111111", dim: "#3f2d00" },
  setup:   { bg: "#ca8a04", fg: "#111111", dim: "#3f2d00" },
  neterr:  { bg: "#ca8a04", fg: "#111111", dim: "#3f2d00" },
};
const FLASH = { bg: "#ca8a04", fg: "#111111", dim: "#3f2d00" };

export const MODE_SHORT: Record<string, string> = {
  steady: "STEADY", ascent: "ASCENT", descent: "DESCENT", valley: "VALLEY", hill: "HILL", custom: "CUSTOM",
};

function statusText(v: View): string {
  const s = v.state;
  switch (v.phase) {
    case "ready": return "READY";
    case "heating": return "HEATING";
    case "firing": return s && s.countdown > 0 ? `FIRING ${s.countdown}s` : "FIRING";
    case "asleep": return "NO RIG";
    case "appoff": return "APP OFF";
    case "nokey": return "SET KEY";
    case "badkey": return "BAD KEY";
    case "setup": return "SETUP";
    case "neterr": return "NO NET";
  }
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);
const deg = (f: number | null | undefined) => (f == null || !(f > 0) ? "--" : `${Math.round(f)}°`);

function text(x: number, y: number, size: number, fill: string, body: string, anchor = "middle", weight = "bold"): string {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(body)}</text>`;
}

/** A small battery: outline, fill to the level, a bolt when charging. */
function battery(x: number, y: number, pct: number, charging: boolean, color: string): string {
  const w = 26, h = 13, lvl = Math.max(0, Math.min(100, pct));
  let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2.5" fill="none" stroke="${color}" stroke-width="2"/>`;
  s += `<rect x="${x + w}" y="${y + 4}" width="3" height="5" rx="1" fill="${color}"/>`;
  s += `<rect x="${x + 2.5}" y="${y + 2.5}" width="${((w - 5) * lvl) / 100}" height="${h - 5}" rx="1" fill="${color}"/>`;
  if (charging) {
    const bx = x + w + 7;
    s += `<polygon points="${bx + 5},${y - 1} ${bx},${y + 8} ${bx + 4},${y + 8} ${bx + 2},${y + 15} ${bx + 8},${y + 5} ${bx + 4},${y + 5}" fill="${color}"/>`;
  }
  return s;
}

function profileLabel(v: View): string {
  const s = v.state;
  if (!s || !s.profile) return "";
  const p = s.profiles[String(s.profile)];
  return p?.name ? `P${s.profile} ${p.name}` : `P${s.profile} ${MODE_SHORT[p?.mode ?? ""] ?? ""}`.trim();
}

const svg = (w: number, h: number, body: string) =>
  `data:image/svg+xml;charset=utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`,
  )}`;

/**
 * The Rig key. Top: profile number and name. Middle: temp. Then battery.
 * Bottom: status. `flash` swaps in a short message for a moment.
 */
export function rigKey(v: View, flash?: string, pending = false): string {
  const look = flash ? FLASH : LOOK[v.phase];
  const s = v.state;
  let b = `<rect width="144" height="144" rx="18" fill="${look.bg}"/>`;
  b += text(72, 27, 19, look.fg, cut(profileLabel(v) || "Skrunk Rig", 12));
  b += text(72, 86, 50, look.fg, deg(s?.temperature));
  // Battery row, centred: icon (+ bolt when charging) then the percent.
  if (s) {
    const x0 = s.charging ? 36 : 42;
    b += battery(x0, 99, s.battery, s.charging, look.dim);
    b += text(x0 + (s.charging ? 50 : 36), 111, 15, look.dim, `${s.battery}%`, "start");
  }
  const status = pending ? "..." : flash ?? statusText(v);
  b += text(72, 136, status.length > 9 ? 16 : 19, look.fg, status);
  return svg(144, 144, b);
}

/** A tiny drawing of a custom curve. */
function curvePath(pts: { temp: number; time: number }[], x: number, y: number, w: number, h: number): string {
  if (!pts.length) return "";
  const t1 = Math.max(1, ...pts.map((p) => p.time));
  const lo = Math.min(...pts.map((p) => p.temp)) - 5, hi = Math.max(...pts.map((p) => p.temp)) + 5;
  const X = (t: number) => x + (t / t1) * w, Y = (f: number) => y + h - ((f - lo) / Math.max(10, hi - lo)) * h;
  return pts.map((p, i) => `${i ? "L" : "M"}${X(p.time).toFixed(1)},${Y(p.temp).toFixed(1)}`).join(" ");
}

/** A Profile key. Highlighted when it's the active profile. */
export function profileKey(v: View, n: number, flash?: string, pending = false): string {
  const s = v.state;
  const p: ProfileInfo | undefined = s?.profiles[String(n)];
  const active = !!s && s.profile === n;
  const firing = v.phase === "heating" || v.phase === "firing";
  const live = !!s;
  const accent = !live ? "#71717a" : active ? (firing ? "#ef4444" : "#22c55e") : "#a1a1aa";
  let b = `<rect width="144" height="144" rx="18" fill="${flash ? FLASH.bg : active ? (firing ? "#3b0d0d" : "#0f2a18") : "#18181b"}"/>`;
  if (active && !flash) b += `<rect x="3" y="3" width="138" height="138" rx="16" fill="none" stroke="${accent}" stroke-width="6"/>`;
  const fg = flash ? FLASH.fg : live ? "#ffffff" : "#a1a1aa";
  b += text(72, 32, 24, flash ? FLASH.fg : accent, `P${n}`);
  if (p?.name) b += text(72, 58, 17, fg, cut(p.name, 12));
  if (flash || pending) {
    b += text(72, 98, flash && flash.length > 8 ? 18 : 22, fg, pending ? "..." : flash!);
    return svg(144, 144, b);
  }
  const mode = p?.mode ?? null;
  if (mode === "custom" && p?.curve?.length) {
    b += text(72, p.name ? 90 : 84, 28, fg, deg(p.curve[0].temp));
    b += `<path d="${curvePath(p.curve, 26, 98, 92, 22)}" fill="none" stroke="${accent}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
    b += text(72, 136, 13, flash ? FLASH.fg : "#a1a1aa", "CUSTOM");
  } else {
    b += text(72, p?.name ? 96 : 92, 32, fg, deg(p?.temp));
    const hold = p?.hold_time ? ` ${p.hold_time}s` : "";
    b += text(72, 128, 15, "#a1a1aa", mode ? `${MODE_SHORT[mode] ?? mode.toUpperCase()}${hold}` : "");
  }
  return svg(144, 144, b);
}

/**
 * The dial's touch strip (200x100): status color, temp, profile, battery.
 * `aim` is the profile the dial is being turned to, before it's sent.
 */
export function rigDial(v: View, flash?: string, pending = false, aim?: number): string {
  const look = flash ? FLASH : LOOK[v.phase];
  const s = v.state;
  let b = `<rect width="200" height="100" rx="10" fill="${look.bg}"/>`;
  b += text(12, 58, 44, look.fg, deg(s?.temperature), "start");
  const status = pending ? "..." : flash ?? statusText(v);
  b += text(12, 88, status.length > 9 ? 15 : 18, look.fg, status, "start");
  const shown = aim ?? s?.profile;
  if (shown) {
    const p = s?.profiles[String(shown)];
    b += text(188, 26, 20, look.fg, `${aim ? "> " : ""}P${shown}`, "end");
    b += text(188, 46, 13, look.dim, cut(p?.name || MODE_SHORT[p?.mode ?? ""] || "", 11), "end");
  }
  if (s) {
    b += battery(140, 72, s.battery, false, look.dim);
    b += text(136, 84, 13, look.dim, `${s.battery}%`, "end");
    if (s.charging) b += `<polygon points="179,70 174,79 178,79 176,86 182,76 178,76" fill="${look.dim}"/>`;
  }
  return svg(200, 100, b);
}
