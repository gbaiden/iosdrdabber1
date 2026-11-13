// Forward to a computer (LAN).
//
// The phone can't keep a server alive in the background, so for the "forward to
// a computer" feature it stays a client: it POSTs its rig state up to the
// desktop relay's /ingest and long-polls /commands for anything coming back.
// The desktop then serves that state to its own localhost readers (OBS, Stream
// Deck, scripts), which never change their URL. See src-tauri/src/
// local_server.rs for the other end.
//
// This is the phone side only. It is plain HTTP to a LAN address, so iOS needs
// the local-network permission and an ATS cleartext exception, and Android a
// cleartext-traffic allowance (handled in the native config). Discovery (mDNS)
// finds the host:port; this module just needs a host, a port and a token.

/** A paired computer, kept in localStorage so it reconnects on its own. */
export interface Pairing {
  /** Stable id the desktop derives from its hostname (survives DHCP changes). */
  pcId: string;
  /** Friendly name to show ("DESKTOP-EGN1K29"). */
  pcName: string;
  host: string;
  port: number;
  /** The per-phone device token handed out by /pair. */
  token: string;
}

const PAIR_KEY = "switch2_forward_pairing";

export function readPairing(): Pairing | null {
  try {
    const raw = localStorage.getItem(PAIR_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pairing;
    if (p && p.host && p.port && p.token) return p;
  } catch {
    /* private mode / bad json */
  }
  return null;
}

export function writePairing(p: Pairing | null): void {
  try {
    if (p) localStorage.setItem(PAIR_KEY, JSON.stringify(p));
    else localStorage.removeItem(PAIR_KEY);
  } catch {
    /* ignore */
  }
}

const baseUrl = (host: string, port: number) => `http://${host}:${port}`;

/** A short error whose message is safe to show the user as-is. */
export class ForwardError extends Error {}

async function postJson(
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await r.json().catch(() => ({}));
    return { status: r.status, json };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Trade the 6-digit code the desktop is showing for a device token, and save
 * the pairing. Throws a ForwardError with a user-facing message on a bad code
 * or an unreachable computer.
 */
export async function pairWithComputer(
  host: string,
  port: number,
  code: string,
  phoneName: string,
): Promise<Pairing> {
  let res: { status: number; json: unknown };
  try {
    res = await postJson(`${baseUrl(host, port)}/pair`, { code, name: phoneName }, 8000);
  } catch {
    throw new ForwardError("Couldn't reach that computer. Check it's on the same wifi with the app open.");
  }
  if (res.status !== 200) {
    const msg = (res.json as { error?: string })?.error;
    throw new ForwardError(msg || "That code didn't match. Check the computer and try again.");
  }
  const d = res.json as { token?: string; pc_id?: string; pc_name?: string };
  if (!d.token) throw new ForwardError("The computer didn't return a token. Try pairing again.");
  const pairing: Pairing = {
    pcId: d.pc_id || `pc_${host}`,
    pcName: d.pc_name || host,
    host,
    port,
    token: d.token,
  };
  writePairing(pairing);
  return pairing;
}

export type ForwardStatus = "connecting" | "connected" | "offline";

// The forwarding loop lives in useRemoteControl, but the Advanced tab's
// connection row needs the live status too. The client broadcasts it on a
// window event and keeps the latest value here, so the UI can read it on mount
// and update on change without being wired through React props.
export type ForwardUiStatus = ForwardStatus | "idle";
export const FORWARD_STATUS_EVENT = "switch2-forward-status";
let currentStatus: ForwardUiStatus = "idle";
export const getForwardStatus = (): ForwardUiStatus => currentStatus;
export function setForwardStatus(s: ForwardUiStatus): void {
  currentStatus = s;
  try {
    window.dispatchEvent(new CustomEvent(FORWARD_STATUS_EVENT, { detail: s }));
  } catch {
    /* ignore */
  }
}

type CommandResult = { ok: true; result: unknown } | { ok: false; error: string };

export interface ForwardOptions {
  /** The rig state envelope to send (the same snapshot the other paths use). */
  snapshot: () => unknown;
  /** Run a command the computer sent down, through the shared executor path. */
  runCommand: (action: string, args: Record<string, unknown>) => Promise<CommandResult>;
  /** Called when the link goes connected/offline so the UI can show status. */
  onStatus?: (s: ForwardStatus) => void;
}

export interface ForwardHandle {
  /** Push the latest state (dirty-flagged + heartbeat inside). */
  publish(): void;
  stop(): void;
}

// Publish on change, plus a heartbeat so the desktop's freshness window never
// lapses while the rig sits idle. Volatile fields (live temperature, countdown)
// are dropped from the change signature so a steady rig doesn't publish every
// tick; the heartbeat still carries their latest values.
const HEARTBEAT_MS = 4000;
const INGEST_TIMEOUT_MS = 6000;
const LONGPOLL_TIMEOUT_MS = 30000; // just over the server's 25s hold
const BACKOFF_MS = 2000;

function sig(state: unknown): string {
  const s = (state ?? {}) as Record<string, unknown>;
  const stable: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "temperature" || k === "countdown" || k === "updated_at") continue;
    stable[k] = v;
  }
  return JSON.stringify(stable);
}

/**
 * Start forwarding to a paired computer: an ingest path (state up) and a
 * long-poll path (commands down). Both are resilient: if the computer is asleep
 * or off-network the loops back off and keep retrying, and recover on their own
 * when it comes back. Returns a handle; call publish() when state changes and
 * stop() to tear down.
 */
export function startForwarding(pairing: Pairing, opts: ForwardOptions): ForwardHandle {
  const url = baseUrl(pairing.host, pairing.port);
  let stopped = false;
  let status: ForwardStatus = "connecting";
  let lastSig: string | null = null;
  let lastSentAt = 0;
  // The connection status is driven ONLY by the ingest heartbeat below, never by
  // the command long poll. The long poll naturally returns/reopens on a cycle
  // (and mobile webviews cut idle connections), so letting it touch the status
  // made the row flap connected<->offline constantly. One source of truth, and
  // it takes two consecutive ingest failures before we say "offline" so a single
  // dropped request doesn't blink the UI.
  let ingestFails = 0;
  const OFFLINE_AFTER = 2;

  const setStatus = (s: ForwardStatus) => {
    if (s !== status) {
      status = s;
      opts.onStatus?.(s);
      setForwardStatus(s);
    }
  };
  setForwardStatus("connecting");

  const sendState = async (force: boolean) => {
    if (stopped) return;
    const state = opts.snapshot();
    const s = sig(state);
    const now = Date.now();
    if (!force && s === lastSig && now - lastSentAt < HEARTBEAT_MS) return;
    lastSig = s;
    lastSentAt = now;
    try {
      const res = await postJson(
        `${url}/ingest`,
        { token: pairing.token, enabled: true, state, updated_at: new Date().toISOString() },
        INGEST_TIMEOUT_MS,
      );
      if (res.status === 200) {
        ingestFails = 0;
        setStatus("connected");
      } else if (res.status === 401) {
        // Token no longer trusted — that's a real, immediate offline, not a blip.
        ingestFails = OFFLINE_AFTER;
        setStatus("offline");
      } else {
        if (++ingestFails >= OFFLINE_AFTER) setStatus("offline");
      }
    } catch {
      if (++ingestFails >= OFFLINE_AFTER) setStatus("offline");
    }
  };

  // Command long poll: hold a GET open, run whatever comes back, return the
  // result, immediately reopen. This loop deliberately does NOT touch the
  // connection status — it returns/reopens every ~25s and mobile webviews cut
  // idle connections, so driving status from here flapped the UI. The ingest
  // heartbeat owns the status; here we just back off and retry quietly.
  const pollCommands = async () => {
    while (!stopped) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), LONGPOLL_TIMEOUT_MS);
      try {
        const r = await fetch(`${url}/commands?token=${encodeURIComponent(pairing.token)}`, {
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (r.status === 401) {
          await sleep(BACKOFF_MS);
          continue;
        }
        const cmd = (await r.json().catch(() => ({}))) as {
          id?: string;
          action?: string;
          args?: Record<string, unknown>;
        };
        if (cmd && cmd.id && cmd.action) {
          const result = await opts.runCommand(cmd.action, cmd.args ?? {});
          await postJson(
            `${url}/command-result`,
            { token: pairing.token, id: cmd.id, result },
            INGEST_TIMEOUT_MS,
          ).catch(() => {});
          // A command changed the rig; push the new state right away.
          void sendState(true);
        }
      } catch {
        clearTimeout(t);
        if (stopped) break;
        await sleep(BACKOFF_MS);
      }
    }
  };

  // Kick off: an immediate state push, a self-heartbeat so the desktop's
  // freshness window never lapses while nobody calls publish(), and the command
  // loop. sendState dirty-flags, so the heartbeat only actually POSTs on change
  // or every HEARTBEAT_MS.
  void sendState(true);
  const heartbeat = setInterval(() => void sendState(false), 2000);
  void pollCommands();

  return {
    publish: () => void sendState(false),
    stop: () => {
      stopped = true;
      clearInterval(heartbeat);
      setForwardStatus("idle");
      // Best-effort: tell the computer we're going offline now instead of
      // waiting for its freshness window to lapse.
      postJson(`${url}/ingest`, { token: pairing.token, enabled: false, state: {} }, 2000).catch(
        () => {},
      );
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
