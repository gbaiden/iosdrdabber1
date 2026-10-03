/**
 * The settings that belong to the APP rather than to a rig.
 *
 * Everything here is a choice about how this app behaves — whether it hunts
 * for a rig on its own, when it warns about battery, whether the LEDs stay
 * dark — as opposed to the temps, hold times and curves, which live on the
 * rig itself and come back off it on every connect. That difference is the
 * whole reason this file exists: a rig remembers its own profiles, and
 * nothing remembers these. Clearing site data, reinstalling the APK or
 * picking up a second phone puts every one of them back to its default.
 *
 * So they are collected in one place, behind one setter, for two reasons:
 *
 *   1. Every write goes through `writeAppSetting`, which notifies listeners.
 *      That is what lets the Social layer push a change up the moment it
 *      happens, without every call site in App.tsx knowing that Social
 *      exists — this module imports nothing and is safe in the main bundle.
 *
 *   2. The defaults are written down once. They were previously inlined in
 *      four different `useState` initialisers with four slightly different
 *      shapes (`!== "0"`, `=== "1"`, `stored === null ? … : …`), which is
 *      exactly how a default drifts between the place that reads it and the
 *      place that restores it.
 *
 * `services/socialSettings.ts` is the other half: it maps these onto the
 * account. It is a lazy chunk. This file is not, and must stay that way.
 */

export interface AppSettings {
  /** Hunt for a known rig in the background and connect without being asked. */
  autoConnect: boolean;
  /** Show the low power dialog at all. */
  lowBatteryEnabled: boolean;
  /** Percentage the warning fires at, 5 to 50. */
  lowBatteryThreshold: number;
  /** "Don't show this again" from inside the dialog. */
  lowBatteryDismissed: boolean;
  /** LEDs off, including while firing. */
  advancedStealth: boolean;
  /** The "get the Android app" banner has been dismissed. */
  nativePromoDismissed: boolean;
  /** The answer to the Skrunkle prompt, or null if it has not been asked. */
  skrunkleShown: "yes" | "no" | null;
}

export type AppSettingKey = keyof AppSettings;

/**
 * The localStorage keys, unchanged from where they were written inline, so an
 * existing install keeps its settings across this change.
 *
 * `advancedStealth` is the one new key. Advanced Stealth has never persisted
 * at all — it was plain component state and reset on every reload — so there
 * is nothing to stay compatible with.
 */
const KEYS: Record<AppSettingKey, string> = {
  autoConnect: "switch2_autoconnect",
  lowBatteryEnabled: "switch2_lowbat_enabled",
  lowBatteryThreshold: "switch2_lowbat_threshold",
  lowBatteryDismissed: "switch2_lowbat_dismissed",
  advancedStealth: "switch2_stealth",
  nativePromoDismissed: "switch2_native_promo_dismissed",
  skrunkleShown: "switch2_skrunkle_shown",
};

export const LOW_BATTERY_MIN = 5;
export const LOW_BATTERY_MAX = 50;

export function clampThreshold(v: number): number {
  if (!Number.isFinite(v)) return 20;
  return Math.max(LOW_BATTERY_MIN, Math.min(LOW_BATTERY_MAX, Math.round(v)));
}

/* --- reading -------------------------------------------------------------- */

function raw(key: AppSettingKey): string | null {
  try {
    return localStorage.getItem(KEYS[key]);
  } catch {
    // Private mode. Everything falls back to its default and nothing persists,
    // which is the same deal the rest of the app already makes.
    return null;
  }
}

/**
 * Note each default is expressed against a MISSING key, not against "0".
 */
export function readAppSettings(): AppSettings {
  const autoConnect = raw("autoConnect");
  const lowEnabled = raw("lowBatteryEnabled");
  const threshold = raw("lowBatteryThreshold");
  const promo = raw("nativePromoDismissed");
  const skrunkle = raw("skrunkleShown");

  return {
    autoConnect: autoConnect === "1",
    lowBatteryEnabled: lowEnabled === null ? true : lowEnabled === "1",
    lowBatteryThreshold: threshold === null ? 20 : clampThreshold(parseInt(threshold, 10)),
    lowBatteryDismissed: raw("lowBatteryDismissed") === "1",
    advancedStealth: raw("advancedStealth") === "1",
    nativePromoDismissed: promo !== null && promo !== "0",
    skrunkleShown: skrunkle === "yes" || skrunkle === "no" ? skrunkle : null,
  };
}

/* --- writing -------------------------------------------------------------- */

function store(key: AppSettingKey, value: AppSettings[AppSettingKey]): void {
  try {
    if (value === null) {
      localStorage.removeItem(KEYS[key]);
    } else if (typeof value === "boolean") {
      localStorage.setItem(KEYS[key], value ? "1" : "0");
    } else {
      localStorage.setItem(KEYS[key], String(value));
    }
  } catch {
    /* private mode: it just won't survive the reload */
  }
}

/**
 * Coerces whatever came back from the account into the shape this app expects.
 * The column types and the check constraints already do most of this
 * server-side; the clamp is here because a threshold is the one value where a
 * bad number would silently break the warning rather than fail loudly.
 */
function coerce(patch: Partial<AppSettings>): Partial<AppSettings> {
  const out: Partial<AppSettings> = { ...patch };
  if (out.lowBatteryThreshold !== undefined && out.lowBatteryThreshold !== null) {
    out.lowBatteryThreshold = clampThreshold(out.lowBatteryThreshold);
  }
  if (out.skrunkleShown !== undefined &&
      out.skrunkleShown !== "yes" && out.skrunkleShown !== "no") {
    out.skrunkleShown = null;
  }
  return out;
}

/* --- change notification -------------------------------------------------- */

/**
 * `local` is someone touching a control in this app; `remote` is a pull from
 * the account being applied. The distinction is the loop guard: a listener
 * that pushes to the server must ignore `remote`, or applying a pull
 * immediately writes the same values back up.
 */
export type ChangeOrigin = "local" | "remote";
type Listener = (settings: AppSettings, origin: ChangeOrigin) => void;

const listeners = new Set<Listener>();

export function subscribeAppSettings(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function notify(origin: ChangeOrigin): void {
  const settings = readAppSettings();
  for (const fn of listeners) {
    try {
      fn(settings, origin);
    } catch {
      // One bad listener must not stop the others, and must never stop the
      // value from having been saved — the write already happened.
    }
  }
}

/** Saves one setting and tells everyone. Use this instead of localStorage. */
export function writeAppSetting<K extends AppSettingKey>(
  key: K,
  value: AppSettings[K],
): void {
  store(key, value);
  notify("local");
}

/**
 * Applies what came down from the account. Keys the account has no opinion on
 * (null, or absent) are left alone rather than reset, so a setting added in a
 * later build doesn't get wiped on the first phone to pull an older row.
 */
export function applyRemoteSettings(patch: Partial<AppSettings>): AppSettings {
  const clean = coerce(patch);
  let touched = false;

  for (const key of Object.keys(KEYS) as AppSettingKey[]) {
    const value = clean[key];
    if (value === undefined) continue;
    // skrunkleShown is the only setting where null is a real value ("never
    // asked"), and even there an account that has never asked should not
    // un-ask a phone that has.
    if (value === null) continue;
    store(key, value);
    touched = true;
  }

  if (touched) notify("remote");
  return readAppSettings();
}
