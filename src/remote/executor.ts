/**
 * Runs one remote command against the connected rig.
 *
 * The rule for everything in here: a command may do exactly what a tap in the
 * app can do, in the state the app is in right now, and nothing more. Each
 * case below names the control it stands in for and copies that control's
 * limits and its `disabled` condition. When the button would be greyed out,
 * the command is refused with the reason, rather than clamped into something
 * the caller didn't ask for.
 *
 * Pure apart from the callbacks it's handed, so it runs in tests without
 * React or Bluetooth.
 */
import type { DeviceState, DeviceCurvePoint } from "../services/bluetooth";
import { LIGHT_MODES, HEAT_MODE_NAMES, firmwareDate, lightModeUsable } from "../services/bluetooth";
import { isDec2026, NUDGE_STEP_F, NUDGE_MAX_F } from "../services/rigUnits";

export interface RemoteActions {
  startHeat(): Promise<unknown>;
  stopHeat(): Promise<unknown>;
  stealthFire(): Promise<unknown>;
  addTime(): Promise<unknown>;
  setProfile(p: number): Promise<unknown>;
  setTemperature(t: number): Promise<unknown>;
  setProfileTemperature(p: number, t: number): Promise<boolean>;
  setHeatMode(m: number): Promise<unknown>;
  setProfileMode(p: number, m: number): Promise<boolean>;
  setHoldTime(s: number, p: number): Promise<boolean>;
  /** The app's own per-profile hold record (localStorage), same as the slider. */
  updateHoldDuration(p: number, s: number): void;
  setCustomCurve(pts: DeviceCurvePoint[]): Promise<unknown>;
  setProfileCustomCurve(p: number, pts: DeviceCurvePoint[]): Promise<boolean>;
  setLightMode(v: number): Promise<unknown>;
  setBrightness(v: number): Promise<unknown>;
  setHaptic(on: boolean): Promise<unknown>;
  setAutoShutOff(m: number): Promise<unknown>;
  /** SW2-261202+ quick adjust: the -/+ buttons while firing. */
  nudgeTemp(dir: 1 | -1): Promise<boolean>;
  setStealth(on: boolean): void;
}

export interface RemoteContext {
  state(): DeviceState;
  stealth(): boolean;
  cleaning(): boolean;
  holdDurations(): Record<number, number>;
  profileNames?(): (string | null)[] | null;
  actions: RemoteActions;
}

/** Thrown for "the app said no". The message goes back to the caller as is. */
export class Refused extends Error {}
const no = (msg: string): never => { throw new Refused(msg); };

/** Refused while heating: anything that changes the temperature, directly
 *  or by switching what decides it. */
export const HEAT_LOCKED = new Set([
  "set_temperature", "set_mode", "set_curve", "set_hold_time", "set_profile",
]);

export const MODE_BY_NAME: Record<string, number> = {
  steady: 0xa1, ascent: 0xb1, descent: 0xc1, valley: 0xd1, hill: 0xe1, custom: 0xf1,
};
const MODE_NAME: Record<number, string> = Object.fromEntries(
  Object.entries(MODE_BY_NAME).map(([k, v]) => [v, k]),
);

const lightName = (v: number) => LIGHT_MODES.find((m) => m.value === v)?.name ?? null;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function int(v: unknown, lo: number, hi: number, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) {
    no(`${what} must be a whole number from ${lo} to ${hi}`);
  }
  return v as number;
}
function optProfile(v: unknown): number | null {
  return v === undefined || v === null ? null : int(v, 1, 5, "profile");
}

/** The curve editor's rules (DeviceCurvePanel): 2-6 points, first at 0s,
 *  1s+ apart, 250-650°F, up to 90s, rise <= 10°F/s, fall <= 3°F/s. The editor
 *  won't Apply a curve that breaks them, so neither does this. */
export function checkCurve(raw: unknown): DeviceCurvePoint[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 6) no("points must be a list of 2 to 6 {temp, time}");
  const pts = (raw as unknown[]).map((p, i) => {
    const o = (p ?? {}) as Record<string, unknown>;
    return {
      tempF: int(o.temp, 250, 650, `point ${i + 1} temp`),
      timeSecs: int(o.time, 0, 90, `point ${i + 1} time`),
    };
  });
  if (pts[0].timeSecs !== 0) no("the first point's time must be 0");
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].timeSecs - pts[i - 1].timeSecs;
    if (dt < 1) no(`point ${i + 1} must come at least 1s after point ${i}`);
    const rate = (pts[i].tempF - pts[i - 1].tempF) / dt;
    if (rate > 10) no(`point ${i} to ${i + 1} rises ${rate.toFixed(1)}°F/s; the heater can do 10°F/s`);
    if (rate < -3) no(`point ${i} to ${i + 1} falls ${(-rate).toFixed(1)}°F/s; it can cool 3°F/s`);
  }
  return pts;
}

/** What the API's /v1/state returns. Nothing that identifies the rig. */
export function snapshot(
  s: DeviceState,
  stealth: boolean,
  holds: Record<number, number>,
  names: (string | null)[] | null = null,
) {
  const profiles: Record<string, unknown> = {};
  for (let p = 1; p <= 5; p++) {
    profiles[p] = {
      name: names?.[p - 1] ?? null,
      temp: s.profileTemps[p] ?? null,
      mode: MODE_NAME[s.profileModes[p]] ?? null,
      hold_time: holds[p] ?? s.profileHoldTimes[p] ?? null,
      curve: s.profileModes[p] === 0xf1
        ? (s.profileCustomCurves[p] ?? []).map((c) => ({ temp: c.tempF, time: c.timeSecs }))
        : null,
    };
  }
  const canAdd = s.heating && s.countdown <= 80 && s.sessionExtend < s.maxExtensions && !s.sessionMaxReached;
  return {
    connected: s.connected,
    rig: s.deviceType === "switchgo" ? "Switch Go" : s.deviceType === "switch2" ? "Switch 2" : null,
    temperature: s.temperature,
    target_temp: s.targetTemp,
    heating: s.heating,
    countdown: s.heating ? s.countdown : 0,
    can_add_time: canAdd,
    // Seconds added to this session with +10 (10 a press, as the rig reports
    // it). 0 when not firing.
    added_time: s.heating ? (s.sessionExtend || 0) * 10 : 0,
    // Quick adjust (SW2-261202+): how far this session is shifted, in °F.
    // null on firmware without it.
    temp_offset: isDec2026(firmwareDate(s.linkFirmware)) ? (s.heating ? s.tempOffset : 0) : null,
    battery: s.battery,
    charging: s.charging,
    profile: s.profile,
    mode: MODE_NAME[s.heatMode] ?? null,
    profiles,
    light_mode: lightName(s.lightMode),
    brightness: stealth ? null : s.brightness,
    stealth,
    haptic: s.haptic,
    auto_off: s.autoShutOff,
  };
}

export async function runRemote(action: string, rawArgs: unknown, ctx: RemoteContext): Promise<unknown> {
  const a = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const s = ctx.state();
  const A = ctx.actions;

  // Every control in the app is disabled until a rig is connected and has
  // reported in. Same here.
  if (!s.connected) no("No rig connected.");
  if (s.a9ReceivedCount < 1 || s.profile < 1) no("The rig is still connecting.");
  if (ctx.cleaning()) no("Cleaning assist is running.");

  // Nothing that changes what the heater is aiming for runs mid-session, for
  // any profile, apart from quick_adjust (the -/+ buttons while firing, on
  // firmware that has it). Stop, +10, lights and the other settings still work.
  if (s.heating && HEAT_LOCKED.has(action)) {
    no("The rig is firing. Temps, modes, curves, hold time and profile are locked until the session ends.");
  }

  const active = s.profile;
  const done = () => snapshot(ctx.state(), ctx.stealth(), ctx.holdDurations(), ctx.profileNames?.() ?? null);

  switch (action) {
    // ---- the FIRE button (handleFire) -----------------------------------
    case "start": {
      if (s.heating) return { already: true, ...done() };
      if (ctx.stealth()) await A.stealthFire(); else await A.startHeat();
      return done();
    }
    // ---- Stop -----------------------------------------------------------
    case "stop": {
      if (!s.heating) return { already: true, ...done() };
      await A.stopHeat();
      return done();
    }
    // ---- +10, only drawn when all of these hold ---------------------------
    case "add_time": {
      if (!s.heating) no("Not heating.");
      if (s.sessionMaxReached || s.sessionExtend >= s.maxExtensions) no("This session is already at the most time the rig allows.");
      if (s.countdown > 80) no("+10 is available once 80 seconds or less are left.");
      await A.addTime();
      return done();
    }
    // ---- -/+ while firing: quick adjust, SW2-261202+ only ---------------------
    case "quick_adjust": {
      const dir = (a.direction === "up" ? 1 : a.direction === "down" ? -1 : no('direction must be "up" or "down"')) as 1 | -1;
      if (!s.heating) no("Not heating. Quick adjust only works mid-session; use set_temperature otherwise.");
      if (!isDec2026(firmwareDate(s.linkFirmware))) no("This rig's firmware doesn't have quick adjust. Update it in the Dr. Dabber app.");
      if (s.holdActive) no("Quick adjust is off while hold is on.");
      if (Math.abs(s.tempOffset + dir * NUDGE_STEP_F) > NUDGE_MAX_F) {
        no(`This session is already ${dir > 0 ? "+" : "-"}${NUDGE_MAX_F}°F, the most the rig allows.`);
      }
      if (!(await A.nudgeTemp(dir))) no("The rig didn't take it.");
      return done();
    }
    // ---- profile tabs -----------------------------------------------------
    case "set_profile": {
      const p = int(a.profile, 1, 5, "profile");
      if (p !== active) await A.setProfile(p);
      return done();
    }
    // ---- target temp: +/- and the number box (300-650°F) -----------------
    case "set_temperature": {
      const t = int(a.temp, 300, 650, "temp");
      const p = optProfile(a.profile) ?? active;
      if (p === active) {
        if (s.heating) no("The target can't change mid-session.");
        if (s.heatMode === 0xf1) no("This profile is on Custom, where the curve sets the temperature.");
        await A.setTemperature(t);
      } else {
        if (s.profileModes[p] === 0xf1) no(`Profile ${p} is on Custom, where the curve sets the temperature.`);
        if (!(await A.setProfileTemperature(p, t))) no("The rig didn't take it.");
      }
      return done();
    }
    // ---- mode buttons ------------------------------------------------------
    case "set_mode": {
      const key = typeof a.mode === "string" ? slug(a.mode) : "";
      const m = MODE_BY_NAME[key] ?? (typeof a.mode === "number" && HEAT_MODE_NAMES[a.mode] ? a.mode : undefined);
      if (m === undefined) no(`mode must be one of: ${Object.keys(MODE_BY_NAME).join(", ")}`);
      if (s.holdActive) no("Modes are locked while hold is on.");
      const p = optProfile(a.profile) ?? active;
      if (p === active) await A.setHeatMode(m!);
      else if (!(await A.setProfileMode(p, m!))) no("The rig didn't take it.");
      return done();
    }
    // ---- hold time slider (15-90s) -----------------------------------------
    case "set_hold_time": {
      const v = int(a.seconds, 15, 90, "seconds");
      if (s.holdActive) no("Hold time is locked while hold is on.");
      const p = optProfile(a.profile) ?? active;
      ctx.actions.updateHoldDuration(p, v);
      if (!(await A.setHoldTime(v, p))) no("The rig didn't take it.");
      return done();
    }
    // ---- curve editor Apply -------------------------------------------------
    case "set_curve": {
      const pts = checkCurve(a.points);
      if (s.holdActive) no("The curve is locked while hold is on.");
      const p = optProfile(a.profile) ?? active;
      if (p === active) await A.setCustomCurve(pts);
      else if (!(await A.setProfileCustomCurve(p, pts))) no("The rig didn't take it.");
      return done();
    }
    // ---- light drawer -----------------------------------------------------
    case "set_light_mode": {
      const fw = firmwareDate(s.linkFirmware);
      const usable = LIGHT_MODES.filter((m) => lightModeUsable(m, fw));
      const want = a.mode;
      const hit = typeof want === "number"
        ? usable.find((m) => m.value === want)
        : typeof want === "string" ? usable.find((m) => slug(m.name) === slug(want)) : undefined;
      if (!hit) no(`Unknown light mode for this rig. Try: ${usable.map((m) => m.name).join(", ")}`);
      await A.setLightMode(hit!.value);
      return done();
    }
    case "set_brightness": {
      const v = int(a.value, 0, 100, "value");
      if (ctx.stealth()) no("Brightness is locked while Advanced Stealth is on.");
      await A.setBrightness(v);
      return done();
    }
    case "set_stealth": {
      if (typeof a.enabled !== "boolean") no("enabled must be true or false");
      A.setStealth(a.enabled as boolean);
      return done();
    }
    // ---- settings drawer ----------------------------------------------------
    case "set_haptic": {
      if (typeof a.enabled !== "boolean") no("enabled must be true or false");
      await A.setHaptic(a.enabled as boolean);
      return done();
    }
    case "set_auto_off": {
      await A.setAutoShutOff(int(a.minutes, 0, 60, "minutes"));
      return done();
    }
  }
  return no(`Unknown action "${action}".`);
}

/** Short words for the in-app notice: "Home Assistant set temp to 420°F". */
export function describe(action: string, a: Record<string, unknown>): string {
  switch (action) {
    case "start": return "started a session";
    case "stop": return "stopped the session";
    case "add_time": return "added 10s";
    case "quick_adjust": return `turned the session ${a.direction === "down" ? "down" : "up"} 5°F`;
    case "set_profile": return `switched to profile ${a.profile}`;
    case "set_temperature": return `set ${a.profile ? `profile ${a.profile} ` : ""}to ${a.temp}°F`;
    case "set_mode": return `set mode to ${a.mode}`;
    case "set_hold_time": return `set hold time to ${a.seconds}s`;
    case "set_curve": return "changed the curve";
    case "set_light_mode": return `set the light to ${a.mode}`;
    case "set_brightness": return `set brightness to ${a.value}%`;
    case "set_stealth": return `turned Advanced Stealth ${a.enabled ? "on" : "off"}`;
    case "set_haptic": return `turned haptics ${a.enabled ? "on" : "off"}`;
    case "set_auto_off": return `set auto off to ${a.minutes}m`;
  }
  return action;
}
