// Desktop (Tauri) stand-in for the Capacitor BluetoothLe plugin's BleClient.
//
// bluetooth-capacitor.ts drives the rig through BleClient on the phones. On
// Windows and macOS this object takes its place, backed by the native BLE
// layer in src-tauri/src/ble.rs, so the whole connect / auto-connect / write
// queue logic is shared with Android and iOS instead of copied. It covers only
// the BleClient calls that file makes.
//
// Differences worth knowing:
// * requestDevice() shows a small picker of its own (Capacitor's comes from
//   the OS on the phones; desktops don't have one).
// * getDevices() returns nothing: connect() already finds a device the
//   adapter hasn't seen yet by scanning for it.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

interface BleDevice {
  deviceId: string;
  name?: string;
}

interface ScanResult {
  device: BleDevice;
  localName?: string;
  rssi?: number;
  uuids?: string[];
}

interface ScanEvent {
  deviceId: string;
  name: string | null;
  rssi: number | null;
  uuids: string[];
}

interface NotifyEvent {
  deviceId: string;
  service: string;
  characteristic: string;
  value: number[];
}

const norm = (uuid: string) => uuid.toLowerCase();
const key = (deviceId: string, service: string, characteristic: string) =>
  `${deviceId}|${norm(service)}|${norm(characteristic)}`;
const toDataView = (bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);

// ---- event plumbing: one listener per event, fanned out by id ----

let initPromise: Promise<void> | null = null;
let scanHandler: ((r: ScanEvent) => void) | null = null;
const disconnectHandlers = new Map<string, () => void>();
const notifyHandlers = new Map<string, (v: DataView) => void>();
const unlisteners: UnlistenFn[] = [];

function ensureListeners(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      unlisteners.push(await listen<ScanEvent>("ble:scan", (e) => scanHandler?.(e.payload)));
      unlisteners.push(await listen<NotifyEvent>("ble:notify", (e) => {
        const { deviceId, service, characteristic, value } = e.payload;
        notifyHandlers.get(key(deviceId, service, characteristic))?.(toDataView(value));
      }));
      unlisteners.push(await listen<{ deviceId: string }>("ble:disconnected", (e) => {
        const cb = disconnectHandlers.get(e.payload.deviceId);
        disconnectHandlers.delete(e.payload.deviceId);
        for (const k of [...notifyHandlers.keys()]) {
          if (k.startsWith(`${e.payload.deviceId}|`)) notifyHandlers.delete(k);
        }
        cb?.();
      }));
    })().catch((e) => {
      initPromise = null;
      throw e;
    });
  }
  return initPromise;
}

function toScanResult(r: ScanEvent): ScanResult {
  const name = r.name ?? undefined;
  return { device: { deviceId: r.deviceId, name }, localName: name, rssi: r.rssi ?? undefined, uuids: r.uuids };
}

// ---- the BleClient surface ----

async function initialize(): Promise<void> {
  await ensureListeners();
  await invoke("ble_init");
}

async function requestLEScan(
  options: { services?: string[] },
  callback: (result: ScanResult) => void,
): Promise<void> {
  await ensureListeners();
  scanHandler = (r) => callback(toScanResult(r));
  try {
    await invoke("ble_scan_start", { services: (options.services ?? []).map(norm) });
  } catch (e) {
    scanHandler = null;
    throw e;
  }
}

async function stopLEScan(): Promise<void> {
  scanHandler = null;
  await invoke("ble_scan_stop");
}

async function connect(
  deviceId: string,
  onDisconnect?: (deviceId: string) => void,
  options?: { timeout?: number },
): Promise<void> {
  await ensureListeners();
  if (onDisconnect) disconnectHandlers.set(deviceId, () => onDisconnect(deviceId));
  try {
    await invoke("ble_connect", { deviceId, timeoutMs: options?.timeout ?? 10000 });
  } catch (e) {
    disconnectHandlers.delete(deviceId);
    throw e;
  }
}

async function disconnect(deviceId: string): Promise<void> {
  await invoke("ble_disconnect", { deviceId });
}

async function getDevices(): Promise<BleDevice[]> {
  return [];
}

async function startNotifications(
  deviceId: string,
  service: string,
  characteristic: string,
  callback: (value: DataView) => void,
): Promise<void> {
  // Registered first: the rig answers the subscribe with its connect burst.
  notifyHandlers.set(key(deviceId, service, characteristic), callback);
  try {
    await invoke("ble_start_notifications", { deviceId, service: norm(service), characteristic: norm(characteristic) });
  } catch (e) {
    notifyHandlers.delete(key(deviceId, service, characteristic));
    throw e;
  }
}

async function stopNotifications(deviceId: string, service: string, characteristic: string): Promise<void> {
  notifyHandlers.delete(key(deviceId, service, characteristic));
  await invoke("ble_stop_notifications", { deviceId, service: norm(service), characteristic: norm(characteristic) });
}

async function write(deviceId: string, service: string, characteristic: string, value: DataView): Promise<void> {
  const bytes = Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  await invoke("ble_write", { deviceId, service: norm(service), characteristic: norm(characteristic), value: bytes });
}

async function read(deviceId: string, service: string, characteristic: string): Promise<DataView> {
  const bytes = await invoke<number[]>("ble_read", { deviceId, service: norm(service), characteristic: norm(characteristic) });
  return toDataView(bytes);
}

// ---- picker ----

const PICKER_CSS = `
.ble-picker-backdrop { position: fixed; inset: 0; z-index: 100000; background: rgba(0,0,0,.55);
  display: flex; align-items: center; justify-content: center; padding: 16px; }
.ble-picker { width: min(360px, 100%); max-height: min(480px, 90vh); display: flex; flex-direction: column;
  background: #161922; color: #e8eaf0; border: 1px solid rgba(255,255,255,.07); border-radius: 16px;
  box-shadow: 0 20px 60px rgba(0,0,0,.5); font-family: Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
.ble-picker h2 { margin: 0; padding: 18px 20px 4px; font-size: 16px; font-weight: 600; }
.ble-picker-status { padding: 0 20px 12px; font-size: 13px; color: #8a90a0; }
.ble-picker-list { list-style: none; margin: 0; padding: 0 10px; overflow-y: auto; flex: 1; min-height: 60px; }
.ble-picker-list button { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px;
  padding: 12px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit;
  font-size: 15px; text-align: left; cursor: pointer; }
.ble-picker-list button:hover, .ble-picker-list button:focus-visible { background: #262b38; outline: none; }
.ble-picker-signal { color: #5a6070; font-size: 12px; flex: none; }
.ble-picker-actions { display: flex; justify-content: flex-end; padding: 12px 16px 16px; }
.ble-picker-actions button { border: 0; border-radius: 10px; padding: 9px 16px; background: #1d212c;
  color: #e8eaf0; font: inherit; font-size: 14px; cursor: pointer; }
.ble-picker-actions button:hover { background: #262b38; }
`;

function signalLabel(rssi?: number): string {
  if (rssi === undefined) return "";
  if (rssi >= -60) return "Strong";
  if (rssi >= -75) return "Good";
  return "Weak";
}

/** Lists rigs advertising one of `services` and resolves with the one picked. */
async function requestDevice(options: { services?: string[]; optionalServices?: string[] }): Promise<BleDevice> {
  if (!document.getElementById("ble-picker-css")) {
    const style = document.createElement("style");
    style.id = "ble-picker-css";
    style.textContent = PICKER_CSS;
    document.head.appendChild(style);
  }

  const backdrop = document.createElement("div");
  backdrop.className = "ble-picker-backdrop";
  backdrop.innerHTML = `
    <div class="ble-picker" role="dialog" aria-modal="true" aria-labelledby="ble-picker-title">
      <h2 id="ble-picker-title">Available devices</h2>
      <div class="ble-picker-status">Scanning for Switch...</div>
      <ul class="ble-picker-list"></ul>
      <div class="ble-picker-actions"><button type="button">Cancel</button></div>
    </div>`;
  const status = backdrop.querySelector(".ble-picker-status") as HTMLElement;
  const list = backdrop.querySelector(".ble-picker-list") as HTMLElement;
  const cancelBtn = backdrop.querySelector(".ble-picker-actions button") as HTMLButtonElement;
  document.body.appendChild(backdrop);

  const found = new Map<string, { device: BleDevice; rssi?: number; row: HTMLLIElement }>();

  return new Promise<BleDevice>((resolve, reject) => {
    let done = false;
    const noneTimer = window.setTimeout(() => {
      if (found.size === 0) status.textContent = "No Switch found. Make sure the device is on.";
    }, 10000);
    const finish = (device: BleDevice | null) => {
      if (done) return;
      done = true;
      window.clearTimeout(noneTimer);
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      void stopLEScan().catch(() => {});
      if (device) resolve(device);
      else reject(new Error("User cancelled device chooser"));
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") finish(null); };
    document.addEventListener("keydown", onKey);
    cancelBtn.addEventListener("click", () => finish(null));
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) finish(null); });

    requestLEScan({ services: options.services }, (r) => {
      if (done) return;
      const name = r.device.name || r.localName;
      const existing = found.get(r.device.deviceId);
      if (existing) {
        if (name && !existing.device.name) existing.device.name = name;
        existing.rssi = r.rssi ?? existing.rssi;
        (existing.row.querySelector(".ble-picker-name") as HTMLElement).textContent = existing.device.name || "Unnamed device";
        (existing.row.querySelector(".ble-picker-signal") as HTMLElement).textContent = signalLabel(existing.rssi);
        return;
      }
      const device: BleDevice = { deviceId: r.device.deviceId, name: name || undefined };
      const row = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      const label = document.createElement("span");
      label.className = "ble-picker-name";
      label.textContent = device.name || "Unnamed device";
      const signal = document.createElement("span");
      signal.className = "ble-picker-signal";
      signal.textContent = signalLabel(r.rssi);
      btn.append(label, signal);
      btn.addEventListener("click", () => finish(device));
      row.appendChild(btn);
      list.appendChild(row);
      found.set(device.deviceId, { device, rssi: r.rssi, row });
      status.textContent = "Pick your rig";
    }).catch((e) => {
      if (done) return;
      done = true;
      window.clearTimeout(noneTimer);
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

export const tauriBleClient = {
  initialize,
  requestLEScan,
  stopLEScan,
  requestDevice,
  connect,
  disconnect,
  getDevices,
  startNotifications,
  stopNotifications,
  write,
  read,
};
