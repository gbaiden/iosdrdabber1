// rig-api: the remote control API for Skrunk's Dr Dabber Switch Controller.
//
// A caller with an API key (made in the app, Social > Profile > Advanced)
// can read their rig's live state and send it the same commands the app's
// buttons send. This function never talks to a rig. It drops the command in
// public.remote_commands, the owner's app picks it up over Realtime, runs it
// through the same code and limits as the buttons, and writes the result
// back, which this function then returns.
//
//   GET  /v1/state            live state, or online:false
//   POST /v1/command          {"action": "...", "args": {...}}
//   GET  /v1/commands/{id}    a command you sent earlier
//   GET  /v1/openapi.json     machine readable description (no key needed)
//
// Auth: "Authorization: Bearer skr_..." (or "X-API-Key: skr_..."). Only a
// SHA-256 of each key is stored, so it's looked up by hash.
//
// Deploy with JWT verification OFF, since callers send an API key, not a
// Supabase login:  supabase functions deploy rig-api --no-verify-jwt
// (supabase/config.toml also sets verify_jwt = false for it).

export const ACTIONS: Record<string, { scope: "read" | "settings" | "fire"; doc: string }> = {
  start:            { scope: "fire",     doc: "Start heating the active profile. No-op if already heating." },
  add_time:         { scope: "fire",     doc: "Add 10 seconds to the running session, within the rig's limits." },
  stop:             { scope: "settings", doc: "Stop heating. Allowed with a settings key, so anything that can change settings can also turn the rig off." },
  set_profile:      { scope: "settings", doc: "args: {profile: 1-5}" },
  set_temperature:  { scope: "settings", doc: "args: {temp: 300-650 (°F), profile?: 1-5}. Refused mid-session or on Custom, like the +/- buttons." },
  set_mode:         { scope: "settings", doc: "args: {mode: steady|ascent|descent|valley|hill|custom, profile?: 1-5}" },
  set_hold_time:    { scope: "settings", doc: "args: {seconds: 15-90, profile?: 1-5}" },
  set_curve:        { scope: "settings", doc: "args: {points: [{temp, time}] 2-6 points, profile?: 1-5}. Same limits as the curve editor." },
  set_light_mode:   { scope: "settings", doc: "args: {mode: light mode name or number}" },
  set_brightness:   { scope: "settings", doc: "args: {value: 0-100}" },
  set_haptic:       { scope: "settings", doc: "args: {enabled: boolean}" },
  set_auto_off:     { scope: "settings", doc: "args: {minutes: 0-60}" },
  set_stealth:      { scope: "settings", doc: "args: {enabled: boolean}. Advanced Stealth." },
};

const SCOPE_RANK = { read: 0, settings: 1, fire: 2 } as const;

// Limits. The app checks every command again against the same rules as the
// buttons; these just stop a runaway script before it gets that far.
const PER_MINUTE = 30;          // commands per key per minute
const PER_DAY = 500;            // all API calls per account per day (UTC); part34
const FIRE_COOLDOWN_MS = 5000;  // between start commands, per account
const STATE_FRESH_MS = 45000;   // app heartbeats every 20s while someone is reading; matches part37
const WAKE_WAIT_MS = 3000;      // after waking the app, how long GET /v1/state waits for fresh state
const CLAIM_WAIT_MS = 6000;     // matches remote_claim's 6 second window
const RUN_WAIT_MS = 20000;      // once claimed, how long to wait for the result

// --------------------------------------------------------------- database

export interface Db {
  keyByHash(hash: string): Promise<KeyRow | null>;
  touchKey(id: string): Promise<void>;
  countSince(keyId: string, sinceIso: string): Promise<number>;
  lastStart(userId: string): Promise<string | null>;
  state(userId: string): Promise<StateRow | null>;
  insertCommand(row: { user_id: string; key_id: string; key_name: string; action: string; args: unknown }): Promise<CommandRow>;
  command(id: string, userId: string): Promise<CommandRow | null>;
  expire(id: string): Promise<void>;
  /** Counts this call against the account's day and returns the new total. */
  countCall(userId: string): Promise<number>;
  /** Asks the account's open app to start publishing its state (part41). */
  wake(userId: string): Promise<void>;
  /** Whether the account or the caller's IP is blocked in the admin panel (part42). */
  blocked(userId: string, ip: string | null): Promise<boolean>;
}
export interface KeyRow { id: string; user_id: string; name: string; scope: "read" | "settings" | "fire"; revoked_at: string | null; last_used_at?: string | null }
export interface StateRow { enabled: boolean; state: Record<string, unknown>; updated_at: string }
export interface CommandRow {
  id: string; action: string; args: unknown; status: string;
  result: unknown; error: string | null; created_at: string; finished_at: string | null;
}

/** PostgREST over fetch with the service role key. No supabase-js needed. */
export function restDb(url: string, serviceKey: string): Db {
  const base = url.replace(/\/$/, "") + "/rest/v1/";
  const h = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
  const get = async (path: string) => {
    const r = await fetch(base + path, { headers: h });
    if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
    return r.json();
  };
  const patch = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "PATCH", headers: h, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
  };
  const cmdCols = "id,action,args,status,result,error,created_at,finished_at";
  return {
    async keyByHash(hash) {
      const rows = await get(`remote_api_keys?select=id,user_id,name,scope,revoked_at,last_used_at&key_hash=eq.${hash}`);
      return rows[0] ?? null;
    },
    async touchKey(id) { await patch(`remote_api_keys?id=eq.${id}`, { last_used_at: new Date().toISOString() }); },
    async countSince(keyId, since) {
      const r = await fetch(base + `remote_commands?select=id&key_id=eq.${keyId}&created_at=gt.${encodeURIComponent(since)}`,
        { method: "HEAD", headers: { ...h, Prefer: "count=exact" } });
      const range = r.headers.get("content-range") ?? "*/0";
      return Number(range.split("/")[1]) || 0;
    },
    async lastStart(userId) {
      const rows = await get(`remote_commands?select=created_at&user_id=eq.${userId}&action=eq.start&status=in.(pending,running,done)&order=created_at.desc&limit=1`);
      return rows[0]?.created_at ?? null;
    },
    async state(userId) {
      const rows = await get(`remote_state?select=enabled,state,updated_at&user_id=eq.${userId}`);
      return rows[0] ?? null;
    },
    async insertCommand(row) {
      const r = await fetch(base + "remote_commands?select=" + cmdCols, {
        method: "POST", headers: { ...h, Prefer: "return=representation" }, body: JSON.stringify(row),
      });
      if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
      return (await r.json())[0];
    },
    async command(id, userId) {
      const rows = await get(`remote_commands?select=${cmdCols}&id=eq.${id}&user_id=eq.${userId}`);
      return rows[0] ?? null;
    },
    async expire(id) {
      await patch(`remote_commands?id=eq.${id}&status=eq.pending`, { status: "expired", finished_at: new Date().toISOString() });
    },
    async countCall(userId) {
      const r = await fetch(base + "rpc/remote_count_call", { method: "POST", headers: h, body: JSON.stringify({ p_user: userId }) });
      // Before part34 is run the counter doesn't exist; don't block anyone over it.
      if (r.status === 404) return 0;
      if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
      return Number(await r.json()) || 0;
    },
    async blocked(userId, ip) {
      const r = await fetch(base + "rpc/api_is_blocked", { method: "POST", headers: h, body: JSON.stringify({ p_user: userId, p_ip: ip }) });
      // Before part42 is run there's no block list; don't lock everyone out.
      if (r.status === 404) return false;
      if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
      return (await r.json()) === true;
    },
    async wake(userId) {
      // Before part41 there's nothing to wake; the app then publishes anyway.
      await fetch(base + "rpc/remote_wake", { method: "POST", headers: h, body: JSON.stringify({ p_user: userId }) })
        .catch(() => {});
    },
  };
}

// ---------------------------------------------------------------- helpers

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status, headers: { "Content-Type": "application/json", ...CORS, ...extra },
  });
}
const fail = (status: number, code: string, message: string, extra?: Record<string, string>) =>
  json(status, { error: code, message }, extra);

export async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publicCommand(c: CommandRow) {
  return {
    id: c.id, action: c.action, args: c.args, status: c.status,
    result: c.result ?? null, error: c.error ?? null,
    created_at: c.created_at, finished_at: c.finished_at,
  };
}

/** Light shape checks. The app is the real gate; this catches typos early. */
function checkArgs(action: string, a: Record<string, unknown>): string | null {
  const int = (k: string, lo: number, hi: number, optional = false) => {
    const v = a[k];
    if (v === undefined && optional) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) return `${k} must be a whole number from ${lo} to ${hi}`;
    return null;
  };
  const bool = (k: string) => (typeof a[k] === "boolean" ? null : `${k} must be true or false`);
  const prof = () => int("profile", 1, 5, true);
  switch (action) {
    case "start": case "stop": case "add_time": return null;
    case "set_profile": return int("profile", 1, 5);
    case "set_temperature": return int("temp", 300, 650) ?? prof();
    case "set_hold_time": return int("seconds", 15, 90) ?? prof();
    case "set_mode": return (typeof a.mode === "string" || typeof a.mode === "number" ? null : "mode is required") ?? prof();
    case "set_light_mode": return typeof a.mode === "string" || typeof a.mode === "number" ? null : "mode is required";
    case "set_brightness": return int("value", 0, 100);
    case "set_auto_off": return int("minutes", 0, 60);
    case "set_haptic": case "set_stealth": return bool("enabled");
    case "set_curve": {
      const p = a.points;
      if (!Array.isArray(p) || p.length < 2 || p.length > 6) return "points must be a list of 2 to 6 {temp, time}";
      for (const pt of p) {
        if (typeof pt !== "object" || pt === null) return "each point needs temp and time";
        const { temp, time } = pt as Record<string, unknown>;
        if (typeof temp !== "number" || typeof time !== "number") return "each point needs numeric temp and time";
      }
      return prof();
    }
  }
  return "unknown action";
}

// ------------------------------------------------------------------ handler

export async function handle(req: Request, db: Db): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(req.url);
  // Supabase hands us /rig-api/v1/..., sometimes /functions/v1/rig-api/v1/...
  const path = url.pathname.replace(/^.*?\/rig-api/, "").replace(/\/+$/, "") || "/";

  if (req.method === "GET" && (path === "/v1/openapi.json" || path === "/" || path === "/v1")) {
    // The public address, not the one this request arrived on: behind
    // Supabase's gateway the path has lost its /functions/v1 prefix.
    const project = typeof Deno !== "undefined" ? Deno.env.get("SUPABASE_URL") : null;
    const server = project
      ? project.replace(/\/$/, "") + "/functions/v1/rig-api"
      : url.origin + url.pathname.replace(/\/(v1.*)?$/, "");
    return json(200, openapi(server));
  }

  // ---- key
  const auth = req.headers.get("authorization") ?? "";
  const raw = (auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : req.headers.get("x-api-key") ?? "").trim();
  if (!/^skr_[A-Za-z0-9]{20,64}$/.test(raw)) return fail(401, "no_key", "Send your API key as: Authorization: Bearer skr_...");
  const key = await db.keyByHash(await sha256Hex(raw));
  if (!key || key.revoked_at) return fail(401, "bad_key", "That API key doesn't exist or was deleted.");

  // ---- blocked in the admin panel (account or IP), part42
  const ip = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim() || null;
  if (await db.blocked(key.user_id, ip)) return fail(403, "blocked", "This account or network has been blocked.");
  // "Last used" only needs to be roughly right. An overlay reading every
  // second would otherwise write to the database every second for nothing.
  if (!key.last_used_at || Date.now() - Date.parse(key.last_used_at) > 60000) {
    db.touchKey(key.id).catch(() => {});
  }

  // ---- daily limit, shared by every call this account makes
  const used = await db.countCall(key.user_id);
  if (used > PER_DAY) {
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const wait = Math.ceil((midnight - now.getTime()) / 1000);
    return fail(429, "daily_limit",
      `This account has used its ${PER_DAY} API calls for today. It resets at midnight UTC. ` +
      "For reading the state often, use remote_read_state instead (see the docs); it doesn't count.",
      { "Retry-After": String(wait) });
  }

  // ---- state
  if (req.method === "GET" && path === "/v1/state") {
    const fresh = (r: StateRow | null) => !!r && r.enabled && Date.now() - Date.parse(r.updated_at) < STATE_FRESH_MS;
    let s = await db.state(key.user_id);
    if (!fresh(s)) {
      // The app only publishes while someone is reading. Wake it and give it
      // a moment; if it's closed, this just times out to online:false.
      await db.wake(key.user_id);
      const t0 = Date.now();
      while (!fresh(s) && Date.now() - t0 < WAKE_WAIT_MS) {
        await sleep(500);
        s = await db.state(key.user_id);
      }
    }
    const online = fresh(s);
    return json(200, {
      online,
      remote_enabled: !!s?.enabled,
      updated_at: s?.updated_at ?? null,
      state: online ? s!.state : null,
    });
  }

  // ---- one command
  const m = path.match(/^\/v1\/commands\/([^/]+)$/);
  if (req.method === "GET" && m) {
    if (!UUID.test(m[1])) return fail(404, "not_found", "No command with that id.");
    const c = await db.command(m[1], key.user_id);
    return c ? json(200, publicCommand(c)) : fail(404, "not_found", "No command with that id.");
  }

  // ---- send a command
  if (req.method === "POST" && path === "/v1/command") {
    let body: { action?: unknown; args?: unknown };
    try { body = await req.json(); } catch { return fail(400, "bad_json", "Body must be JSON: {\"action\": \"...\", \"args\": {...}}"); }
    const action = typeof body.action === "string" ? body.action : "";
    const spec = ACTIONS[action];
    if (!spec) return fail(400, "unknown_action", `Unknown action. Try one of: ${Object.keys(ACTIONS).join(", ")}`);
    if (SCOPE_RANK[key.scope] < SCOPE_RANK[spec.scope]) {
      return fail(403, "scope", `This key is "${key.scope}" and ${action} needs a "${spec.scope}" key.`);
    }
    const args = (body.args ?? {}) as Record<string, unknown>;
    if (typeof args !== "object" || Array.isArray(args)) return fail(400, "bad_args", "args must be an object");
    const bad = checkArgs(action, args);
    if (bad) return fail(400, "bad_args", bad);
    if (JSON.stringify(args).length > 2000) return fail(400, "bad_args", "args are too big");

    const n = await db.countSince(key.id, new Date(Date.now() - 60000).toISOString());
    if (n >= PER_MINUTE) return fail(429, "rate_limited", `At most ${PER_MINUTE} commands a minute per key.`, { "Retry-After": "60" });

    if (action === "start") {
      const last = await db.lastStart(key.user_id);
      const wait = last ? FIRE_COOLDOWN_MS - (Date.now() - Date.parse(last)) : 0;
      if (wait > 0) {
        return fail(429, "fire_cooldown", `Wait ${Math.ceil(wait / 1000)}s between start commands.`,
          { "Retry-After": String(Math.ceil(wait / 1000)) });
      }
    }

    // No online pre-check: the app only publishes state while someone reads
    // it, so a stale state doesn't mean it's closed. An app that isn't
    // listening simply never claims the command, and it expires below.
    const cmd = await db.insertCommand({ user_id: key.user_id, key_id: key.id, key_name: key.name, action, args });

    // Wait for the app. Unclaimed after CLAIM_WAIT_MS = it isn't listening;
    // expire it here too so it can't run late.
    const t0 = Date.now();
    let c: CommandRow | null = cmd;
    while (true) {
      await sleep(250);
      c = await db.command(cmd.id, key.user_id);
      if (!c) break;
      if (c.status === "done" || c.status === "failed" || c.status === "expired") break;
      const age = Date.now() - t0;
      if (c.status === "pending" && age > CLAIM_WAIT_MS) {
        await db.expire(cmd.id);
        c = (await db.command(cmd.id, key.user_id)) ?? c;
        if (c.status === "pending") c = { ...c, status: "expired" };
        break;
      }
      if (age > CLAIM_WAIT_MS + RUN_WAIT_MS) break;
    }
    c = c ?? cmd;
    if (c.status === "expired" && !c.error) {
      c = { ...c, error: "The app didn't pick this up. It needs to be open, connected to the rig, with Cloud on." };
    }
    const status = c.status === "done" ? 200 : c.status === "failed" ? 422 : c.status === "running" ? 202 : 504;
    return json(status, publicCommand(c));
  }

  return fail(404, "not_found", "Try GET /v1/state, POST /v1/command, or GET /v1/openapi.json");
}

// ---------------------------------------------------------------- openapi

function openapi(server: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Skrunk's Dr Dabber Switch Controller remote API",
      version: "1",
      description:
        "Control your own Dr Dabber Switch 2 or Switch Go through the app. The app must be open, " +
        "connected to the rig, with remote control turned on (Social > Profile > Advanced). " +
        "Every command runs through the same code and limits as the app's own buttons. " +
        "While the rig is firing, temperature, mode, curve, hold time and profile changes are refused.",
    },
    servers: [{ url: server }],
    components: {
      securitySchemes: { key: { type: "http", scheme: "bearer", description: "skr_... key from the app" } },
    },
    security: [{ key: [] }],
    paths: {
      "/v1/state": { get: { summary: "Live rig state", responses: { "200": { description: "online, updated_at, state" } } } },
      "/v1/command": {
        post: {
          summary: "Send a command and wait for the result",
          requestBody: {
            required: true,
            content: { "application/json": { schema: {
              type: "object", required: ["action"],
              properties: { action: { type: "string", enum: Object.keys(ACTIONS) }, args: { type: "object" } },
            } } },
          },
          responses: {
            "200": { description: "done" }, "202": { description: "still running" },
            "403": { description: "key scope too low" },
            "422": { description: "the app refused it (same reason the button would)" },
            "429": { description: "rate limited, or the account's 500 calls for the day are used up" }, "504": { description: "the app never picked it up (closed, not connected, or Cloud off)" },
          },
        },
      },
      "/v1/commands/{id}": { get: { summary: "Check a command", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] } },
    },
    "x-actions": Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, { scope: v.scope, description: v.doc }])),
  };
}

// ------------------------------------------------------------------ serve

declare const Deno: any;
if (typeof Deno !== "undefined" && Deno.serve) {
  const db = restDb(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
  Deno.serve((req: Request) =>
    handle(req, db).catch((e) => {
      console.error(e);
      return fail(500, "server", "Something went wrong on our side.");
    }),
  );
}
