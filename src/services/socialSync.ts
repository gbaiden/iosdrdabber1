import { HEAT_MODES } from "./bluetooth";
import type { DeviceState } from "./bluetooth";
import { encodeProfiles } from "./profileCodec";
import type { CurvePoint } from "./profileCodec";
import { getSupabase } from "./supabase";
import { clearClaimedRigs, ownedDevice, repairDeviceStats, type RigType } from "./socialDevices";
import { clearProfileNameCache } from "./socialProfileNames";

/**
 * Pushes device stats and profiles up, so the leaderboard has numbers and
 * friends have something to look at.
 *
 * Two guards, and both matter. A dirty check: if nothing has actually changed
 * since the last upload, this does nothing at all. And a five minute floor
 * between uploads. Without them an idle app with the screen open would push
 * 288 times a day to say nothing happened, which at a hundred daily users is
 * about a gigabyte a month of pure noise against a 5GB free tier.
 */

// Keyed per rig type, NOT globally. With one shared key, syncing a Switch 2
// and then connecting a Go meant the Go hit the five minute floor left behind
// by the Switch 2 and silently never published — so someone with both rigs
// only ever had one of them on the leaderboard.
const LAST_SYNC_KEY = "switch2_social_last_sync";
const LAST_PAYLOAD_KEY = "switch2_social_last_payload";
const MIN_INTERVAL_MS = 5 * 60 * 1000;

const syncKey = (type: string) => `${LAST_SYNC_KEY}_${type}`;
const payloadKey = (type: string) => `${LAST_PAYLOAD_KEY}_${type}`;

/**
 * All five profiles as one opaque string, the same format ProfileShare
 * produces. The server never parses it; friends decode it client-side.
 */
export function buildShareCode(state: DeviceState): string {
  const profiles: (
    | { temperature: number; holdTime: number; modeIdx: number; customCurve?: CurvePoint[] }
    | null
  )[] = [];

  for (let i = 1; i <= 5; i++) {
    const temperature = state.profileTemps[i];
    if (temperature === undefined) {
      profiles.push(null);
      continue;
    }
    const modeHex = state.profileModes[i] ?? 0xa1;
    const modeIdx = Math.max(
      0,
      HEAT_MODES.indexOf(modeHex as (typeof HEAT_MODES)[number]),
    );
    profiles.push({
      temperature,
      holdTime: state.profileHoldTimes[i] ?? 30,
      modeIdx,
      customCurve: modeIdx === 5 ? state.profileCustomCurves?.[i] : undefined,
    });
  }

  return encodeProfiles(profiles);
}

function readLastPayload(type: string): string | null {
  try { return localStorage.getItem(payloadKey(type)); } catch { return null; }
}

/** Session count and total time from the last uploaded payload, 0 if there isn't one. */
function lastCounters(last: string | null): { cycles: number; secs: number } {
  if (!last) return { cycles: 0, secs: 0 };
  try {
    const p = JSON.parse(last);
    return { cycles: Number(p.cycles) || 0, secs: Number(p.secs) || 0 };
  } catch { return { cycles: 0, secs: 0 }; }
}

function readLastSync(type: string): number {
  try { return Number(localStorage.getItem(syncKey(type))) || 0; } catch { return 0; }
}

export interface SyncResult {
  synced: boolean;
  /** not-yours: the rig isn't on this account (the app asks "is this your rig?"). */
  reason?: "unchanged" | "too-soon" | "not-ready" | "rig-changed" | "not-yours";
  deviceId?: string;
}

/** Reports whether the connection a sync started on is still the live one. */
export type StillCurrent = () => boolean;

/**
 * The rig's identity, read ONLY from this connection.
 *
 * The c3 serial lands before the a3 burst, so five a3s on this connection with
 * no serial means a rig whose firmware never sends one. Only then is the name
 * alone good enough. Anything earlier is "not ready", never "use the saved
 * copy": a saved copy belongs to whichever rig of this type was here last.
 */
function linkIdentity(state: DeviceState): { serial: string; name: string | null } | null {
  if (!state.connected || !state.deviceType) return null;
  if (state.linkA3 < 5) return null;
  const serial = state.linkSerial;
  const name = state.linkName;
  // The serial IS the rig's identity. A name-only match cannot claim a slot that already has a
  // serial, so syncing before c3 lands would create a duplicate slot for a rig we already know.
  if (!serial) return null;
  return { serial, name };
}

/** Both counters, from this connection. Either one alone is a half-read. */
function fullStats(state: DeviceState) {
  const s = state.stats;
  if (!s || !(s.totalHeatingCycles > 0) || !(s.totalTimeSeconds > 0)) return null;
  return s;
}

export async function syncDevice(
  state: DeviceState,
  opts: { force?: boolean; stillCurrent?: StillCurrent } = {},
): Promise<SyncResult> {
  const id = linkIdentity(state);
  if (!id) return { synced: false, reason: "not-ready" };

  // The BLE stack is still settling for a few seconds after connect.
  if (state.postConnectSyncing) return { synced: false, reason: "not-ready" };

  // Curve echoes (aa/ab) come in the same burst as a3/a5/a7 but can land
  // later, so a3 alone is not proof the picture is complete. Publishing early
  // ships a Custom profile with no curve in it, which renders as an empty
  // graph on a friend's screen. Waiting costs nothing: the effect re-runs when
  // the curves arrive, and the dirty check keeps it to a single write.
  for (let i = 1; i <= 5; i++) {
    const isCustom = state.profileModes[i] === 0xf1;
    const curve = state.profileCustomCurves?.[i];
    if (isCustom && (!curve || curve.length === 0)) {
      return { synced: false, reason: "not-ready" };
    }
  }

  const shareCode = buildShareCode(state);
  // Null until this connection has delivered BOTH counters. Stats are wiped
  // at the start of every connection, so whatever is here came from this rig.
  const s = fullStats(state);

  const payload = JSON.stringify({
    shareCode,
    type: state.deviceType,
    statsReady: Boolean(s),
    cycles: s?.totalHeatingCycles ?? 0,
    day: s?.mostCyclesInADay ?? 0,
    charge: s?.totalChargeCycles ?? 0,
    secs: s?.totalTimeSeconds ?? 0,
    favTemp: s?.favoriteTempF ?? null,
    favProfile: s?.favoriteHeatingProfile ?? null,
    favHold: s?.favoriteHoldTime ?? null,
  });

  // A manual press skips the dirty check and the rate limit. Both exist to stop
  // the background loop chattering; someone who deliberately pressed Update
  // wants it to happen now, and a button that silently does nothing because of
  // an invisible timer is worse than no button.
  const rig = state.deviceType as RigType;
  if (!opts.force) {
    const last = readLastPayload(rig);
    if (payload === last) return { synced: false, reason: "unchanged" };
    // Profiles can go up before the stats packets land. When the stats then
    // arrive, send them straight away instead of sitting out the floor.
    const statsJustArrived = Boolean(s) && last !== null && last.includes('"statsReady":false');
    // A finished session is a real change, not chatter: the rig sends new
    // totals right after heat ends, and plenty of people turn it off within
    // five minutes, which used to leave that session off the leaderboard
    // until some later connect. The session count and the total time arrive
    // as two separate packets, so either one going up counts; otherwise the
    // time would sit out the floor behind the count. Two writes a session.
    const prev = lastCounters(last);
    const newSession = Boolean(s) && (s!.totalHeatingCycles > prev.cycles || s!.totalTimeSeconds > prev.secs);
    if (!statsJustArrived && !newSession && Date.now() - readLastSync(rig) < MIN_INTERVAL_MS) {
      return { synced: false, reason: "too-soon" };
    }
  }

  const current = opts.stillCurrent ?? (() => true);

  const sb = await getSupabase();
  const { data: auth } = await sb.auth.getSession();
  if (!auth.session) return { synced: false, reason: "not-ready" };

  // Only rigs on the account. A rig that isn't gets asked about, never added
  // here: that is how a friend's rig used to land on someone's profile.
  const deviceId = await ownedDevice(id.name, rig, id.serial);
  if (!deviceId) return { synced: false, reason: "not-yours" };

  // Every await is a chance for the rig to have been swapped. Writing this
  // connection's numbers after that would land them on the right slot, but
  // checking costs nothing and keeps the rule simple: one connection, one rig.
  if (!current()) return { synced: false, reason: "rig-changed" };

  // Lower counters are clamped by a trigger, not rejected, so a second rig or
  // a factory reset can't drag someone's numbers backwards.
  if (s) {
    const { error } = await sb.from("device_stats").upsert(
      {
        device_id: deviceId,
        total_cycles: s.totalHeatingCycles,
        most_in_day: s.mostCyclesInADay ?? 0,
        charge_cycles: s.totalChargeCycles ?? 0,
        total_seconds: s.totalTimeSeconds,
        fav_temp: s.favoriteTempF ?? null,
        fav_profile: s.favoriteHeatingProfile ?? null,
        fav_hold: s.favoriteHoldTime ?? null,
      },
      { onConflict: "device_id" },
    );
    if (error) throw error;
  }

  if (!current()) return { synced: false, reason: "rig-changed" };

  const { error: devError } = await sb
    .from("devices")
    .update({ share_code: shareCode, profiles_updated_at: new Date().toISOString() })
    .eq("id", deviceId);
  if (devError) throw devError;

  try {
    localStorage.setItem(payloadKey(rig), payload);
    localStorage.setItem(syncKey(rig), String(Date.now()));
  } catch { /* private mode: it will just sync again next time */ }

  return { synced: true, deviceId };
}

/**
 * "Fix stats" for one slot. Overwrites that slot's stored counters with what
 * the connected rig reports, keeping the daily history.
 *
 * Refuses unless the connected rig IS that slot. Otherwise pressing Fix on
 * your Go while a Switch 2 is connected would write the Switch 2's numbers
 * onto the Go, which is the very bug this exists to undo.
 *
 * Throws a plain Error with a readable message so the button can show it.
 */
export async function repairStats(
  state: DeviceState,
  slotId: string,
  stillCurrent: StillCurrent,
): Promise<void> {
  if (!state.connected || !state.deviceType) {
    throw new Error("Connect this rig first.");
  }
  const id = linkIdentity(state);
  const s = fullStats(state);
  if (!id || !s) {
    throw new Error("The rig hasn't finished sending its stats. Give it a few seconds and try again.");
  }

  const deviceId = await ownedDevice(id.name, state.deviceType as RigType, id.serial);
  if (deviceId !== slotId) {
    throw new Error("That isn't the rig you're connected to. Connect it, then press Fix stats on it.");
  }
  if (!stillCurrent()) {
    throw new Error("The rig disconnected. Reconnect it and try again.");
  }

  await repairDeviceStats(deviceId, {
    totalCycles: s.totalHeatingCycles,
    mostInDay: s.mostCyclesInADay ?? 0,
    chargeCycles: s.totalChargeCycles ?? 0,
    totalSeconds: s.totalTimeSeconds,
    favTemp: s.favoriteTempF ?? null,
    favProfile: s.favoriteHeatingProfile ?? null,
    favHold: s.favoriteHoldTime ?? null,
  });
}

/**
 * Called on sign out, on delete, and when a rig is removed or reset, so the
 * next account (or the next slot) starts clean. Takes the local copies of
 * profile names with it, since those remember which slot they belong to.
 */
export function clearSyncState(): void {
  try {
    for (const type of ["switch2", "switchgo"]) {
      localStorage.removeItem(payloadKey(type));
      localStorage.removeItem(syncKey(type));
    }
  } catch { /* nothing to do */ }
  clearProfileNameCache();
  clearClaimedRigs();
}
