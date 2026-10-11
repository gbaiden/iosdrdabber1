import { getSupabase, isSocialConfigured } from "./supabase";
import { ownedDevice, type RigType } from "./socialDevices";
import {
  emptyProfileNames,
  normalizeProfileName,
  toProfileNames,
  type ProfileNames,
} from "../profileNames";

/**
 * Names for the connected rig's five profiles, stored on the account.
 *
 * One row per named profile in device_profile_names (supabase/part21), hung
 * off the rig's slot, so a name follows the rig to any phone signed in to the
 * same account and survives a reinstall. The table is readable by its owner
 * only. Friends get the names through list_friend_devices(), and only while
 * the owner has show_profile_names on.
 *
 * Writes go through set_profile_name(), which cleans the text the same way
 * normalizeProfileName() does and deletes the row when nothing is left.
 */

export interface RigProfileNames {
  /** The account's slot for this rig. */
  deviceId: string;
  names: ProfileNames;
  /** Where the local copy lives. null when the rig can't be told apart. */
  cacheKey: string | null;
}

/* --- local copy ------------------------------------------------------------ */

// One copy per rig, so the names are on screen as soon as the profiles have
// loaded, and still there with no connection. Keyed by the rig's serial, which
// is already kept in the clear under switch2_device_serial_* and never leaves
// the phone, falling back to its advertised name for firmware that sends no
// serial. Per rig and never per type: a single shared key is the bug that once
// let a Go inherit a Switch 2's sync state.
const CACHE_PREFIX = "switch2_profile_names_";

export function profileNamesCacheKey(
  type: RigType,
  serial: string | null,
  deviceName: string | null,
): string | null {
  const s = serial?.trim();
  if (s) return `${CACHE_PREFIX}${type}_s_${s}`;
  const n = deviceName?.trim();
  if (n) return `${CACHE_PREFIX}${type}_n_${n}`;
  return null;
}

export function readCachedProfileNames(cacheKey: string | null): RigProfileNames | null {
  if (!cacheKey) return null;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { deviceId?: unknown; names?: unknown };
    if (typeof parsed.deviceId !== "string") return null;
    return { deviceId: parsed.deviceId, names: toProfileNames(parsed.names), cacheKey };
  } catch {
    return null;
  }
}

function writeCache(cacheKey: string | null, deviceId: string, names: ProfileNames): void {
  if (!cacheKey) return;
  try {
    localStorage.setItem(cacheKey, JSON.stringify({ deviceId, names }));
  } catch {
    /* private mode: they load from the account next time instead */
  }
}

/**
 * Drops every local copy. Runs inside clearSyncState(), so on sign out, on
 * account deletion and when a rig is removed, each of which can leave a copy
 * pointing at a slot this phone no longer owns.
 */
export function clearProfileNameCache(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(CACHE_PREFIX)) doomed.push(key);
    }
    doomed.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* nothing to do */
  }
}

/* --- account --------------------------------------------------------------- */

/**
 * Whether this phone can use names at all: Social configured and a session
 * present. Normally answered from local storage, though supabase-js refreshes
 * an expired session here, which does touch the network.
 */
export async function profileNamesAvailable(): Promise<boolean> {
  if (!isSocialConfigured()) return false;
  const sb = await getSupabase();
  const { data } = await sb.auth.getSession();
  return Boolean(data.session);
}

/**
 * The connected rig's slot and the names stored on it, refreshing the local
 * copy on the way. Null for a rig that isn't on the account yet; once the user
 * says it's theirs it can be named before its first upload.
 */
export async function loadProfileNames(
  type: RigType,
  serial: string | null,
  deviceName: string | null,
): Promise<RigProfileNames | null> {
  const sb = await getSupabase();
  // A rig that isn't on the account has nowhere to keep names (and naming one
  // must not add it): null until the user says it's theirs.
  const deviceId = await ownedDevice(deviceName, type, serial);
  if (!deviceId) return null;

  const { data, error } = await sb
    .from("device_profile_names")
    .select("slot, name")
    .eq("device_id", deviceId);
  if (error) throw error;

  const names = emptyProfileNames();
  for (const row of (data ?? []) as { slot: number; name: string }[]) {
    if (row.slot >= 1 && row.slot <= 5) names[row.slot - 1] = row.name;
  }

  const cacheKey = profileNamesCacheKey(type, serial, deviceName);
  writeCache(cacheKey, deviceId, names);
  return { deviceId, names, cacheKey };
}

/**
 * Names one profile, or clears its name when the text cleans up to nothing.
 * Resolves to what the account now holds for that profile.
 */
export async function saveProfileName(
  rig: Pick<RigProfileNames, "deviceId" | "cacheKey">,
  profile: number,
  input: string,
): Promise<string | null> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("set_profile_name", {
    p_device: rig.deviceId,
    p_slot: profile,
    p_name: normalizeProfileName(input),
  });
  if (error) throw error;
  const stored = typeof data === "string" && data ? data : null;

  // Patch the copy in place rather than rewriting it from the caller's
  // snapshot: two quick saves to different profiles would otherwise each put
  // back the name the other one had just changed.
  const cached = readCachedProfileNames(rig.cacheKey);
  if (cached && cached.deviceId === rig.deviceId) {
    const names = [...cached.names];
    names[profile - 1] = stored;
    writeCache(rig.cacheKey, rig.deviceId, names);
  }
  return stored;
}
