import { getSupabase } from "./supabase";

/**
 * Leaderboards.
 *
 * Lifetime reads the raw device counters. Weekly and monthly read the delta
 * against the newest daily snapshot at or before the cutoff, which is what
 * keeps a used rig's inherited odometer off those two boards — buying
 * second-hand hardware with a high count should not win anything.
 */

export type BoardWindow = "lifetime" | "weekly" | "monthly";
export type BoardScope = "global" | "friends";

/**
 * How recently someone's numbers were last synced. A bucket, never a time:
 * the board is public and an exact time would show when they last used it.
 */
export type Freshness = "fresh" | "aging" | "stale";

export const FRESHNESS_LABELS: Record<Freshness, string> = {
  fresh: "Synced in the last week",
  aging: "Last synced 1 to 4 weeks ago",
  stale: "Not synced in 30+ days",
};

export interface BoardEntry {
  userId: string;
  name: string;
  cycles: number;
  seconds: number;
  isMe: boolean;
  rank: number;
  /** Every rig they own, so "2x Switch 2" is visible rather than implied. */
  deviceTypes: string[];
  /** Per-rig split. Ranking uses the combined total; this is the breakdown. */
  devices: RigStat[];
  /** Null until part25 is applied; the row then simply shows no dot. */
  freshness: Freshness | null;
}

export interface RigStat {
  type: string;
  label: string;
  cycles: number;
  seconds: number;
}

interface BoardRow {
  user_id: string;
  name: string;
  cycles: number;
  seconds: number;
  is_me: boolean;
  device_types: string[] | null;
  devices: { type: string; cycles: number; seconds: number }[] | null;
  freshness?: string | null;
}

export const WINDOW_LABELS: Record<BoardWindow, string> = {
  lifetime: "All time",
  weekly: "This week",
  monthly: "This month",
};

export async function getLeaderboard(
  window: BoardWindow = "lifetime",
  scope: BoardScope = "global",
  limit = 100,
): Promise<BoardEntry[]> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("get_leaderboard", {
    p_window: window,
    p_scope: scope,
    p_limit: limit,
  });
  if (error) throw error;

  const rows = (data as BoardRow[] | null) ?? [];
  // Rank is assigned here rather than in SQL because the ordering is already
  // fixed by the query, and doing it client-side keeps ties simple to change.
  return rows.map((r, i) => ({
    userId: r.user_id,
    name: r.name,
    cycles: Number(r.cycles) || 0,
    seconds: Number(r.seconds) || 0,
    isMe: Boolean(r.is_me),
    rank: i + 1,
    deviceTypes: r.device_types ?? [],
    devices: (r.devices ?? []).map((d) => ({
      type: d.type,
      label: d.type === "switchgo" ? "Switch Go" : "Switch 2",
      cycles: Number(d.cycles) || 0,
      seconds: Number(d.seconds) || 0,
    })),
    freshness:
      r.freshness === "fresh" || r.freshness === "aging" || r.freshness === "stale"
        ? r.freshness
        : null,
  }));
}

/**
 * ["switch2","switch2","switchgo"] becomes "2\u00d7 Switch 2 \u00b7 Switch Go".
 * Counts are spelled out because owning two rigs changes what a combined
 * total means, and that should be visible rather than inferred.
 */
export function formatRigs(types: string[]): string | null {
  if (!types || types.length === 0) return null;

  const counts = new Map<string, number>();
  for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);

  const parts: string[] = [];
  for (const key of ["switch2", "switchgo"]) {
    const n = counts.get(key);
    if (!n) continue;
    const label = key === "switchgo" ? "Switch Go" : "Switch 2";
    parts.push(n > 1 ? `${n}\u00d7 ${label}` : label);
  }
  return parts.join(" \u00b7 ") || null;
}

/** 4210 -> "1h 10m". Total heat time, not session length. */
export function formatSeconds(total: number): string {
  if (total <= 0) return "0m";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${total}s`;
}
