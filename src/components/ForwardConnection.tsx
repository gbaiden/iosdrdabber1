// "Forward to a computer" connection UI for the Advanced tab (phone only).
//
// A connection, not a toggle: the row shows the paired computer and its live
// status, and tapping it either starts pairing (if none) or opens the manage
// sheet. The pairing flow is manual-IP + code for now; mDNS discovery adds a
// scan step ahead of it later. Styling lives in ForwardConnection.css so it
// uses the app's design tokens without touching App.css.

import { useEffect, useRef, useState } from "react";
import "./ForwardConnection.css";
import {
  readPairing,
  writePairing,
  pairWithComputer,
  ForwardError,
  getForwardStatus,
  FORWARD_STATUS_EVENT,
  type Pairing,
  type ForwardUiStatus,
} from "../remote/forwardClient";
import { readForwardPaused, writeForwardPaused, REMOTE_EVENT } from "../remote/enabled";
import { discoveryAvailable, browseForComputers, type FoundComputer } from "../remote/discover";

type View = null | "scan" | "manual" | "code" | "connecting" | "connected" | "manage";

interface Cap {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}
function cap(): Cap | undefined {
  return (window as unknown as { Capacitor?: Cap }).Capacitor;
}
/** Forwarding is a native-phone feature: web can't reach http LAN from an https
 *  page, and the desktop is the computer, not a phone forwarding to one. */
function isPhone(): boolean {
  return !!cap()?.isNativePlatform?.();
}
function phoneName(): string {
  const p = cap()?.getPlatform?.();
  return p === "ios" ? "iPhone" : p === "android" ? "Android phone" : "a phone";
}

export default function ForwardConnection() {
  const [pairing, setPairing] = useState<Pairing | null>(readPairing);
  const [paused, setPaused] = useState<boolean>(readForwardPaused);
  const [status, setStatus] = useState<ForwardUiStatus>(getForwardStatus);
  const [view, setView] = useState<View>(null);

  const [host, setHost] = useState("");
  const [port, setPort] = useState("8787");
  const [code, setCode] = useState<string[]>(["", "", "", "", "", ""]);
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<FoundComputer[]>([]);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    const onStatus = (e: Event) => setStatus((e as CustomEvent<ForwardUiStatus>).detail);
    const onRemote = () => {
      setPairing(readPairing());
      setPaused(readForwardPaused());
    };
    window.addEventListener(FORWARD_STATUS_EVENT, onStatus);
    window.addEventListener(REMOTE_EVENT, onRemote);
    return () => {
      window.removeEventListener(FORWARD_STATUS_EVENT, onStatus);
      window.removeEventListener(REMOTE_EVENT, onRemote);
    };
  }, []);

  // Browse for computers while the scan screen is open.
  useEffect(() => {
    if (view !== "scan") return;
    const stop = browseForComputers((c) => {
      setFound((prev) => {
        const i = prev.findIndex((p) => (c.pcId && p.pcId === c.pcId) || p.host === c.host);
        if (i >= 0) {
          const next = [...prev];
          next[i] = c;
          return next;
        }
        return [...prev, c];
      });
    });
    return stop;
  }, [view]);

  if (!isPhone()) return null;

  const refresh = () => {
    setPairing(readPairing());
    setPaused(readForwardPaused());
    window.dispatchEvent(new Event(REMOTE_EVENT));
  };

  const openScan = () => {
    setFound([]);
    setView("scan");
  };

  const openPair = () => {
    setHost("");
    setPort("8787");
    setCode(["", "", "", "", "", ""]);
    setErr(null);
    // Auto-discover when the native plugin is there; otherwise go straight to a
    // typed IP.
    if (discoveryAvailable()) openScan();
    else setView("manual");
  };

  const pickComputer = (c: FoundComputer) => {
    setHost(c.host);
    setPort(String(c.port));
    setCode(["", "", "", "", "", ""]);
    setErr(null);
    setView("code");
  };

  const codeStr = code.join("");

  const doPair = async () => {
    setErr(null);
    setView("connecting");
    try {
      const p = await pairWithComputer(host.trim(), Number(port) || 8787, codeStr, phoneName());
      writeForwardPaused(false);
      setPairing(p);
      refresh();
      setView("connected");
    } catch (e) {
      setErr(e instanceof ForwardError ? e.message : "Pairing failed. Try again.");
      setView("code");
    }
  };

  const disconnect = () => {
    writeForwardPaused(true);
    refresh();
    setView(null);
  };
  const reconnect = () => {
    writeForwardPaused(false);
    refresh();
    setView(null);
  };
  const forget = () => {
    writePairing(null);
    writeForwardPaused(false);
    refresh();
    setView(null);
  };

  // ---- connection row status ----
  let dot = "gray";
  let sub = "send your rig over wifi, no cloud";
  if (pairing) {
    if (paused) {
      dot = "gray";
      sub = "disconnected";
    } else if (status === "connected") {
      dot = "green";
      sub = "forwarding";
    } else if (status === "offline") {
      dot = "amber";
      sub = "offline · asleep or different wifi";
    } else {
      dot = "gray";
      sub = "connecting…";
    }
  }

  const setBox = (i: number, v: string) => {
    const d = v.replace(/\D/g, "").slice(-1);
    setCode((c) => {
      const next = [...c];
      next[i] = d;
      return next;
    });
    setErr(null);
    if (d && boxes.current[i + 1]) boxes.current[i + 1]?.focus();
  };
  const onBoxKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !code[i] && boxes.current[i - 1]) boxes.current[i - 1]?.focus();
  };

  return (
    <>
      <button
        type="button"
        className="fwd-row"
        onClick={() => (pairing ? setView("manage") : openPair())}
      >
        <span className="fwd-text">
          <span className={"fwd-main" + (pairing ? " mono" : "")}>
            {pairing ? pairing.pcName : "Connect a computer"}
          </span>
          <span className="fwd-sub">
            {pairing && <i className={"fwd-dot " + dot} />}
            {sub}
          </span>
        </span>
        <span className="fwd-go">›</span>
      </button>

      {view && (
        <div className="fwd-modal" role="dialog" aria-modal="true">
          <div className="fwd-sheet">
            <button
              type="button"
              className="fwd-close"
              aria-label="Close"
              onClick={() => setView(null)}
            >
              ×
            </button>
            {view === "scan" && (
              <>
                <span className="fwd-label">Computers on your wifi</span>
                {found.length === 0 ? (
                  <div className="fwd-scan">
                    <i className="fwd-pulse" />
                    <span>Looking for your computer…</span>
                    <p className="fwd-body">Make sure the app is open on it and you&#39;re on the same wifi.</p>
                  </div>
                ) : (
                  <div className="fwd-list">
                    {found.map((c) => (
                      <button
                        type="button"
                        key={c.pcId || c.host}
                        className="fwd-found"
                        onClick={() => pickComputer(c)}
                      >
                        <span className="fwd-text">
                          <span className="fwd-main mono">{c.pcName}</span>
                          <span className="fwd-sub">{c.host}</span>
                        </span>
                        <span className="fwd-go">›</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="fwd-spacer" />
                <button type="button" className="fwd-link" onClick={() => setView("manual")}>
                  Enter IP manually
                </button>
                <button type="button" className="fwd-link" onClick={() => setView(null)}>
                  Cancel
                </button>
              </>
            )}

            {view === "manual" && (
              <>
                <span className="fwd-label">Connect a computer</span>
                <p className="fwd-body">
                  On the computer, open the app&#39;s Advanced tab. It shows its IP address and
                  port. Type them here.
                </p>
                <div className="fwd-field">
                  <label>IP address</label>
                  <input
                    value={host}
                    inputMode="decimal"
                    placeholder="192.168.1.42"
                    onChange={(e) => setHost(e.target.value)}
                  />
                </div>
                <div className="fwd-field">
                  <label>Port</label>
                  <input value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} />
                </div>
                <div className="fwd-spacer" />
                <button
                  type="button"
                  className="fwd-btn"
                  disabled={!host.trim()}
                  onClick={() => {
                    setCode(["", "", "", "", "", ""]);
                    setErr(null);
                    setView("code");
                  }}
                >
                  Next
                </button>
                <button type="button" className="fwd-link" onClick={() => setView(null)}>
                  Cancel
                </button>
              </>
            )}

            {view === "code" && (
              <>
                <span className="fwd-label">Code on the computer</span>
                <p className="fwd-body">
                  The app on the computer is showing a 6 digit code. Type it here to trust this
                  phone.
                </p>
                <div className={"fwd-code" + (err ? " bad" : "")}>
                  {code.map((d, i) => (
                    <input
                      key={i}
                      ref={(el) => {
                        boxes.current[i] = el;
                      }}
                      value={d}
                      inputMode="numeric"
                      maxLength={1}
                      onChange={(e) => setBox(i, e.target.value)}
                      onKeyDown={(e) => onBoxKey(i, e)}
                    />
                  ))}
                </div>
                {err && <div className="fwd-err">{err}</div>}
                <div className="fwd-spacer" />
                <button
                  type="button"
                  className="fwd-btn"
                  disabled={codeStr.length < 6}
                  onClick={doPair}
                >
                  Connect
                </button>
                <button
                  type="button"
                  className="fwd-link"
                  onClick={() => (discoveryAvailable() ? openScan() : setView("manual"))}
                >
                  Not the right computer?
                </button>
              </>
            )}

            {view === "connecting" && (
              <div className="fwd-mid">
                <div className="fwd-spin" />
                <div className="fwd-big">Connecting…</div>
                <div className="fwd-body">Checking the code and opening the link.</div>
              </div>
            )}

            {view === "connected" && (
              <>
                <div className="fwd-mid">
                  <div className="fwd-check">✓</div>
                  <div className="fwd-big">Connected</div>
                  <div className="fwd-pc mono">{pairing?.pcName}</div>
                  <div className="fwd-body">
                    Your rig now forwards to this computer over wifi. No cloud while you&#39;re on the
                    same network.
                  </div>
                </div>
                <button type="button" className="fwd-btn" onClick={() => setView(null)}>
                  Done
                </button>
              </>
            )}

            {view === "manage" && pairing && (
              <>
                <span className="fwd-label">Computer</span>
                <div className="fwd-pc mono">{pairing.pcName}</div>
                <div className="fwd-mstat">
                  <i className={"fwd-dot " + dot} />
                  {sub}
                </div>
                <div className="fwd-spacer" />
                {paused ? (
                  <button type="button" className="fwd-btn" onClick={reconnect}>
                    Reconnect
                  </button>
                ) : (
                  <button type="button" className="fwd-btn quiet" onClick={disconnect}>
                    Disconnect
                  </button>
                )}
                <button type="button" className="fwd-link danger" onClick={forget}>
                  Forget this computer
                </button>
                <button type="button" className="fwd-link" onClick={() => setView(null)}>
                  Close
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
