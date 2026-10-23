import { useEffect, useRef, useState } from "react";
import { runRemote, snapshot, describe, Refused, type RemoteActions } from "./executor";
import { readRemoteEnabled, REMOTE_EVENT } from "./enabled";
import { publishLocal, startLocalBridge } from "../services/localServer";
import { bluetoothService } from "../services";
import type { ProfileNames } from "../profileNames";

const PUBLISH_MS = 1000;

interface Options {
  socialOn: boolean;
  stealth: boolean;
  cleaning: boolean;
  holdDurations: Record<number, number>;
  /** The names you gave this rig's profiles, when Social has them. */
  profileNames: ProfileNames | null;
  actions: RemoteActions;
}

/**
 * Remote control, while it's switched on for this device and Social is on:
 * publishes the rig's state every second and runs commands sent through
 * the API. Returns a short line to show in the app when a command lands
 * ("Home Assistant set to 420°F"), so a command is never invisible.
 *
 * Everything the listener reads goes through refs, so it's set up once and
 * not torn down and rebuilt on every a9 packet.
 */
export function useRemoteControl(o: Options): { enabled: boolean; notice: string | null } {
  const [enabled, setEnabled] = useState(readRemoteEnabled);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const on = () => setEnabled(readRemoteEnabled());
    window.addEventListener(REMOTE_EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(REMOTE_EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);

  const live = useRef(o);
  live.current = o;

  const active = enabled && o.socialOn;

  useEffect(() => {
    if (!active) return;
    let stop: (() => void) | null = null;
    let stopLocal: (() => void) | null = null;
    let timer: number | null = null;
    let noticeTimer: number | null = null;
    let cancelled = false;

    (async () => {
      const [svc, { getSupabase }] = await Promise.all([import("./remoteService"), import("../services/supabase")]);
      const sb = await getSupabase();
      const userId = (await sb.auth.getSession()).data.session?.user.id;
      if (!userId || cancelled) return;

      const ctx = {
        // The service's own state, not React's: it's current the moment a
        // write goes out, where React's copy lags a render behind.
        state: () => bluetoothService.getState(),
        stealth: () => live.current.stealth,
        cleaning: () => live.current.cleaning,
        holdDurations: () => live.current.holdDurations,
        profileNames: () => live.current.profileNames,
        actions: {
          ...live.current.actions,
          // Look the callbacks up at call time; App's handlers change identity.
        } as RemoteActions,
      };
      for (const k of Object.keys(ctx.actions) as (keyof RemoteActions)[]) {
        (ctx.actions as unknown as Record<string, unknown>)[k] =
          (...args: unknown[]) => (live.current.actions[k] as (...a: unknown[]) => unknown)(...args);
      }

      const publish = () => {
        const s = live.current;
        const snap = snapshot(bluetoothService.getState(), s.stealth, s.holdDurations, s.profileNames);
        svc.publishState(true, snap).catch(() => {});
        // Mirror to the local server (desktop only; no-ops elsewhere) so
        // same-machine overlays read state with zero cloud egress.
        publishLocal(true, snap).catch(() => {});
      };
      publish();
      timer = window.setInterval(publish, PUBLISH_MS);

      // One command path for both the cloud listener and the local bridge, so
      // a command does the same thing whichever way it arrived: same
      // executor.ts rules, same notice, same re-publish.
      const runCommand = async (action: string, args: Record<string, unknown>, who: string | null) => {
        try {
          const result = await runRemote(action, args, ctx);
          setNotice(`${who ?? "Remote"} ${describe(action, args ?? {})}`);
          if (noticeTimer) clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(() => setNotice(null), 4000);
          publish();
          return { ok: true as const, result };
        } catch (e) {
          const msg = e instanceof Refused ? e.message : "The app hit an error running that.";
          if (!(e instanceof Refused)) console.error("remote command failed", e);
          return { ok: false as const, error: msg };
        }
      };

      stop = await svc.listen(userId, (cmd) => runCommand(cmd.action, cmd.args, cmd.key_name));
      stopLocal = await startLocalBridge((action, args) => runCommand(action, args, "Local"));
      if (cancelled) { stop(); stopLocal?.(); }
    })().catch((e) => console.warn("remote control didn't start", e));

    return () => {
      cancelled = true;
      stop?.();
      stopLocal?.();
      if (timer) clearInterval(timer);
      if (noticeTimer) clearTimeout(noticeTimer);
      setNotice(null);
      // Tell the API (and the local server) straight away rather than letting
      // it time out.
      import("./remoteService").then((svc) => svc.publishState(false, {})).catch(() => {});
      publishLocal(false, {}).catch(() => {});
    };
  }, [active]);

  return { enabled: active, notice };
}
