import { useState, useEffect, useCallback } from "react";
import { formatError } from "../services/socialError";
import { timeAgo } from "../services/socialProfiles";
import { readCloudEnabled, writeCloudEnabled, readLocalEnabled, writeLocalEnabled, REMOTE_EVENT } from "../remote/enabled";
import { localControlAvailable, localToken, localCallCount } from "../services/localServer";
import { describe } from "../remote/executor";
import type { RemoteKey, RemoteCommand, Scope } from "../remote/remoteService";
import { openApiExtra, API_PRICE } from "../services/bmc";

/**
 * Profile > Advanced: remote control through the API.
 *
 * Deliberately awkward to switch on. The warning is always on top, and the
 * switch stays greyed out until "I understand" is ticked on this device.
 *
 * Making keys needs API access on the account (part35). Until then this
 * shows how to unlock it instead of the switch and keys: buy the Extra on
 * Buy Me a Coffee with your friend code, and the webhook unlocks you.
 */

const SCOPES: { key: Scope; label: string; note: string }[] = [
  { key: "read", label: "Read only", note: "Can see the rig's state. Can't change anything." },
  { key: "settings", label: "Settings", note: "Can change temps, modes, curves, lights and settings, and stop a session. Can't start one." },
  { key: "fire", label: "Settings + Fire", note: "Everything, including starting a session. Only for something you fully trust." },
];
const SCOPE_LABEL: Record<Scope, string> = { read: "Read only", settings: "Settings", fire: "Settings + Fire" };

const ACK_KEY = "switch2_remote_ack";
const readAck = () => { try { return localStorage.getItem(ACK_KEY) === "1"; } catch { return false; } };
const DAILY_LIMIT = 500;

export default function SocialRemote() {
  const [ack, setAck] = useState(readAck);
  const [cloudOn, setCloudOn] = useState(readCloudEnabled);
  const [localOn, setLocalOn] = useState(readLocalEnabled);
  const localAvail = localControlAvailable();
  const [usage, setUsage] = useState<number | null>(null);
  const [localCalls, setLocalCalls] = useState(0);
  const [keys, setKeys] = useState<RemoteKey[]>([]);
  const [activity, setActivity] = useState<RemoteCommand[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Scope>("settings");
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [base, setBase] = useState("");
  // null = still checking
  const [access, setAccess] = useState<boolean | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [stillLocked, setStillLocked] = useState(false);

  useEffect(() => {
    const on = () => { setCloudOn(readCloudEnabled()); setLocalOn(readLocalEnabled()); };
    window.addEventListener(REMOTE_EVENT, on);
    return () => window.removeEventListener(REMOTE_EVENT, on);
  }, []);

  // Cloud usage today (part34). Fetched when this tab opens and again when
  // the window comes back into focus, never on a timer: people leave the app
  // open on this tab for days, and a 15s poll cost ~11k requests a day per
  // install. Skipped entirely while Cloud is off or there are no live keys,
  // since nothing can be counted then.
  const liveKeys = keys.length;
  useEffect(() => {
    if (access !== true || !cloudOn || liveKeys === 0) return;
    let live = true;
    const fetchUsage = async () => {
      try {
        const svc = await import("../remote/remoteService");
        const n = await svc.remoteUsageToday();
        if (live) setUsage(n);
      } catch { /* ignore */ }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void fetchUsage(); };
    void fetchUsage();
    window.addEventListener("focus", fetchUsage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      window.removeEventListener("focus", fetchUsage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [access, cloudOn, liveKeys]);

  // Local server call count (desktop only), polled while it's on.
  useEffect(() => {
    if (!localAvail) return;
    let live = true;
    const tick = async () => {
      try { const n = await localCallCount(); if (live) setLocalCalls(n); } catch { /* ignore */ }
    };
    tick();
    const id = window.setInterval(tick, 3000);
    return () => { live = false; clearInterval(id); };
  }, [localAvail, localOn]);

  const refresh = useCallback(async () => {
    const svc = await import("../remote/remoteService");
    setBase(svc.apiBase());
    const has = await svc.hasApiAccess();
    setAccess(has);
    if (!has) {
      setCode(await svc.myFriendCode());
      return;
    }
    const [k, a] = await Promise.all([svc.listKeys(), svc.listActivity(50)]);
    setKeys(k);
    setActivity(a);
  }, []);

  // "I paid, check again"
  const handleCheck = () => run(async () => {
    setStillLocked(false);
    const svc = await import("../remote/remoteService");
    const has = await svc.hasApiAccess();
    if (has) await refresh();
    else setStillLocked(true);
  });

  useEffect(() => {
    refresh().catch((e) => setError(formatError(e))).finally(() => setLoading(false));
  }, [refresh]);

  const run = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    fn().catch((e) => setError(formatError(e))).finally(() => setBusy(false));
  };

  const copy = (text: string, what: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
    }).catch(() => {});
  };

  const handleAck = (on: boolean) => {
    setAck(on);
    try { localStorage.setItem(ACK_KEY, on ? "1" : "0"); } catch { /* private mode */ }
    if (!on) {
      if (readCloudEnabled()) writeCloudEnabled(false);
      if (readLocalEnabled()) writeLocalEnabled(false);
    }
  };

  const handleCreate = () => run(async () => {
    const svc = await import("../remote/remoteService");
    const n = name.trim();
    const { key } = await svc.createKey(n, scope);
    setFresh({ name: n, key });
    setName("");
    await refresh();
  });

  const handleRevoke = (id: string) => run(async () => {
    const svc = await import("../remote/remoteService");
    await svc.revokeKey(id);
    setConfirming(null);
    await refresh();
  });

  const scopeNote = SCOPES.find((s) => s.key === scope)!.note;
  const example = base
    ? `curl -X POST ${base}/v1/command \\\n  -H "Authorization: Bearer skr_..." \\\n  -H "Content-Type: application/json" \\\n  -d '{"action":"set_temperature","args":{"temp":420}}'`
    : "";

  return (
    <>
      {/* ------------------------------------------------------------ warning */}
      <section className="social-section">
        <div className="remote-warning" role="note">
          <strong className="remote-warning-title">Not for most people</strong>
          <p>
            Remote control lets other software control your rig through this app.
            Anything holding one of your keys can change temps, modes, curves and
            lights, and a Fire key can start a session with nobody in the room.
          </p>
          <ul>
            <li>If a key leaks, whoever has it can do the same. Treat it like a password.</li>
            <li>Never leave the rig on its own, or near anything that can burn, while this is on.</li>
            <li>Only give Fire to something you wrote or fully trust, like your own Home Assistant.</li>
            <li>Delete keys you aren&#39;t using.</li>
          </ul>
          <p>
            Commands follow the same rules as the buttons in this app, and the
            rig&#39;s own limits still apply. It only works while this app is open
            and connected, and a note pops up at the top every time one comes in.
            If you don&#39;t know what an API key is, leave this off.
          </p>
          <label className="remote-ack">
            <input type="checkbox" checked={ack} onChange={(e) => handleAck(e.target.checked)} />
            <span>I understand, and I&#39;m responsible for what my keys do</span>
          </label>
        </div>
      </section>

      {access === null && loading && (
        <section className="social-section"><p className="social-gate-note">Loading&hellip;</p></section>
      )}

      {access === false && (
        <section className="social-section">
          <h3 className="social-section-title">Unlock API access</h3>
          <p className="social-gate-note">
            API access is a one time {API_PRICE} unlock on Buy Me a Coffee. It helps
            keep the servers it runs on going.
          </p>
          <p className="social-gate-note">
            The API is in early access beta. Once it&#39;s out of beta, read only
            access (for things like the OBS overlays) may become free.
          </p>
          <ol className="remote-steps">
            <li>
              Copy your friend code.
              <span className="remote-code-row">
                <code className="remote-code">{code || "\u2026"}</code>
                <button className="social-mini-btn" disabled={!code} onClick={() => code && copy(code, "fc")}>
                  {copied === "fc" ? "Copied" : "Copy"}
                </button>
              </span>
            </li>
            <li>Tap Buy, and paste the code when it asks for it.</li>
            <li>Come back here and tap Check. It usually unlocks within a minute.</li>
          </ol>
          <div className="remote-fresh-actions">
            <button className="social-inline-btn" onClick={openApiExtra}>Buy on Buy Me a Coffee</button>
            <button className="social-mini-btn" disabled={busy} onClick={handleCheck}>Check</button>
          </div>
          {stillLocked && (
            <p className="social-gate-note">
              Still locked. Give it a minute and check again.
            </p>
          )}
          <p className="social-gate-note">
            Typed the code wrong, or still locked after a few minutes? Message Skrunkle
            with your receipt and it gets sorted by hand.
          </p>
        </section>
      )}

      {error && access !== true && <div className="social-error">{error}</div>}

      {access === true && <>
      {/* ------------------------------------------------------- remote access */}
      <section className="social-section">
        <h3 className="social-section-title">Remote access</h3>

        {localAvail && (
          <>
            <div className="social-row ra-row">
              <span className="ra-left">
                <span className="ra-lab">Local</span>
                <span className="ra-count inf"><span className="ra-num">{localCalls.toLocaleString()}</span> / &infin;</span>
              </span>
              <label className="toggle-switch">
                <input type="checkbox" checked={localOn} disabled={!ack}
                  onChange={(e) => writeLocalEnabled(e.target.checked)} />
                <span className="toggle-slider"></span>
              </label>
            </div>
            <p className="social-gate-note">
              This machine only, over <code>127.0.0.1</code>. No API key: overlays just add{" "}
              <code>?local=1</code> to the URL. Unlimited calls.
            </p>
            {localOn && (
              <div className="remote-local-how">
                <code className="remote-code">http://127.0.0.1:8787/state</code>
                <p className="social-gate-note">
                  Scripts that <strong>send commands</strong> pass this local token in the
                  request body; reads don&#39;t need it.
                </p>
                <div className="remote-code-row">
                  <code className="remote-code">{localToken()}</code>
                  <button className="social-mini-btn" onClick={() => copy(localToken(), "ltok")}>
                    {copied === "ltok" ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        <div className="social-row ra-row">
          <span className="ra-left">
            <span className="ra-lab">Cloud</span>
            <span className={"ra-count" + (usage !== null && usage >= DAILY_LIMIT ? " crit" : usage !== null && usage >= DAILY_LIMIT * 0.8 ? " warn" : "")}>
              <span className="ra-num">{!cloudOn || liveKeys === 0 ? "0" : usage === null ? "—" : usage.toLocaleString()}</span> / {DAILY_LIMIT}
            </span>
          </span>
          <label className="toggle-switch">
            <input type="checkbox" checked={cloudOn} disabled={!ack}
              onChange={(e) => writeCloudEnabled(e.target.checked)} />
            <span className="toggle-slider"></span>
          </label>
        </div>
        <p className="social-gate-note">
          Control from anywhere through the API with a key. Capped at {DAILY_LIMIT} calls a day
          (commands and state checks), resets at midnight UTC. Turn it off and keys stop working
          here straight away.
        </p>
      </section>

      {error && <div className="social-error">{error}</div>}

      {/* --------------------------------------------------------------- keys */}
      <section className="social-section">
        <h3 className="social-section-title">API keys</h3>

        {fresh && (
          <div className="remote-fresh">
            <p className="social-gate-note">
              Your key for <strong>{fresh.name}</strong>. Copy it now, it won&#39;t be shown again.
            </p>
            <code className="remote-code">{fresh.key}</code>
            <div className="remote-fresh-actions">
              <button className="social-mini-btn" onClick={() => copy(fresh.key, "key")}>
                {copied === "key" ? "Copied" : "Copy"}
              </button>
              <button className="social-mini-btn social-mini-quiet" onClick={() => setFresh(null)}>Done</button>
            </div>
          </div>
        )}

        {loading ? (
          <p className="social-gate-note">Loading&hellip;</p>
        ) : keys.length === 0 ? (
          <p className="social-gate-note">No keys yet.</p>
        ) : (
          <ul className="social-list">
            {keys.map((k) => (
              <li key={k.id} className="social-friend">
                <span className="remote-key-main">
                  <span className="social-friend-name">{k.name}</span>
                  <span className="social-friend-meta">
                    {SCOPE_LABEL[k.scope]} &middot; &hellip;{k.key_hint} &middot;{" "}
                    {k.last_used_at ? `used ${timeAgo(k.last_used_at) ?? "recently"}` : "never used"}
                  </span>
                </span>
                <span className="social-friend-actions">
                  {confirming === k.id ? (
                    <>
                      <button className="social-mini-btn social-mini-danger" disabled={busy}
                        onClick={() => handleRevoke(k.id)}>Delete</button>
                      <button className="social-mini-btn social-mini-quiet" disabled={busy}
                        onClick={() => setConfirming(null)}>Keep</button>
                    </>
                  ) : (
                    <button className="social-mini-btn social-mini-quiet" disabled={busy}
                      onClick={() => setConfirming(k.id)}>Delete</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className="social-inline-form">
          <input className="social-text-input" value={name} maxLength={40}
            onChange={(e) => setName(e.target.value.slice(0, 40))}
            placeholder="Name it, like Home Assistant" disabled={busy || !ack}
            autoCorrect="off" spellCheck={false} />
        </div>
        <div className="social-seg remote-scopes" role="radiogroup" aria-label="What the key can do">
          {SCOPES.map((s) => (
            <button key={s.key} role="radio" aria-checked={scope === s.key}
              className={"social-seg-btn" + (scope === s.key ? " active" : "") + (s.key === "fire" ? " remote-scope-fire" : "")}
              onClick={() => setScope(s.key)} disabled={busy || !ack}>
              {s.label}
            </button>
          ))}
        </div>
        <p className="social-gate-note">{scopeNote}</p>
        <button className="social-inline-btn remote-create-btn" onClick={handleCreate}
          disabled={busy || !ack || !name.trim() || keys.length >= 10}>
          Make key
        </button>
        {keys.length >= 10 && <p className="social-gate-note">That&#39;s the limit of 10. Delete one to make another.</p>}
      </section>

      {/* ------------------------------------------------------------ how to */}
      {base && (
        <section className="social-section">
          <h3 className="social-section-title">Using it</h3>
          <div className="social-row">
            <span className="social-row-label">Address</span>
            <button className="social-mini-btn" onClick={() => copy(base, "base")}>
              {copied === "base" ? "Copied" : "Copy"}
            </button>
          </div>
          <code className="remote-code">{base}</code>
          <p className="social-gate-note">
            <code>GET /v1/state</code> for the rig&#39;s state, <code>POST /v1/command</code> to
            send one. Full docs, examples and an OBS script are at <strong>switch.skrunk.org/api</strong>.
          </p>
          <pre className="remote-code remote-pre">{example}</pre>
        </section>
      )}

      {/* ----------------------------------------------------------- activity */}
      <section className="social-section">
        <h3 className="social-section-title remote-title-row">
          Recent commands
          <button className="social-mini-btn social-mini-quiet remote-refresh" disabled={busy}
            onClick={() => run(refresh)}>Refresh</button>
        </h3>
        {activity.length === 0 ? (
          <p className="social-gate-note">Nothing yet.</p>
        ) : (
          <ul className="social-list">
            {activity.map((c) => (
              <li key={c.id} className="social-friend">
                <span className="remote-key-main">
                  <span className="social-friend-name">
                    {c.key_name ?? "Deleted key"} {describe(c.action, c.args ?? {})}
                  </span>
                  <span className="social-friend-meta">
                    {timeAgo(c.created_at) ?? ""}
                    {c.status === "failed" && c.error ? ` · refused: ${c.error}` : ""}
                  </span>
                </span>
                <span className={`remote-status remote-status-${c.status}`}>
                  {c.status === "done" ? "Done" : c.status === "failed" ? "Refused"
                    : c.status === "expired" ? "Missed" : c.status === "running" ? "Running" : "Waiting"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="social-gate-note">
          Shows the last 15 minutes; older commands are deleted. &ldquo;Missed&rdquo; means
          the app wasn&#39;t listening, so it was dropped rather than run late.
        </p>
      </section>
      </>}
    </>
  );
}
