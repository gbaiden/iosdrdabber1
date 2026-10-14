/**
 * Everything that talks to the rig, shared by every key and dial.
 *
 * One reader for the whole plugin: however many keys are on the deck, the
 * state is read once a second. Reads go straight to the database
 * (remote_read_state, supabase/part33) because those aren't counted against
 * the free plan's edge function calls; commands go through the rig-api
 * function like any other API client.
 */

const DB = "https://rvhzqvhigfseqgtpkmhl.supabase.co";
const API = `${DB}/functions/v1/rig-api`;
// Supabase's public key, the same one the web app ships with. The user's own
// API key is what unlocks their rig.
const ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ2aHpxdmhpZ2ZzZXFndHBrbWhsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MTU2NzYsImV4cCI6MjEwNDk5MTY3Nn0.2ti9pkZ48gkbDnFranV0R6Kjb8tD90VD4rCMwperqdc";

const POLL_MS = 1000;

export interface ProfileInfo {
  name: string | null;
  temp: number | null;
  mode: string | null;
  hold_time: number | null;
  curve: { temp: number; time: number }[] | null;
}

export interface RigState {
  connected: boolean;
  rig: string | null;
  temperature: number;
  target_temp: number;
  heating: boolean;
  countdown: number;
  can_add_time: boolean;
  battery: number;
  charging: boolean;
  profile: number;
  mode: string | null;
  profiles: Record<string, ProfileInfo>;
}

/**
 * What every key draws from.
 *   nokey   no API key pasted yet
 *   badkey  key wrong or deleted
 *   setup   the database read isn't installed (part33 not run)
 *   neterr  can't reach the server
 *   appoff  app closed, or remote control off in the app
 *   asleep  app on, no rig connected
 *   ready   connected, not firing
 *   heating firing, still heating up
 *   firing  firing, counting down
 */
export type Phase = "nokey" | "badkey" | "setup" | "neterr" | "appoff" | "asleep" | "ready" | "heating" | "firing";

export interface View {
  phase: Phase;
  state: RigState | null;
}

type Listener = (v: View) => void;

export interface CommandResult {
  ok: boolean;
  /** Short, for a key: "LOCKED", "WAIT", "NEED FIRE KEY"... */
  short?: string;
  message?: string;
}

class Rig {
  private key = "";
  private view: View = { phase: "nokey", state: null };
  private listeners = new Set<Listener>();
  private users = 0;
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  /** Countdown seen while firing; once it starts dropping we're past heat-up. */
  private lastCountdown: number | null = null;
  private countingDown = false;

  get current(): View {
    return this.view;
  }

  setKey(key: string | undefined): void {
    const k = (key ?? "").trim();
    if (k === this.key) return;
    this.key = k;
    this.set({ phase: k ? this.view.phase : "nokey", state: k ? this.view.state : null });
    if (k) void this.poll();
  }

  /** Each visible key or dial holds the reader open while it's on screen. */
  hold(): void {
    this.users++;
    if (!this.timer) {
      this.timer = setInterval(() => void this.poll(), POLL_MS);
      void this.poll();
    }
  }

  release(): void {
    this.users = Math.max(0, this.users - 1);
    if (this.users === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.view);
    return () => this.listeners.delete(fn);
  }

  private set(v: View): void {
    this.view = v;
    for (const fn of this.listeners) fn(v);
  }

  async poll(): Promise<void> {
    if (!this.key) return this.set({ phase: "nokey", state: null });
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const r = await fetch(`${DB}/rest/v1/rpc/remote_read_state`, {
        method: "POST",
        headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" },
        body: JSON.stringify({ p_key: this.key }),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await r.json().catch(() => ({}))) as {
        message?: string; online?: boolean; state?: RigState | null;
      };
      if (r.status === 404) return this.set({ phase: "setup", state: null });
      if (!r.ok) {
        if (r.status === 401 || r.status === 403 || /bad key/.test(data.message ?? "")) {
          return this.set({ phase: "badkey", state: null });
        }
        return this.set({ phase: "neterr", state: this.view.state });
      }
      const s = data.state ?? null;
      if (!data.online || !s) return this.set({ phase: "appoff", state: null });
      if (!s.connected || !(s.temperature > 0)) return this.set({ phase: "asleep", state: null });
      this.set({ phase: this.firingPhase(s), state: s });
    } catch {
      this.set({ phase: "neterr", state: this.view.state });
    } finally {
      this.inFlight = false;
    }
  }

  /** Heating up until it's near the target or the countdown starts moving. */
  private firingPhase(s: RigState): Phase {
    if (!s.heating) {
      this.lastCountdown = null;
      this.countingDown = false;
      return "ready";
    }
    if (this.lastCountdown !== null && s.countdown < this.lastCountdown) this.countingDown = true;
    if (s.temperature >= s.target_temp - 8) this.countingDown = true;
    this.lastCountdown = s.countdown;
    return this.countingDown ? "firing" : "heating";
  }

  async command(action: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
    if (!this.key) return { ok: false, short: "SET KEY" };
    try {
      const r = await fetch(`${API}/v1/command`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, args }),
        signal: AbortSignal.timeout(30000),
      });
      const data = (await r.json().catch(() => ({}))) as { error?: string; message?: string; status?: string };
      void this.poll();
      if (r.ok && data.status !== "failed") return { ok: true };
      const msg = data.error && r.status === 422 ? data.error : data.message ?? data.error ?? "";
      return { ok: false, short: shortFor(r.status, msg), message: msg };
    } catch {
      return { ok: false, short: "NO NET" };
    }
  }
}

function shortFor(status: number, msg: string): string {
  if (status === 401) return "BAD KEY";
  if (status === 403) return "NEED FIRE KEY";
  if (status === 409) return "APP OFF";
  if (status === 429) return "WAIT";
  if (status === 504) return "NO ANSWER";
  if (/firing|locked/i.test(msg)) return "LOCKED";
  if (/connect/i.test(msg)) return "NO RIG";
  if (/cleaning/i.test(msg)) return "CLEANING";
  return "REFUSED";
}

export const rig = new Rig();
