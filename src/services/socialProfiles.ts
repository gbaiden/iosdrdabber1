import { getSupabase } from "./supabase";
import { decodeProfiles, type DecodedProfile } from "./profileCodec";
import type { RigType } from "./socialDevices";
import { toProfileNames, type ProfileNames } from "../profileNames";

/**
 * Friends' device profiles.
 *
 * The share code is one opaque string covering all five profiles. The server
 * stores and returns it without ever parsing it; decoding happens here, using
 * the same codec that produced it.
 */

export interface FriendDevice {
  ownerId: string;
  ownerName: string;
  deviceId: string;
  deviceType: RigType;
  nickname: string | null;
  updatedAt: string | null;
  totalCycles: number;
  totalSeconds: number;
  profiles: DecodedProfile[];
  /**
   * What they called each profile. null when they have named none, or keep
   * the names to themselves: the server blanks the whole column then.
   */
  profileNames: ProfileNames | null;
  /** Set when the code failed to decode, e.g. written by an older version. */
  decodeError?: string;
}

interface Row {
  owner_id: string;
  owner_name: string;
  device_id: string;
  device_type: RigType;
  nickname: string | null;
  share_code: string;
  updated_at: string | null;
  total_cycles: number | null;
  total_seconds: number | null;
  /** Five entries, profile 1 first. Absent from a server before part 21. */
  profile_names?: (string | null)[] | null;
}

export async function listFriendDevices(): Promise<FriendDevice[]> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("list_friend_devices");
  if (error) throw error;

  return ((data as Row[] | null) ?? []).map((r) => {
    const base = {
      ownerId: r.owner_id,
      ownerName: r.owner_name,
      deviceId: r.device_id,
      deviceType: r.device_type,
      nickname: r.nickname,
      updatedAt: r.updated_at,
      totalCycles: Number(r.total_cycles) || 0,
      totalSeconds: Number(r.total_seconds) || 0,
      profileNames: r.profile_names ? toProfileNames(r.profile_names) : null,
    };
    try {
      // One bad code shouldn't blank the whole screen, so decoding failures
      // are carried on the row rather than thrown.
      return { ...base, profiles: decodeProfiles(r.share_code) };
    } catch (e) {
      return {
        ...base,
        profiles: [],
        decodeError: e instanceof Error ? e.message : "Unreadable code",
      };
    }
  });
}

/** "updated 2h ago" for a timestamp, or null when there isn't one. */
export function timeAgo(iso: string | null): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;

  const mins = Math.floor((Date.now() - then) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days}d ago` : "a while ago";
}

export const RIG_LABEL: Record<RigType, string> = {
  switch2: "Switch 2",
  switchgo: "Switch Go",
};
