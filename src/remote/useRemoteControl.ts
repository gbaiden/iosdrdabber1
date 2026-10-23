import { useEffect, useRef, useState } from "react";
import { runRemote, snapshot, describe, Refused, type RemoteActions } from "./executor";
import { readCloudEnabled, readLocalEnabled, REMOTE_EVENT } from "./enabled";
import { publishLocal, startLocalBridge } from "../services/localServer";
import { bluetoothService } from "../services";
import type { ProfileNames } from "../profileNames";

// Cloud goes through Supabase, so its publish stays at 1s to keep the writes
// cheap. Local is the user's own machine over 127.0.0.1 with no quota, so it
// publishes far faster for snappier overlays.
const CLOUD_PUBLISH_MS = 1000;
const LOCAL_PUBLISH_MS = 250;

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
 * Remote control, while Social is on and at least one path (Cloud, Local) is
 * switched on for this device. Publishes the rig's state and runs commands
 * sent through whichever paths are on. Cloud and Local are independent: with
 * only Local on, nothing touches Supabase at all. Returns a short line to show
 * in the app when a command lands, so a command is never invisible.
 *
 * Everything the listeners read goes through refs, so they're set up once and
 * not torn down and rebuilt on every a9 packet.
 */
export function useRemoteControl(o: Options): { enabled: boolean; notice: string | null } {
  const [cloudOn, setCloudOn] = useState(readCloudEnabled);
  const [localOn, setLocalOn] = useState(readLocalEnabled);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const on = () => { setCloudOn(readCloudEnabled()); setLocalOn(readLocalEnabled()); };
    window.addEventListener(REMOTE_EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(REMOTE_EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);

  const live = useRef(o);
  live.current = o;

  const cloudActive = cloudOn && o.socialOn;
  const localActive = localOn && o.socialOn;

  useEffect(() => {
    if (!cloudActive && !localActive) return;
    let stopCloud: (() => void) | null = null;
    let stopLocal: (() => void) | null = null;
    let cloudTimer: number | null = null;
    let localTimer: number | null = null;
    let noticeTimer: number | null = null;
    let cancelled = false;

    (async () => {
      // Shared command context: the service's own state, not React's, so it's
      // current the moment a write goes out. Same ctx drives both paths.
      const ctx = {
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

      const snap = () => {
        const s = live.current;
        return snapshot(bluetoothService.getState(), s.stealth, s.holdDurations, s.profileNames);
      };

      let svc: typeof import("./remoteService") | null = null;
      const publishCloud = () => { svc?.publishState(true, snap()).catch(() => {}); };
      const publishLocalNow = () => { publishLocal(true, snap()).catch(() => {}); };

      // One command path for both the cloud listener and the local bridge, so
      // a command does the same thing whichever way it arrived: same
      // executor.ts rules, same notice, and a re-publish on every path that's on.
      const runCommand = async (action: string, args: Record<string, unknown>, who: string | null) => {
        try {
          const result = await runRemote(action, args, ctx);
          setNotice(`${who ?? "Remote"} ${describe(action, args ?? {})}`);
          if (noticeTimer) clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(() => setNotice(null), 4000);
          if (cloudActive) publishCloud();
          if (localActive) publishLocalNow();
          return { ok: true as const, result };
        } catch (e) {
          const msg = e instanceof Refused ? e.message : "The app hit an error running that.";
          if (!(e instanceof Refused)) console.error("remote command failed", e);
          return { ok: false as const, error: msg };
        }
      };

      // Local: this machine's server. No cloud, so no login needed.
      if (localActive) {
        publishLocalNow();
        localTimer = window.setInterval(publishLocalNow, LOCAL_PUBLISH_MS);
        stopLocal = await startLocalBridge((action, args) => runCommand(action, args, "Local"));
      }

      // Cloud: Supabase publish loop + command listener.
      if (cloudActive) {
        const [mod, { getSupabase }] = await Promise.all([
          import("./remoteService"),
          import("../services/supabase"),
        ]);
        svc = mod;
        const sb = await getSupabase();
        const userId = (await sb.auth.getSession()).data.session?.user.id;
        publishCloud();
        cloudTimer = window.setInterval(publishCloud, CLOUD_PUBLISH_MS);
        if (userId && !cancelled) {
          stopCloud = await svc.listen(userId, (cmd) => runCommand(cmd.action, cmd.args, cmd.key_name));
        }
      }

      if (cancelled) { stopCloud?.(); stopLocal?.(); }
    })().catch((e) => console.warn("remote control didn't start", e));

    return () => {
      cancelled = true;
      stopCloud?.();
      stopLocal?.();
      if (cloudTimer) clearInterval(cloudTimer);
      if (localTimer) clearInterval(localTimer);
      if (noticeTimer) clearTimeout(noticeTimer);
      setNotice(null);
      // Tell each active path to go offline straight away rather than waiting
      // for it to time out.
      if (cloudActive) import("./remoteService").then((svc) => svc.publishState(false, {})).catch(() => {});
      if (localActive) publishLocal(false, {}).catch(() => {});
    };
  }, [cloudActive, localActive]);

  return { enabled: cloudActive || localActive, notice };
}
