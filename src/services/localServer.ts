/**
 * Desktop-only bridge to the localhost control server in src-tauri/src/
 * local_server.rs. On the desktop app this lets same-machine overlays, the
 * Stream Deck and the light / Discord scripts read rig state and send commands
 * with no cloud request at all, which is what takes the always-on overlay
 * traffic off Supabase.
 *
 * Everything here no-ops off desktop (web / Capacitor), so useRemoteControl can
 * call it unconditionally. Tauri APIs are imported dynamically so they never
 * land in the web or mobile bundle.
 */

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** True only on the desktop (Tauri) build. */
export function localControlAvailable(): boolean {
  return isTauri;
}

const TOKEN_KEY = "local_api_token";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/**
 * The token a local script must send on POST /command. Reads don't need it;
 * control does, so a random web page the user has open can't fire the rig.
 * Generated once and kept in localStorage, shown in the Advanced tab.
 */
export function localToken(): string {
  let t = "";
  try {
    t = localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    /* private mode / blocked storage */
  }
  if (!t) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    t = "lsk_";
    for (const b of bytes) t += ALPHABET[b % ALPHABET.length];
    try {
      localStorage.setItem(TOKEN_KEY, t);
    } catch {
      /* ignore */
    }
  }
  return t;
}

async function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** How many calls the local server has served this run (reads + commands). 0 off desktop. */
export async function localCallCount(): Promise<number> {
  if (!isTauri) return 0;
  try {
    return await invoke<number>("local_call_count");
  } catch {
    return 0;
  }
}

/** Push the current state to the local server (GET /state serves the last one). */
export async function publishLocal(enabled: boolean, state: unknown): Promise<void> {
  if (!isTauri) return;
  try {
    await invoke("local_publish_state", {
      enabled,
      state: state ?? {},
      updatedAt: new Date().toISOString(),
    });
  } catch {
    /* desktop-only; ignore if the command isn't there */
  }
}

export type LocalCommandHandler = (
  action: string,
  args: Record<string, unknown>,
) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;

/**
 * Configure the control token and start answering POST /command. Each incoming
 * command arrives as a `local:command` event; it's run through the handler
 * (the same executor.ts path as a cloud command) and the result sent back.
 * Returns a cleanup function. No-op off desktop.
 */
export async function startLocalBridge(handler: LocalCommandHandler): Promise<() => void> {
  if (!isTauri) return () => {};
  try {
    await invoke("local_configure", { token: localToken() });
  } catch {
    /* ignore */
  }
  const { listen } = await import("@tauri-apps/api/event");
  const un = await listen<{ id: string; action: string; args: Record<string, unknown> }>(
    "local:command",
    async (ev) => {
      const { id, action, args } = ev.payload;
      let out: Awaited<ReturnType<LocalCommandHandler>>;
      try {
        out = await handler(action, args ?? {});
      } catch (e) {
        out = { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      try {
        await invoke("local_command_result", { id, result: out });
      } catch {
        /* ignore */
      }
    },
  );
  return () => {
    try {
      un();
    } catch {
      /* ignore */
    }
  };
}
