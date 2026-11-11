// Desktop (host) side of "forward to a computer": the section in Advanced that
// lets a phone forward its rig to THIS computer. Shows an enable toggle (opens
// the LAN socket + mDNS), this machine's address, a pairing code to type on the
// phone, and the phones currently paired. Renders only on the desktop app.

import { useCallback, useEffect, useRef, useState } from "react";
import "./ForwardConnection.css";
import {
  localControlAvailable,
  localSetLan,
  localNewPairCode,
  localPcIdentity,
  localPairedDevices,
  type PcIdentity,
} from "../services/localServer";

const HOST_KEY = "switch2_forward_host";
const readHost = (): boolean => {
  try {
    return localStorage.getItem(HOST_KEY) === "1";
  } catch {
    return false;
  }
};
const writeHost = (on: boolean): void => {
  try {
    localStorage.setItem(HOST_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
};

export default function ForwardHost() {
  const [on, setOn] = useState<boolean>(readHost);
  const [id, setId] = useState<PcIdentity | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [paired, setPaired] = useState<string[]>([]);
  const codeTimer = useRef<number | null>(null);

  // Load this computer's address once, and re-open the LAN socket on launch if
  // it was left on (the Rust side defaults to off each start).
  useEffect(() => {
    let live = true;
    void (async () => {
      const pc = await localPcIdentity();
      if (live) setId(pc);
      if (readHost()) await localSetLan(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  // While on, poll the paired-phone list so it reflects a new pairing.
  useEffect(() => {
    if (!on) return;
    let live = true;
    const tick = async () => {
      const d = await localPairedDevices();
      if (live) setPaired(d);
    };
    void tick();
    const t = window.setInterval(tick, 4000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [on]);

  const toggle = useCallback((next: boolean) => {
    setOn(next);
    writeHost(next);
    void localSetLan(next);
    if (!next) {
      setCode(null);
      if (codeTimer.current) clearTimeout(codeTimer.current);
    }
  }, []);

  const makeCode = useCallback(async () => {
    const c = await localNewPairCode();
    if (!c) return;
    setCode(c);
    if (codeTimer.current) clearTimeout(codeTimer.current);
    codeTimer.current = window.setTimeout(() => setCode(null), 180000);
  }, []);

  if (!localControlAvailable()) return null;

  const addr = id?.ip ? `${id.ip}:${id.port}` : null;

  return (
    <>
      <div className="social-row ra-row">
        <span className="ra-left">
          <span className="ra-lab">Computer</span>
          <span className="ra-count inf">
            <span className="ra-num">{on ? paired.length : 0}</span> paired
          </span>
        </span>
        <label className="toggle-switch">
          <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
      </div>
      <p className="social-gate-note">
        Let a phone on your wifi forward its rig to this computer, so overlays and scripts here
        read it with no cloud. Off by default; only opens your network port while it&#39;s on.
      </p>
      {on && (
        <div className="remote-local-how">
          <p className="social-gate-note">
            On the phone, open Advanced and tap <strong>Connect a computer</strong>. It should find
            this computer on its own. If not, enter this address:
          </p>
          <code className="remote-code">{addr ?? "finding your network address…"}</code>
          {code ? (
            <>
              <p className="social-gate-note">Type this code on the phone within 3 minutes:</p>
              <div className="remote-code-row">
                <code className="remote-code fwd-host-code">{code}</code>
                <button className="social-mini-btn" onClick={makeCode}>
                  New code
                </button>
              </div>
            </>
          ) : (
            <button className="social-mini-btn" onClick={makeCode}>
              Pair a phone
            </button>
          )}
          {paired.length > 0 && (
            <p className="social-gate-note">Paired phones: {paired.join(", ")}</p>
          )}
        </div>
      )}
    </>
  );
}
