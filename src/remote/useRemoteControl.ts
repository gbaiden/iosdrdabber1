import { useEffect, useRef, useState } from "react";
import { runRemote, snapshot, describe, Refused, type RemoteActions } from "./executor";
import { readCloudEnabled, readLocalEnabled, REMOTE_EVENT } from "./enabled";
import { publishLocal, startLocalBridge } from "../services/localServer";
import { bluetoothService } from "../services";
import type { ProfileNames } from "../profileNames";
import type { RealtimeChannel } from "@supabase/supabase-js";

// Cloud does nothing it doesn't have to. Commands arrive over one quiet
// Realtime websocket. State goes out only while someone is looking:
//   - broadcast on rig:<token> while a reader is present on that channel
//     (overlays track presence), on change plus a heartbeat;
//   - written to remote_state for WOKEN_MS after a "wake", which part41 sends
//     when a polling reader (remote_read_state, GET /v1/state) finds it stale.
// With no reader and no command, an open app costs the backend nothing but
// the websocket. Local is the user's own machine with no quota, so it just
// publishes fast and unconditionally.
const CLOUD_TICK_MS = 1000;
const CLOUD_HEARTBEAT_MS = 20000;
const WOKEN_MS = 90000;
const KEY_RETRY_MS = 60000;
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
  // Whether the account has a live API key. No key, no way in, so no cloud work.
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [keyCheck, setKeyCheck] = useState(0);

  useEffect(() => {
    const on = () => {
      setCloudOn(readCloudEnabled()); setLocalOn(readLocalEnabled());
      setKeyCheck((n) => n + 1);
    };
    window.addEventListener(REMOTE_EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(REMOTE_EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);

  const live = useRef(o);
  live.current = o;

  const cloudWanted = cloudOn && o.socialOn;
  const cloudActive = cloudWanted && hasKey === true;

  useEffect(() => {
    if (!cloudWanted) { setHasKey(null); return; }
    let gone = false;
    let retry: number | null = null;
    const check = () => {
      import("./remoteService")
        .then((m) => m.hasLiveKey())
        .then((k) => { if (!gone) setHasKey(k); })
        .catch(() => { if (!gone) retry = window.setTimeout(check, KEY_RETRY_MS); });
    };
    check();
    return () => { gone = true; if (retry) clearTimeout(retry); };
  }, [cloudWanted, keyCheck]);
  const localActive = localOn && o.socialOn;

  useEffect(() => {
    if (!cloudActive && !localActive) return;
    let stopCloud: (() => void) | null = null;
    let stopLocal: (() => void) | null = null;
    let cloudTimer: number | null = null;
    let localTimer: number | null = null;
    let noticeTimer: number | null = null;
    let cancelled = false;
    let broadcastChan: RealtimeChannel | null = null;
    let removeBroadcast: (() => void) | null = null;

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

      // Exact temperature and countdown are left out of the signature (they
      // tick every second while firing); temperature is bucketed to 2°F so a
      // ramp sends about every two seconds, not every degree.
      const cloudSig = (s: ReturnType<typeof snap>) => JSON.stringify([
        s.connected, s.heating, Math.round((s.temperature ?? 0) / 2) * 2, s.target_temp,
        s.profile, s.mode, s.light_mode, s.brightness, s.haptic, s.auto_off, s.stealth,
      ]);
      // Who's looking. viewers: readers present on the push channel. wokenUntil:
      // a polling reader asked recently. hasPush false means the channel never
      // came up, so fall back to always writing the table like before.
      let viewers = 0;
      let wokenUntil = 0;
      let hasPush = false;
      let pushSig: string | null = null, pushAt = 0;
      let dbSig: string | null = null, dbAt = 0;
      const due = (sig: string, last: string | null, at: number, now: number, force: boolean) =>
        force || sig !== last || now - at >= CLOUD_HEARTBEAT_MS;
      const publishCloud = (force = false) => {
        const now = Date.now();
        const watched = viewers > 0;
        const woken = !hasPush || now < wokenUntil;
        if (!watched && !woken) return;
        const s = snap();
        const sig = cloudSig(s);
        if (watched && broadcastChan && due(sig, pushSig, pushAt, now, force)) {
          pushSig = sig; pushAt = now;
          try {
            broadcastChan.send({
              type: "broadcast",
              event: "state",
              payload: { online: true, state: s, updated_at: new Date().toISOString() },
            });
          } catch { /* best-effort */ }
        }
        if (woken && due(sig, dbSig, dbAt, now, force)) {
          dbSig = sig; dbAt = now;
          svc?.publishState(true, s).catch(() => {});
        }
      };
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
          if (cloudActive) publishCloud(true);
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
        // Live push channel for readers (part38). Best-effort: if it doesn't
        // come up, readers fall back to their resync poll, so state still flows.
        try {
          const token = await mod.myChannel();
          if (token && !cancelled) {
            const ch = sb.channel("rig:" + token, { config: { broadcast: { self: false }, presence: { key: "app" } } });
            const count = () => {
              // The app never tracks itself; everyone present is a reader.
              const before = viewers;
              viewers = Object.keys(ch.presenceState()).length;
              if (viewers > 0 && before === 0) { pushSig = null; publishCloud(true); }
            };
            ch.on("presence", { event: "sync" }, count)
              .on("broadcast", { event: "wake" }, () => {
                const fresh = Date.now() >= wokenUntil;
                wokenUntil = Date.now() + WOKEN_MS;
                if (fresh) { dbSig = null; publishCloud(true); }
              })
              .subscribe();
            broadcastChan = ch;
            hasPush = true;
            removeBroadcast = () => { try { sb.removeChannel(ch); } catch { /* ignore */ } };
          }
        } catch (e) { console.warn("push channel didn't start, publishing to the table instead", e); }
        publishCloud(true);
        cloudTimer = window.setInterval(() => publishCloud(), CLOUD_TICK_MS);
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
      removeBroadcast?.();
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
