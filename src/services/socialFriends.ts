import { getSupabase } from "./supabase";

/**
 * Friends.
 *
 * Adding someone is possible only with their friend code, handed over out of
 * band. There is no search, no suggestions, and no way to act on a name seen
 * on the leaderboard — friend_code is not a readable column, and every write
 * to friendships goes through an RPC rather than the table.
 */

export type FriendStatus = "pending" | "accepted";
export type FriendDirection = "incoming" | "outgoing";

export interface Friend {
  id: string;
  name: string;
  status: FriendStatus;
  direction: FriendDirection;
}

interface FriendRow {
  other_id: string;
  name: string;
  status: FriendStatus;
  direction: FriendDirection;
}

export interface FriendLists {
  friends: Friend[];
  incoming: Friend[];
  outgoing: Friend[];
}

export async function listFriends(): Promise<FriendLists> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("list_friends");
  if (error) throw error;

  const rows = (data as FriendRow[] | null) ?? [];
  const all: Friend[] = rows.map((r) => ({
    id: r.other_id,
    name: r.name,
    status: r.status,
    direction: r.direction,
  }));

  return {
    friends: all.filter((f) => f.status === "accepted" && f.direction === "outgoing"),
    incoming: all.filter((f) => f.status === "pending" && f.direction === "incoming"),
    outgoing: all.filter((f) => f.status === "pending" && f.direction === "outgoing"),
  };
}

/**
 * Sends a request by code. If they already requested you, this accepts
 * instead of creating a second pending row — two people trading codes and
 * both entering them should end up friends, not deadlocked.
 */
export async function requestFriend(code: string): Promise<string> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("request_friend", { p_code: code.trim() });
  if (error) throw error;
  const rows = data as { friend_id: string; name: string }[] | null;
  return rows?.[0]?.name ?? "Added";
}

export async function acceptFriend(requesterId: string): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("accept_friend", { p_requester: requesterId });
  if (error) throw error;
}

/** Also used to decline a request and to cancel one you sent. */
export async function unfriend(otherId: string): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("unfriend", { p_other: otherId });
  if (error) throw error;
}
