// Per-device on/off switches for remote control, split into two independent
// paths that can each be on or off on their own:
//   Local — the same-machine server (127.0.0.1), unlimited, desktop only.
//   Cloud — the API, capped per day.
// Both default off. Kept in its own tiny file so the app can read them on
// start without loading the remote-control chunk. Per device on purpose:
// turning it on on your phone shouldn't make your laptop take commands too.

// The original key stays mapped to Cloud, so an existing "remote on" setup
// keeps working after the split; Local is a new key and starts off.
const CLOUD_KEY = "switch2_remote_enabled";
const LOCAL_KEY = "switch2_local_enabled";
export const REMOTE_EVENT = "switch2-remote-changed";

function read(key: string): boolean {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function write(key: string, on: boolean): void {
  try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* private mode */ }
  window.dispatchEvent(new Event(REMOTE_EVENT));
}

export const readCloudEnabled = (): boolean => read(CLOUD_KEY);
export const writeCloudEnabled = (on: boolean): void => write(CLOUD_KEY, on);
export const readLocalEnabled = (): boolean => read(LOCAL_KEY);
export const writeLocalEnabled = (on: boolean): void => write(LOCAL_KEY, on);

// Back-compat: the old names mean Cloud, which is what they always controlled.
export const readRemoteEnabled = readCloudEnabled;
export const writeRemoteEnabled = writeCloudEnabled;
