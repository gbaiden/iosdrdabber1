import { getSupabase } from "./supabase";
import { sha256Hex } from "./socialAuth";

/**
 * Device slots.
 *
 * A slot is one of the user's rigs: somewhere for its profiles and its stats
 * to hang. Matching a connected rig to a slot is done by a fingerprint of the
 * name stored on the rig itself, which is stable across phones and survives a
 * reinstall, unlike the Web Bluetooth device id.
 *
 * The fingerprint is hashed here and never sent in the clear, and the stored
 * fingerprints are not readable through the API at all — match_device() does
 * the comparison inside the database. Device names are low entropy, so a hash
 * anyone can read is a hash anyone can guess back to a name.
 */

export type RigType = "switch2" | "switchgo";

export interface DeviceSlot {
  id: string;
  deviceType: RigType;
  nickname: string | null;
  shareCode: string | null;
  profilesUpdatedAt: string | null;
  createdAt: string;
  /** 0 until this rig has synced once. */
  totalCycles: number;
  totalSeconds: number;
}

interface StatsRow {
  total_cycles: number | null;
  total_seconds: number | null;
}

interface DeviceRow {
  id: string;
  device_type: RigType;
  nickname: string | null;
  share_code: string | null;
  profiles_updated_at: string | null;
  created_at: string;
  // PostgREST returns an embedded one-to-one as an object, but has returned an
  // array in the past and does so for a one-to-many it cannot tell apart from
  // this one. Accept both rather than depend on which.
  device_stats: StatsRow | StatsRow[] | null;
}

const BASE_COLUMNS =
  "id, device_type, nickname, share_code, profiles_updated_at, created_at";
const COLUMNS = `${BASE_COLUMNS}, device_stats(total_cycles, total_seconds)`;

function statsOf(row: DeviceRow): StatsRow | null {
  const s = row.device_stats;
  if (!s) return null;
  return Array.isArray(s) ? (s[0] ?? null) : s;
}

/**
 * Two kinds of key, prefixed so the server can tell them apart.
 *
 *   s:  serial number  — unique per rig, survives a rename, so two identical
 *                        rigs are genuinely distinguishable. Read from the c3
 *                        notification, not GATT 0x2a25, which Chrome hides.
 *   n:  device name    — the old scheme, kept as a fallback for rigs whose
 *                        firmware sends no c3 and for slots paired before
 *                        serials existed.
 *
 * Both are hashed here. Neither raw value ever leaves the device.
 */
export async function serialFingerprint(
  serial: string | null | undefined,
): Promise<string | null> {
  if (!serial) return null;
  const normalized = serial.trim().toUpperCase();
  if (!normalized) return null;
  // Not scoped by type: a serial is already unique, and scoping it would mean
  // a rig re-detected as the other type stopped matching itself.
  const hash = await sha256Hex(`skrunk-serial-v1:${normalized}`);
  return `s:${hash.slice(0, 16)}`;
}

export async function deviceFingerprint(
  name: string | null | undefined,
  type: RigType,
): Promise<string | null> {
  if (!name) return null;
  // Platforms disagree about trailing spaces and case, and that disagreement
  // would otherwise produce two fingerprints for one rig.
  const normalized = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalized) return null;
  // Deliberately NOT prefixed. Slots created before serials exist store the
  // bare hash, and changing the shape here would orphan every one of them.
  const hash = await sha256Hex(`skrunk-device-v1:${type}:${normalized}`);
  return hash.slice(0, 16);
}

// Calls still waiting on match_device, by the keys they sent. The sync loop
// and the profile name field both ask for the connected rig's slot as the
// connect burst finishes, and match_device creates a slot when it finds none.
// Two calls racing for a rig seen for the first time would each create one,
// splitting its stats and names across two slots. Sharing the call in flight
// makes the second caller wait for the first one's answer instead.
const matching = new Map<string, Promise<string>>();

/**
 * Finds the slot for the rig you are connected to, creating one if this is a
 * rig we have not seen. Safe to call on every connect, and from more than one
 * place at once.
 */
export async function matchDevice(
  name: string | null | undefined,
  type: RigType,
  serial?: string | null,
): Promise<string> {
  // Never register or look up a rig by name alone: that is how a rig ends up with a second slot.
  if (!serial) throw new Error("This rig hasn't reported its serial yet.");
  const [serialKey, nameKey] = await Promise.all([
    serialFingerprint(serial),
    deviceFingerprint(name, type),
  ]);

  const key = `${type}|${serialKey ?? ""}|${nameKey ?? ""}`;
  const pending = matching.get(key);
  if (pending) return pending;

  const call = (async () => {
    const sb = await getSupabase();
    const { data, error } = await sb.rpc("match_device", {
      p_serial_key: serialKey,
      p_name_key: nameKey,
      p_type: type,
    });
    if (error) throw error;
    return data as string;
  })();

  matching.set(key, call);
  try {
    return await call;
  } finally {
    matching.delete(key);
  }
}

/* --- "is this your rig?" ------------------------------------------------- */

// Rigs answered with "No, don't ask again" on this phone, and rigs answered
// "Yes" here, both by serial fingerprint (hashed, like everything else that
// identifies a rig). "No" alone only lasts until the app is closed.
const IGNORED_KEY = "switch2_ignored_rigs";
const CLAIMED_KEY = "switch2_claimed_rigs";
const ignoredThisSession = new Set<string>();

function readKeys(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

function writeKeys(key: string, keys: Set<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...keys])); } catch { /* private mode */ }
}

/** Forgets every "Yes" on this phone. On sign out, and when a rig is removed. */
export function clearClaimedRigs(): void {
  try { localStorage.removeItem(CLAIMED_KEY); } catch { /* nothing to do */ }
}

export async function isRigIgnored(serial: string | null | undefined): Promise<boolean> {
  const key = await serialFingerprint(serial);
  if (!key) return false;
  return ignoredThisSession.has(key) || readKeys(IGNORED_KEY).has(key);
}

/** "No" (this session) or "No, don't ask again" (on this phone, for good). */
export async function ignoreRig(serial: string | null | undefined, forever: boolean): Promise<void> {
  const key = await serialFingerprint(serial);
  if (!key) return;
  ignoredThisSession.add(key);
  if (forever) {
    const keys = readKeys(IGNORED_KEY);
    keys.add(key);
    writeKeys(IGNORED_KEY, keys);
  }
}

/**
 * The slot of the connected rig if it is already on this account, else null.
 * Never creates one (supabase/part30). Before part 30 has been run the lookup
 * doesn't exist yet and every rig counts as new, so the app asks.
 */
export async function findDevice(
  name: string | null | undefined,
  type: RigType,
  serial: string | null | undefined,
): Promise<string | null> {
  if (!serial) return null;
  const [serialKey, nameKey] = await Promise.all([
    serialFingerprint(serial),
    deviceFingerprint(name, type),
  ]);
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("find_device", {
    p_serial_key: serialKey,
    p_name_key: nameKey,
    p_type: type,
  });
  if (error) {
    // PGRST202: no such function, i.e. part 30 not run yet.
    if ((error as { code?: string }).code === "PGRST202") return null;
    throw error;
  }
  return (data as string | null) ?? null;
}

/**
 * The slot to sync the connected rig to, or null when it isn't the user's.
 * A rig answered "Yes" on this phone still counts if find_device is missing.
 */
export async function ownedDevice(
  name: string | null | undefined,
  type: RigType,
  serial: string | null | undefined,
): Promise<string | null> {
  const found = await findDevice(name, type, serial);
  if (found) return found;
  const key = await serialFingerprint(serial);
  if (key && readKeys(CLAIMED_KEY).has(key)) return matchDevice(name, type, serial);
  return null;
}

/** "Yes, it's mine": puts the rig on the profile and stops asking about it. */
export async function claimRig(
  name: string | null | undefined,
  type: RigType,
  serial: string,
): Promise<string> {
  const deviceId = await matchDevice(name, type, serial);
  const key = await serialFingerprint(serial);
  if (key) {
    ignoredThisSession.delete(key);
    const ignored = readKeys(IGNORED_KEY);
    if (ignored.delete(key)) writeKeys(IGNORED_KEY, ignored);
    const claimed = readKeys(CLAIMED_KEY);
    claimed.add(key);
    writeKeys(CLAIMED_KEY, claimed);
  }
  return deviceId;
}

export async function listDevices(): Promise<DeviceSlot[]> {
  const sb = await getSupabase();
  const { data } = await sb.auth.getUser();
  if (!data.user) return [];

  const withStats = await sb
    .from("devices")
    .select(COLUMNS)
    .eq("user_id", data.user.id)
    .order("created_at", { ascending: true });

  // Typed loose on purpose: the fallback select has a different row shape, and
  // the two are reconciled by DeviceRow below.
  let rows: unknown = withStats.data;

  // The embed needs PostgREST to have the devices -> device_stats foreign key
  // in its schema cache. A stale cache fails the whole query, which would take
  // the profile screen down with it, so fall back to the rigs without numbers.
  if (withStats.error) {
    const plain = await sb
      .from("devices")
      .select(BASE_COLUMNS)
      .eq("user_id", data.user.id)
      .order("created_at", { ascending: true });
    if (plain.error) throw plain.error;
    rows = plain.data;
  }

  return ((rows ?? []) as DeviceRow[]).map((r) => {
    const st = statsOf(r);
    return {
      id: r.id,
      deviceType: r.device_type,
      nickname: r.nickname,
      shareCode: r.share_code,
      profilesUpdatedAt: r.profiles_updated_at,
      createdAt: r.created_at,
      totalCycles: Number(st?.total_cycles) || 0,
      totalSeconds: Number(st?.total_seconds) || 0,
    };
  });
}

/** The label friends see. Separate from the rig's own name, which stays local. */
export async function renameSlot(deviceId: string, nickname: string): Promise<void> {
  const sb = await getSupabase();
  const trimmed = nickname.trim().slice(0, 40);
  const { error } = await sb
    .from("devices")
    .update({ nickname: trimmed || null })
    .eq("id", deviceId);
  if (error) throw error;
}

/**
 * Deletes the slot outright. device_stats and stat_snapshots are both declared
 * `on delete cascade`, so the rig's numbers and its daily history go with it —
 * there is nothing left to clean up afterwards, and nothing to undo it with.
 */
export async function removeSlot(deviceId: string): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.from("devices").delete().eq("id", deviceId);
  if (error) throw error;
  // A removed rig has to be asked about again, not quietly re-added.
  clearClaimedRigs();
}

/**
 * "My device was reset." Clears the stored counters and snapshots so the next
 * sync starts fresh. Without this a factory reset freezes a user's stats
 * forever, because the monotonic guard rejects every lower number that follows.
 */
export async function resetDeviceBaseline(deviceId: string): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("reset_device_baseline", { p_device_id: deviceId });
  if (error) throw error;
}

/**
 * "Fix stats." Overwrites the slot's stored counters with what the connected rig
 * reports, up or down, and keeps the daily history that weekly and monthly are
 * measured from (see part24-repair-stats.sql). Unlike resetDeviceBaseline this
 * loses nothing.
 */
export async function repairDeviceStats(
  deviceId: string,
  stats: {
    totalCycles: number;
    mostInDay: number;
    chargeCycles: number;
    totalSeconds: number;
    favTemp: number | null;
    favProfile: number | null;
    favHold: number | null;
  },
): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("repair_device_stats", {
    p_device_id: deviceId,
    p_total_cycles: stats.totalCycles,
    p_most_in_day: stats.mostInDay,
    p_charge_cycles: stats.chargeCycles,
    p_total_seconds: stats.totalSeconds,
    p_fav_temp: stats.favTemp,
    p_fav_profile: stats.favProfile,
    p_fav_hold: stats.favHold,
  });
  if (error) throw error;
}
