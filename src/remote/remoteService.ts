/**
 * The network half of remote control: API keys, the activity log, publishing
 * the rig's state, and listening for commands. Lazy chunk, like the rest of
 * Social, so nobody downloads it until they turn remote control on.
 *
 * The other half, deciding whether a command is allowed and running it, is
 * executor.ts. This file never touches the rig.
 */
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabase } from "../services/supabase";
import { REMOTE_EVENT } from "./enabled";

/** Tell the remote-control hook to re-check whether Cloud has anything to do. */
const keysChanged = () => window.dispatchEvent(new Event(REMOTE_EVENT));

export type Scope = "read" | "settings" | "fire";

export interface RemoteKey {
  id: string;
  name: string;
  key_hint: string;
  scope: Scope;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface RemoteCommand {
  id: string;
  key_name: string | null;
  action: string;
  args: Record<string, unknown>;
  status: "pending" | "running" | "done" | "failed" | "expired";
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

/** The endpoint people point their scripts at. */
export function apiBase(): string {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "";
  return url.replace(/\/$/, "") + "/functions/v1/rig-api";
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** skr_ + 32 random characters, about 187 bits. */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return "skr_" + s;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Makes a key and returns it in full. This is the only time it exists in
 *  the clear; the database keeps a hash. */
export async function createKey(name: string, scope: Scope): Promise<{ id: string; key: string }> {
  const sb = await getSupabase();
  const key = newKey();
  const { data, error } = await sb.rpc("remote_create_key", {
    p_name: name.trim(),
    p_scope: scope,
    p_hash: await sha256Hex(key),
    p_hint: key.slice(-4),
  });
  if (error) throw error;
  keysChanged();
  return { id: data as string, key };
}

/**
 * Whether this account can make API keys (part35: a Buy Me a Coffee unlock,
 * or given in the admin panel). Before part35 is run there's no gate at all,
 * so a missing table counts as yes.
 */
export async function hasApiAccess(): Promise<boolean> {
  const sb = await getSupabase();
  // getSession reads the stored session; getUser is a round trip to auth.
  const { data: s } = await sb.auth.getSession();
  const uid = s.session?.user.id;
  if (!uid) return false;
  const { data, error } = await sb.from("api_access").select("user_id").eq("user_id", uid).maybeSingle();
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return true;
    throw error;
  }
  return !!data;
}

/** The friend code people type into the Extra's question. */
export async function myFriendCode(): Promise<string> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("my_friend_code");
  if (error) throw error;
  return String(data ?? "");
}

export async function listKeys(): Promise<RemoteKey[]> {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from("remote_api_keys")
    .select("id, name, key_hint, scope, created_at, last_used_at, revoked_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as RemoteKey[];
}

export async function revokeKey(id: string): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("remote_revoke_key", { p_id: id });
  if (error) throw error;
  keysChanged();
}

/**
 * Whether this account has any live API key. With none, nothing can send a
 * command or read the state through the cloud, so the app does no cloud work
 * at all, even with the Cloud switch on.
 */
export async function hasLiveKey(): Promise<boolean> {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from("remote_api_keys")
    .select("id")
    .is("revoked_at", null)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function listActivity(limit = 50): Promise<RemoteCommand[]> {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from("remote_commands")
    .select("id, key_name, action, args, status, error, created_at, finished_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as RemoteCommand[];
}

export async function publishState(enabled: boolean, state: unknown): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("remote_publish_state", { p_enabled: enabled, p_state: state ?? {} });
  if (error) throw error;
}

/** This account's Realtime broadcast channel token (part38). Readers get the
 *  same token from remote_channel(key); the app broadcasts state on it. */
export async function myChannel(): Promise<string> {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc("my_channel");
  if (error) throw error;
  return String(data ?? "");
}

type Handler = (cmd: RemoteCommand) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;

/**
 * Listens for this account's new commands and runs each one once.
 *
 * Realtime is the only path while it's connected; an idle listener is one
 * quiet websocket. The table is swept only while the channel is down (a
 * webview waking up, a flaky connection), and once right after it comes back
 * to catch anything sent in the gap. remote_claim is atomic and only hands a
 * command over once, and only while it's under 6 seconds old, so the two
 * paths can't run the same command twice or run something stale.
 */
export async function listen(userId: string, run: Handler): Promise<() => void> {
  const sb = await getSupabase();
  const seen = new Set<string>();
  let stopped = false;
  let live = false;
  let timer: number | null = null;

  const take = async (id: string) => {
    if (stopped || seen.has(id)) return;
    seen.add(id);
    if (seen.size > 500) seen.clear();
    const { data, error } = await sb.rpc("remote_claim", { p_id: id });
    const row = (Array.isArray(data) ? data[0] : data) as RemoteCommand | null;
    if (error || !row?.id) return; // someone else had it, or it went stale
    let out: Awaited<ReturnType<Handler>>;
    try {
      out = await run(row);
    } catch (e) {
      out = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    await sb.rpc("remote_finish", {
      p_id: row.id,
      p_ok: out.ok,
      p_result: out.ok ? out.result ?? null : null,
      p_error: out.ok ? null : out.error,
    });
  };

  const sweep = async () => {
    if (stopped) return;
    const since = new Date(Date.now() - 6000).toISOString();
    const { data } = await sb
      .from("remote_commands")
      .select("id")
      .eq("status", "pending")
      .gt("created_at", since)
      .order("created_at", { ascending: true })
      .limit(10);
    for (const r of (data ?? []) as { id: string }[]) await take(r.id);
  };

  const fallback = (on: boolean) => {
    if (on && timer === null && !stopped) timer = window.setInterval(() => { void sweep(); }, SWEEP_MS);
    if (!on && timer !== null) { clearInterval(timer); timer = null; }
  };

  const channel: RealtimeChannel = sb
    .channel(`remote-${userId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "remote_commands", filter: `user_id=eq.${userId}` },
      (payload) => { void take((payload.new as { id: string }).id); },
    )
    .subscribe((status) => {
      if (stopped) return;
      if (status === "SUBSCRIBED") {
        fallback(false);
        if (!live) void sweep(); // anything sent while we were down
        live = true;
      } else {
        live = false;
        fallback(true);
      }
    });

  // Until the first SUBSCRIBED lands, sweep so an early command isn't lost.
  fallback(true);

  return () => {
    stopped = true;
    fallback(false);
    void sb.removeChannel(channel);
  };
}

/** How often the table is swept while Realtime is down. */
const SWEEP_MS = 5000;

/** The daily cloud call cap (part34). Shown next to usage in the Advanced tab. */
export const DAILY_CALL_LIMIT = 500;

/**
 * Today's metered cloud call count for this account (part34 `remote_usage`):
 * commands and GET /v1/state. Reads through `remote_read_state` aren't metered.
 * Returns 0 if the table isn't there yet or nothing has been counted today.
 */
export async function remoteUsageToday(): Promise<number> {
  const sb = await getSupabase();
  const { data: s } = await sb.auth.getSession();
  const uid = s.session?.user.id;
  if (!uid) return 0;
  const today = new Date().toISOString().slice(0, 10); // UTC date, matches remote_usage.day
  const { data, error } = await sb
    .from("remote_usage")
    .select("calls")
    .eq("user_id", uid)
    .eq("day", today)
    .maybeSingle();
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return 0;
    throw error;
  }
  return (data?.calls as number | undefined) ?? 0;
}

export {
  readRemoteEnabled, writeRemoteEnabled,
  readCloudEnabled, writeCloudEnabled,
  readLocalEnabled, writeLocalEnabled,
  REMOTE_EVENT,
} from "./enabled";
