import { useEffect, useRef, useState } from "react";
import { runRemote, snapshot, describe, Refused, type RemoteActions } from "./executor";
import { readCloudEnabled, readLocalEnabled, readForwardPaused, REMOTE_EVENT } from "./enabled";
import { publishLocal, startLocalBridge } from "../services/localServer";
import { readPairing, startForwarding, type ForwardHandle } from "./forwardClient";
import { bluetoothService } from "../services";
import type { ProfileNames } from "../profileNames";
import type { RealtimeChannel } from "@supabase/supabase-js";

// The cloud publish checks for change this often, but only writes to Supabase
// when something meaningful changed (dirty flag) or the heartbeat is due, so an
// idle rig costs about one write every CLOUD_HEARTBEAT_MS instead of one a
// second. Local is the user's own machine over 127.0.0.1 with no quota, so it
// just publishes fast and unconditionally.
const CLOUD_TICK_MS = 1000;
const CLOUD_HEARTBEAT_MS = 20000;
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
  // Forward-to-a-computer is active when a computer is paired and not paused.
  const [forwardOn, setForwardOn] = useState(() => !!readPairing() && !readForwardPaused());
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const on = () => {
      setCloudOn(readCloudEnabled());
      setLocalOn(readLocalEnabled());
      setForwardOn(!!readPairing() && !readForwardPaused());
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

  const cloudActive = cloudOn && o.socialOn;
  const localActive = localOn && o.socialOn;
  const forwardActive = forwardOn && o.socialOn;

  useEffect(() => {
    if (!cloudActive && !localActive && !forwardActive) return;
    let stopCloud: (() => void) | null = null;
    let stopLocal: (() => void) | null = null;
    let fwd: ForwardHandle | null = null;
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

      // Dirty flag for cloud: only write when the rig's shown state changes, or
      // the heartbeat is due. Exact temperature and countdown are left out of
      // the signature (they tick every second while firing); temperature is
      // bucketed to 2°F so a ramp publishes about every two seconds, not every
      // degree. An idle rig only emits the heartbeat.
      let lastSig: string | null = null;
      let lastCloudAt = 0;
      const cloudSig = (s: ReturnType<typeof snap>) => JSON.stringify([
        s.connected, s.heating, Math.round((s.temperature ?? 0) / 2) * 2, s.target_temp,
        s.profile, s.mode, s.light_mode, s.brightness, s.haptic, s.auto_off, s.stealth,
      ]);
      const publishCloud = (force = false) => {
        const s = snap();
        const sig = cloudSig(s);
        const now = Date.now();
        if (!force && sig === lastSig && now - lastCloudAt < CLOUD_HEARTBEAT_MS) return;
        lastSig = sig; lastCloudAt = now;
        svc?.publishState(true, s).catch(() => {});
        // Push the same envelope to subscribed readers (part38).
        if (broadcastChan) {
          try {
            broadcastChan.send({
              type: "broadcast",
              event: "state",
              payload: { online: true, state: s, updated_at: new Date().toISOString() },
            });
          } catch { /* best-effort */ }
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
          if (forwardActive) fwd?.publish();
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

      // Forward: this phone sends its rig to a paired computer over the LAN.
      // The client self-heartbeats and runs its own command long poll, so it
      // just needs the snapshot and the shared command path.
      if (forwardActive && !cancelled) {
        const pairing = readPairing();
        if (pairing) {
          fwd = startForwarding(pairing, {
            snapshot: () => snap(),
            runCommand: (action, args) => runCommand(action, args, "Computer"),
          });
        }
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
            broadcastChan = sb.channel("rig:" + token, { config: { broadcast: { self: false } } });
            broadcastChan.subscribe();
            removeBroadcast = () => { try { sb.removeChannel(broadcastChan!); } catch { /* ignore */ } };
          }
        } catch (e) { console.warn("broadcast channel didn't start", e); }
        publishCloud(true);
        cloudTimer = window.setInterval(() => publishCloud(), CLOUD_TICK_MS);
        if (userId && !cancelled) {
          stopCloud = await svc.listen(userId, (cmd) => runCommand(cmd.action, cmd.args, cmd.key_name));
        }
      }

      if (cancelled) { stopCloud?.(); stopLocal?.(); fwd?.stop(); }
    })().catch((e) => console.warn("remote control didn't start", e));

    return () => {
      cancelled = true;
      stopCloud?.();
      stopLocal?.();
      fwd?.stop();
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
  }, [cloudActive, localActive, forwardActive]);

  return { enabled: cloudActive || localActive || forwardActive, notice };
}
