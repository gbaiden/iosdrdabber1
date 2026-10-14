// The per-device on/off switch for remote control. Its own tiny file so the
// app can check it on start without loading the remote control chunk.
// Per device on purpose: turning it on on your phone shouldn't make your
// laptop start taking commands too.


const ENABLED_KEY = "switch2_remote_enabled";
export const REMOTE_EVENT = "switch2-remote-changed";

export function readRemoteEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) === "1"; } catch { return false; }
}
export function writeRemoteEnabled(on: boolean): void {
  try { localStorage.setItem(ENABLED_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  window.dispatchEvent(new Event(REMOTE_EVENT));
}
