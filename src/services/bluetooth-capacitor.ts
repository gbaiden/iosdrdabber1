import { numberToUUID, numbersToDataView } from "@capacitor-community/bluetooth-le";
// The Capacitor plugin on the phones, src-tauri's native BLE on desktop.
import { BleClient } from "./ble-client";
import type { DeviceCurvePoint, DeviceStats } from "./bluetooth";
import { DEC2026_FIRMWARE, isDec2026, UNIT_C, UNIT_F, celsiusOfF, fahrenheitOfC, toSigned8, fromSigned8, NUDGE_STEP_F, NUDGE_MAX_F } from "./rigUnits";
import { keepAliveConnected, keepAliveLooking, keepAliveStop, keepAliveWaiting } from "./keepAlive";
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";

// UUIDs (128-bit format required by Capacitor BLE)
const SERVICE_UUID = numberToUUID(0xfee7);
const WRITE_CHAR = numberToUUID(0xfec1);
const NOTIFY_CHAR = numberToUUID(0xfec2);

// Switch Go
const SWITCHGO_ADVERTISED_UUID = "000055e4-0000-1000-8000-00805f9b34fb";
const SWITCHGO_SERVICE_UUID = "55535343-fe7d-4ae5-8fa9-9fafd205e455";
const SWITCHGO_WRITE_CHAR = "49535343-8841-43f4-a8d4-ecbe34729bb3";
const SWITCHGO_NOTIFY_CHAR = "49535343-1e4d-4bd9-ba61-23c647249616";

// Standard Device Information Service, for model and firmware strings. The
// serial comes off the vendor c3 notification, not 0x2a25, so that this file
// and the Web Bluetooth one behave identically.
const DEVICE_INFO_SERVICE = "0000180a-0000-1000-8000-00805f9b34fb";
// Software Revision String: the firmware version, e.g. "SW2-260929".
const SOFTWARE_REVISION_CHAR = "00002a28-0000-1000-8000-00805f9b34fb";

const PROFILE_MODES_KEY = "switch2_profile_modes";
const PROFILE_TEMPS_KEY = "switch2_profile_temps";
const PROFILE_HOLD_TIMES_KEY = "switch2_profile_hold_times";

export const HEAT_MODE_NAMES: Record<number, string> = {
  0xa1: "Steady",
  0xb1: "Ascent",
  0xc1: "Descent",
  0xd1: "Valley",
  0xe1: "Hill",
  0xf1: "Custom",
};

/**
 * Firmware build date (YYMMDD) of the update that added the Halloween themes:
 * SW2-260929 / SWG-260929, the latest on Dr. Dabber's OTA server when they
 * were added here.
 */
export const HALLOWEEN_FIRMWARE = 260929;

/**
 * The build date out of a Software Revision string, the same way the official
 * app reads it: "SW2-260929" -> 260929. Null when there's no usable date.
 */
export function firmwareDate(rev: string | null | undefined): number | null {
  const m = rev?.split('-')[1]?.match(/^\d{6}/);
  return m ? Number(m[0]) : null;
}

export const LIGHT_MODES: { value: number; name: string; category: 'stealth' | 'solid' | 'theme'; color?: string; colors?: string[]; minFirmware?: number; maxFirmware?: number }[] = [
  { value: 0x00, name: 'Stealth', category: 'stealth' },
  // 0x01 'Calm' is in the official app's name list but not its picker. Test
  // branch only; the colours are a placeholder, not sampled from anything.
  { value: 0x01, name: 'Calm', category: 'theme', colors: ['#e5e7eb', '#9ca3af'] },
  { value: 0x02, name: 'Purple', category: 'solid', color: '#a855f7' },
  { value: 0x03, name: 'Blue', category: 'solid', color: '#3b82f6' },
  { value: 0x04, name: 'Cyan', category: 'solid', color: '#06b6d4' },
  { value: 0x05, name: 'Green', category: 'solid', color: '#22c55e' },
  { value: 0x06, name: 'Yellow', category: 'solid', color: '#eab308' },
  { value: 0x07, name: 'Orange', category: 'solid', color: '#f97316' },
  { value: 0x08, name: 'Red', category: 'solid', color: '#ef4444' },
  { value: 0x09, name: 'Pink', category: 'solid', color: '#ec4899' },
  // Christmas themes, added in SW2-261202 (IDs read back off the rig, colors
  // sampled from drdabber.app). Shown locked, with an update note, on older
  // firmware.
  { value: 0x12, name: 'Candy Cane', category: 'theme', colors: ['#f9d0d3', '#fffafb', '#f08691', '#e1181e', '#e8484b'], minFirmware: DEC2026_FIRMWARE },
  { value: 0x13, name: 'Deck The Halls', category: 'theme', colors: ['#f9d005', '#04e600', '#7b9085', '#dd161b', '#0055c5'], minFirmware: DEC2026_FIRMWARE },
  { value: 0x22, name: 'Poinsettia', category: 'theme', colors: ['#2f9f45', '#fff9fa', '#6b6a36', '#fafefc', '#ae3c27'], minFirmware: DEC2026_FIRMWARE },
  { value: 0x23, name: 'Icicles', category: 'theme', colors: ['#0056ff', '#f9ffff', '#008fff', '#fafbff', '#00d1ff'], minFirmware: DEC2026_FIRMWARE },
  { value: 0x24, name: 'Sleigh Bells', category: 'theme', colors: ['#fa925b', '#feaa61', '#f05e43', '#e0151c', '#e8372b'], minFirmware: DEC2026_FIRMWARE },
  { value: 0x25, name: 'Wintergreen', category: 'theme', colors: ['#36d07a', '#05c253', '#7fe2ad', '#fbfefc', '#c7f2da'], minFirmware: DEC2026_FIRMWARE },
  // Halloween themes, added in the fall 2026 firmware (IDs and colors read off
  // drdabber.app with a Switch 2). Older firmware doesn't have them, so they
  // only show for a rig reporting HALLOWEEN_FIRMWARE or newer. SW2-261202
  // dropped them (the official app no longer lists them), so not from there on.
  { value: 0x1d, name: 'Candy Corn', category: 'theme', colors: ['#f89d2a', '#fff2d2', '#ffe91d', '#f69e2a', '#fff5ed'], minFirmware: HALLOWEEN_FIRMWARE, maxFirmware: DEC2026_FIRMWARE },
  { value: 0x1e, name: 'Redrum', category: 'theme', colors: ['#200704', '#e61510', '#e4c2c0', '#231c1c', '#e40300'], minFirmware: HALLOWEEN_FIRMWARE, maxFirmware: DEC2026_FIRMWARE },
  { value: 0x1f, name: 'Skull & Bones', category: 'theme', colors: ['#222222', '#c1c1c1', '#1c1c1c', '#b8b8b8', '#090909'], minFirmware: HALLOWEEN_FIRMWARE, maxFirmware: DEC2026_FIRMWARE },
  { value: 0x20, name: 'Witches Brew', category: 'theme', colors: ['#0f041f', '#028a1f', '#5c0dc9', '#0f051b', '#01ba20'], minFirmware: HALLOWEEN_FIRMWARE, maxFirmware: DEC2026_FIRMWARE },
  { value: 0x21, name: 'Jack-O-Lantern', category: 'theme', colors: ['#231400', '#e44a01', '#fb7601', '#231400', '#e34101'], minFirmware: HALLOWEEN_FIRMWARE, maxFirmware: DEC2026_FIRMWARE },
  { value: 0x0a, name: 'Cali Sunset', category: 'theme', colors: ['#eab308', '#f97316', '#ec4899'] },
  { value: 0x0b, name: 'Purple Haze', category: 'theme', colors: ['#a855f7', '#ec4899'] },
  { value: 0x0c, name: 'Northern Lights', category: 'theme', colors: ['#3b82f6', '#22c55e', '#a855f7', '#06b6d4'] },
  { value: 0x0d, name: 'Vegas Nights', category: 'theme', colors: ['#3b82f6', '#ec4899', '#eab308', '#06b6d4'] },
  { value: 0x0e, name: 'Blue Dream', category: 'theme', colors: ['#3b82f6', '#06b6d4'] },
  { value: 0x0f, name: 'Strawberry Cough', category: 'theme', colors: ['#ef4444', '#ec4899'] },
  { value: 0x10, name: 'Florida Groves', category: 'theme', colors: ['#f97316', '#eab308'] },
  { value: 0x11, name: 'Lime Light', category: 'theme', colors: ['#22c55e', '#eab308'] },
  { value: 0x18, name: 'Blue Cheese', category: 'theme', colors: ['#06b6d4', '#3b82f6', '#eab308', '#ffffff'] },
  { value: 0x19, name: 'Golden Goat', category: 'theme', colors: ['#3b82f6', '#f97316', '#eab308'] },
  { value: 0x1a, name: 'Grape Ape', category: 'theme', colors: ['#a855f7', '#22c55e'] },
  { value: 0x1b, name: 'Miami Vice', category: 'theme', colors: ['#a855f7', '#3b82f6'] },
  { value: 0x1c, name: 'Purple Urkle', category: 'theme', colors: ['#ec4899', '#eab308', '#a855f7'] },
];

export const HEAT_MODES = [0xa1, 0xb1, 0xc1, 0xd1, 0xe1, 0xf1] as const;

export interface DeviceState {
  connected: boolean;
  deviceType: 'switch2' | 'switchgo' | null;
  temperature: number;
  targetTemp: number;
  heating: boolean;
  countdown: number;
  battery: number;
  profile: number;
  heatMode: number;
  profileTemps: Record<number, number>;
  profileModes: Record<number, number>;
  holdActive: boolean;
  haptic: boolean;
  brightness: number;
  autoShutOff: number;
  charging: boolean;
  lightMode: number;
  holdTime: number;
  profileHoldTimes: Record<number, number>;
  customCurve: DeviceCurvePoint[];
  profileCustomCurves: Record<number, DeviceCurvePoint[]>;
  a3ReceivedCount: number;
  a9ReceivedCount: number;
  stats: DeviceStats | null;
  sessionExtend: number;
  sessionMaxReached: boolean;
  maxExtensions: number;
  postConnectSyncing: boolean;
  rigUnit: 'F' | 'C'; // SW2-261202+: the rig's display unit (a9 byte 12); 'F' on older rigs
  tempOffset: number;    // SW2-261202+: quick adjust offset in °F for the running session (a9 byte 2)
  // ---- this connection only -------------------------------------------
  // Everything below is wiped the moment a connection starts or drops, so
  // nothing read from one rig can ever be mistaken for the next one's. The
  // social sync reads only these, never a cached copy.
  connectionId: number;        // bumps on every connect AND every disconnect
  linkSerial: string | null;   // c3 serial, received on this connection
  linkName: string | null;     // advertised name, seen on this connection
  linkA3: number;              // a3 packets received on this connection
  linkFirmware: string | null; // Software Revision (0x2a28), e.g. "SW2-260929"
}

export const initialState: DeviceState = {
  connected: false,
  deviceType: null,
  temperature: 0,
  targetTemp: 0,
  heating: false,
  countdown: 0,
  battery: 0,
  profile: 0,
  heatMode: 0,
  profileTemps: {},
  profileModes: {},
  holdActive: false,
  haptic: true,
  brightness: 100,
  autoShutOff: 15,
  charging: false,
  lightMode: 0x1a,
  holdTime: 0,
  profileHoldTimes: {},
  customCurve: [],
  profileCustomCurves: {},
  a3ReceivedCount: 0,
  a9ReceivedCount: 0,
  stats: null,
  sessionExtend: 0,
  sessionMaxReached: false,
  maxExtensions: 0,
  postConnectSyncing: false,
  rigUnit: 'F',
  tempOffset: 0,
  connectionId: 0,
  linkSerial: null,
  linkName: null,
  linkA3: 0,
  linkFirmware: null,
};

type StateCallback = (state: Partial<DeviceState>) => void;

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class CapacitorBluetoothService {
  private deviceId: string | null = null;
  private deviceName: string | null = null;
  private _deviceSerial: string | null = null;

  // Starts a clean slate for one connection. Called after notifications are
  // wired (so a stale characteristic can't refill it) and before the b1 sync
  // that makes the rig send its burst, and again on every disconnect.
  private _connSeq = 0;
  private resetLink(name: string | null = null) {
    this._deviceSerial = null;
    this.updateState({
      connectionId: ++this._connSeq,
      linkSerial: null,
      linkName: name?.trim() || null,
      linkA3: 0,
      linkFirmware: null,
      rigUnit: 'F',
      tempOffset: 0,
      stats: null,
    });
  }

  /**
   * Reads the rig's firmware version (Software Revision, 0x2a28) once per
   * connection, in the background: nothing in the connect flow waits for it.
   * Only lands on the connection it was read for.
   */
  private readFirmware(): void {
    const id = this.state.connectionId;
    const deviceId = this.deviceId;
    const attempt = async (tries: number): Promise<void> => {
      try {
        if (!deviceId) return;
        const v = await BleClient.read(deviceId, DEVICE_INFO_SERVICE, SOFTWARE_REVISION_CHAR);
        const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        const rev = new TextDecoder('utf-8').decode(bytes).replace(/\p{C}/gu, '').trim();
        if (this.state.connectionId === id) this.updateState({ linkFirmware: rev || null });
      } catch (e) {
        // The rig can be busy right after connect; one retry, then give up.
        if (tries > 0 && this.state.connectionId === id) {
          await delay(2000);
          return attempt(tries - 1);
        }
        console.warn('[BLE] could not read firmware version', e);
      }
    };
    void attempt(1);
  }
  private deviceType: 'switch2' | 'switchgo' | null = null;
  private _userDisconnected = false;
  private state: DeviceState = { ...initialState };
  private writeQueue: Promise<boolean> = Promise.resolve(true);
  private stateCallback: StateCallback | null = null;
  private _postConnectTimer: number | null = null;

  // Service/char UUIDs for the connected device
  private svcUuid = SERVICE_UUID;
  private writeUuid = WRITE_CHAR;
  private notifyUuid = NOTIFY_CHAR;

  // Command timestamps — guard a9 handler against overwriting optimistic state
  private _lastStartAt = 0;
  private _lastStopAt = 0;
  private _lastAddTimeAt = 0;
  private readonly CMD_COOLDOWN = 500;

  // Stealth mode
  private stealthMode = false;
  private prevHeating = false;

  // Settings received flag — suppress clobber before first a9
  private settingsReceived = false;

  // Mode/profile change cooldowns
  private modeChangedAt = 0;
  private profileChangedAt = 0;

  // Hold state
  private preHoldMode = 0xc1;
  private preHoldTemp = 480;
  private _holdActive = false;
  private holdEnteredAt = 0;

  // Stats refresh
  private statsRefreshTimer: number | null = null;

  constructor() {
    this.loadProfileData();
    if (this._isIos) {
      App.addListener("appStateChange", s => this._onAppState(s.isActive)).catch(() => {});
    }
  }

  isSupported(): boolean {
    return true;
  }

  hasPermissionsBackend(): boolean {
    return true;
  }

  setStateCallback(callback: StateCallback) {
    this.stateCallback = callback;
  }

  private updateState(partial: Partial<DeviceState>) {
    this.state = { ...this.state, ...partial };
    this.stateCallback?.(partial);
  }

  private loadProfileData() {
    try {
      const modes = localStorage.getItem(PROFILE_MODES_KEY);
      if (modes) this.state.profileModes = JSON.parse(modes);
      const curves = localStorage.getItem('switch2_profile_custom_curves');
      if (curves) {
        const parsed: Record<number, DeviceCurvePoint[]> = JSON.parse(curves);
        for (const k of Object.keys(parsed)) {
          parsed[+k] = parsed[+k].filter(p => p.tempF >= 250);
        }
        this.state.profileCustomCurves = parsed;
      }
      const temps = localStorage.getItem(PROFILE_TEMPS_KEY);
      if (temps) this.state.profileTemps = JSON.parse(temps);
      const holds = localStorage.getItem(PROFILE_HOLD_TIMES_KEY);
      if (holds) this.state.profileHoldTimes = JSON.parse(holds);
    } catch (e) {
      console.error("Failed to load profile data:", e);
    }
  }

  // ===== Auto-connect =====
  // Same rule as the web build: scan for the saved rig, and once it shows up
  // advertising, wait AUTO_CONNECT_SETTLE_MS before connecting. A rig that was
  // just switched on (or just dropped) advertises before it is ready to take a
  // connection. Manual connects skip the wait.
  //
  // The saved id is a MAC address on Android and a per-phone UUID on iOS; both
  // are what a scan result reports, so matching on it is exact. Runs while the
  // toggle is on and nothing else owns the connection; stops on connect,
  // toggle off, a manual Disconnect, or while the connect picker is open.
  private _autoConnectEnabled = false;
  private _autoLoopRunning = false;
  private _autoAttemptRunning = false;
  private _autoTimer: number | null = null;
  private _pickerOpen = false;
  private _scanActive = false;
  private _scanUnsupported = false;
  private static AUTO_CONNECT_SETTLE_MS = 2000;
  // After the rig drops on its own, wait this long before watching for it
  // again (bluetooth.ts does the same in its gattserverdisconnected handler).
  private static RECONNECT_AFTER_DROP_MS = 15000;
  private _droppedAt = 0;
  private _dropWaitTimer: number | null = null;
  // Only used if scanning is unavailable: blind connect attempts this far apart.
  private static AUTO_RETRY_MS = 4000;

  setAutoConnectEnabled(enabled: boolean): void {
    this._autoConnectEnabled = enabled;
    if (enabled) this._startAutoLoop();
    else {
      void this._stopAutoLoop();
      if (!this.state.connected) keepAliveStop();
    }
  }

  startBackgroundScan(): void {
    this._startAutoLoop();
  }

  stopBackgroundScan(): void {
    void this._stopAutoLoop();
  }

  private _autoShouldRun(): boolean {
    return this._autoConnectEnabled
      && !this._userDisconnected
      && !this._pickerOpen
      && !this.state.connected
      && !!localStorage.getItem('switch2_device_id');
  }

  private _startAutoLoop() {
    if (this._autoLoopRunning || !this._autoShouldRun()) return;
    // Keep the app alive while looking, so the rig is found with the app off
    // screen too (Android; a no-op elsewhere or if it's already running).
    keepAliveLooking();
    // iPhone off screen: no background scanning.
    if (this._isIos && !this._appActive) return;
    // Still inside the post-drop wait: come back when it's over. Whoever
    // asks to start the loop meanwhile (settings sync, a cancelled picker)
    // lands here too, so nothing can skip the wait.
    const left = CapacitorBluetoothService.RECONNECT_AFTER_DROP_MS - (Date.now() - this._droppedAt);
    if (left > 0) {
      if (this._dropWaitTimer === null) {
        this._dropWaitTimer = window.setTimeout(() => {
          this._dropWaitTimer = null;
          this._startAutoLoop();
        }, left);
      }
      return;
    }
    this._autoLoopRunning = true;
    void this._watchForRig();
  }

  private async _stopAutoLoop(): Promise<void> {
    this._autoLoopRunning = false;
    if (this._dropWaitTimer !== null) {
      clearTimeout(this._dropWaitTimer);
      this._dropWaitTimer = null;
    }
    if (this._autoTimer !== null) {
      clearTimeout(this._autoTimer);
      this._autoTimer = null;
    }
    await this._stopScan();
  }

  private async _stopScan(): Promise<void> {
    if (!this._scanActive) return;
    this._scanActive = false;
    try { await BleClient.stopLEScan(); } catch { /* ignore */ }
  }

  // Scan until the saved rig advertises, then hand off to the settle wait.
  private async _watchForRig() {
    if (!this._autoLoopRunning) return;
    if (!this._autoShouldRun()) { this._autoLoopRunning = false; return; }
    const storedId = localStorage.getItem('switch2_device_id');
    if (this._scanUnsupported) {
      this._settleThenConnect(CapacitorBluetoothService.AUTO_RETRY_MS);
      return;
    }
    try {
      await BleClient.initialize({ androidNeverForLocation: true });
      if (!this._autoLoopRunning) return;
      let seen = false;
      this._scanActive = true;
      await BleClient.requestLEScan(
        { services: [SERVICE_UUID, SWITCHGO_ADVERTISED_UUID] },
        (result) => {
          if (seen || !this._autoLoopRunning || result.device.deviceId !== storedId) return;
          seen = true;
          void this._stopScan();
          this._settleThenConnect(0);
        },
      );
    } catch {
      // No scanning (permission, adapter): fall back to spaced-out blind
      // connects, which still wait out the settle time each round.
      this._scanActive = false;
      this._scanUnsupported = true;
      this._settleThenConnect(CapacitorBluetoothService.AUTO_RETRY_MS);
    }
  }

  private _settleThenConnect(extraDelayMs: number) {
    if (this._autoTimer !== null) clearTimeout(this._autoTimer);
    this._autoTimer = window.setTimeout(async () => {
      this._autoTimer = null;
      if (!this._autoLoopRunning) return;
      if (!this._autoShouldRun()) { this._autoLoopRunning = false; return; }
      const ok = await this.tryAutoConnect();
      if (ok || !this._autoLoopRunning) { this._autoLoopRunning = false; return; }
      // It didn't take. Go back to watching, so the next try again waits for
      // a fresh advert plus the full settle time.
      this._autoTimer = window.setTimeout(() => {
        this._autoTimer = null;
        void this._watchForRig();
      }, 1000);
    }, extraDelayMs + CapacitorBluetoothService.AUTO_CONNECT_SETTLE_MS);
  }

  private _startPostConnectTimer() {
    if (this._postConnectTimer !== null) {
      clearTimeout(this._postConnectTimer);
    }
    this.updateState({ postConnectSyncing: true });
    this._postConnectTimer = window.setTimeout(() => {
      this._postConnectTimer = null;
      this.updateState({ postConnectSyncing: false });
    }, 7000);
  }

  async tryAutoConnect(): Promise<boolean> {
    if (this._autoAttemptRunning) return false;
    this._autoAttemptRunning = true;
    try {
      return await this._connectSaved(5000, () => true);
    } finally {
      this._autoAttemptRunning = false;
    }
  }

  // Connect to the saved rig and take the link over. `stillWanted` lets a
  // caller that was cancelled while waiting (the iOS background connect)
  // bow out instead of adopting a link nobody asked for any more.
  private async _connectSaved(timeoutMs: number, stillWanted: () => boolean): Promise<boolean> {
    const storedId = localStorage.getItem('switch2_device_id');
    const storedType = localStorage.getItem('switch2_device_type') as 'switch2' | 'switchgo' | null;
    if (!storedId || this.state.connected) return false;
    // Until this attempt adopts the link, its disconnect events belong to no
    // one: letting go of it below must not wipe a connection the picker made.
    let adopted = false;
    const onDisconnect = () => { if (adopted) this.handleDisconnect(); };
    try {
      await BleClient.initialize({ androidNeverForLocation: true });
      this.setDeviceUuids(storedType || 'switch2');
      try {
        // Android: connect straight to the saved MAC address.
        await BleClient.connect(storedId, onDisconnect, { timeout: timeoutMs });
      } catch {
        // iOS only knows a peripheral it has seen this launch. getDevices
        // retrieves it by its saved id, then the connect can go ahead.
        const devices = await BleClient.getDevices([storedId]);
        if (devices.length === 0) return false;
        await BleClient.connect(storedId, onDisconnect, { timeout: timeoutMs });
      }
      // The picker opened or the user gave up while this was in flight:
      // they own the connection now, so let go of this one.
      if (!stillWanted() || this._pickerOpen || this._userDisconnected || !this._autoConnectEnabled || this.state.connected) {
        try { await BleClient.disconnect(storedId); } catch { /* ignore */ }
        return false;
      }
      adopted = true;
      this.deviceId = storedId;
      this.deviceType = storedType || 'switch2';
      // No scan on this path, so no name. Never reuse the last rig's.
      this.deviceName = null;
      await this.setupNotifications();
      this.resetLink(null);
      this.readFirmware();
      this.updateState({ connected: true, deviceType: this.deviceType, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      this._startPostConnectTimer();
      keepAliveConnected(null);
      await this.syncTime();
      return true;
    } catch {
      // Connected but setup failed: drop it so the next attempt starts clean.
      if (adopted) {
        adopted = false;
        try { await BleClient.disconnect(storedId); } catch { /* ignore */ }
        this.deviceId = null;
        this.deviceType = null;
        this.updateState({ connected: false, deviceType: null, postConnectSyncing: false });
      }
      return false;
    }
  }

  // ===== iOS: no auto-connect while the app is off screen =====
  // On iPhone the auto-connect loop (scan, waits, connect) only runs while
  // the app is on screen: leaving the app stops it, coming back starts it
  // again, waits included. An already connected rig stays connected.
  private _isIos = Capacitor.getPlatform() === 'ios';
  private _appActive = true;

  private _onAppState(active: boolean) {
    this._appActive = active;
    if (!active) void this._stopAutoLoop();
    else this._startAutoLoop();
  }

  private setDeviceUuids(type: 'switch2' | 'switchgo') {
    if (type === 'switchgo') {
      this.svcUuid = SWITCHGO_SERVICE_UUID;
      this.writeUuid = SWITCHGO_WRITE_CHAR;
      this.notifyUuid = SWITCHGO_NOTIFY_CHAR;
    } else {
      this.svcUuid = SERVICE_UUID;
      this.writeUuid = WRITE_CHAR;
      this.notifyUuid = NOTIFY_CHAR;
    }
  }

  async connect(deviceType: 'switch2' | 'switchgo'): Promise<boolean> {
    this._pickerOpen = true;
    // The picker scans too; ours has to be off first.
    await this._stopAutoLoop();
    try {
      await BleClient.initialize({ androidNeverForLocation: true });
      this.setDeviceUuids(deviceType);

      const targetUUID = deviceType === 'switchgo'
        ? SWITCHGO_ADVERTISED_UUID
        : SERVICE_UUID;

      const device = await BleClient.requestDevice({
        services: [targetUUID],
        optionalServices: [SWITCHGO_ADVERTISED_UUID, SWITCHGO_SERVICE_UUID, SERVICE_UUID, DEVICE_INFO_SERVICE],
      });

      this.deviceId = device.deviceId;
      this.deviceName = device.name?.trim() || null;
      if (this.deviceName) {
        try {
          localStorage.setItem(`switch2_device_name_${deviceType}`, this.deviceName);
        } catch (_) {}
      }
      this.deviceType = deviceType;

      await BleClient.connect(this.deviceId, () => this.handleDisconnect());
      await this.setupNotifications();
      this.resetLink(this.deviceName);
      this.readFirmware();
      this._userDisconnected = false;
      this.updateState({ connected: true, deviceType, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      await this.syncTime();

      try { localStorage.setItem('switch2_device_id', this.deviceId); } catch (_) {}
      try { localStorage.setItem('switch2_device_type', deviceType); } catch (_) {}
      keepAliveConnected(this.deviceName);

      return true;
    } catch (e) {
      console.error("Capacitor connect failed:", e);
      if (this.deviceId) {
        try { BleClient.disconnect(this.deviceId).catch(() => {}); } catch {}
      }
      this.deviceId = null;
      this.deviceType = null;
      return false;
    } finally {
      this._pickerOpen = false;
      // Picker cancelled or failed: go back to waiting for the saved rig.
      if (!this.state.connected) this._startAutoLoop();
    }
  }

  private handleDisconnect() {
    if (this._userDisconnected) return;
    this.deviceId = null;
    this.deviceType = null;
    this.settingsReceived = false;
    if (this._postConnectTimer !== null) {
      clearTimeout(this._postConnectTimer);
      this._postConnectTimer = null;
    }
    this.updateState({ connected: false, heating: false, deviceType: null, postConnectSyncing: false });
    this.deviceName = null;
    this.resetLink();
    // Rig dropped on its own (died, out of range): after the post-drop wait,
    // watch for it to come back, then the settle wait once it is seen.
    this._droppedAt = Date.now();
    // Keep the background service up while auto-connect waits for the rig;
    // it couldn't be restarted from the background later.
    if (this._autoConnectEnabled) keepAliveWaiting();
    else keepAliveStop();
    this._startAutoLoop();
  }

  private async setupNotifications() {
    await BleClient.startNotifications(
      this.deviceId!,
      this.svcUuid,
      this.notifyUuid,
      (value: DataView) => {
        const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        this.handleNotificationData(data);
      },
    );
  }

  async disconnect(): Promise<void> {
    this._userDisconnected = true;
    keepAliveStop();
    await this._stopAutoLoop();
    if (this.deviceId) {
      try { await BleClient.stopNotifications(this.deviceId, this.svcUuid, this.notifyUuid); } catch { /* ignore */ }
      try { await BleClient.disconnect(this.deviceId); } catch { /* ignore */ }
    }
    this.deviceId = null;
    this.deviceType = null;
    this.settingsReceived = false;
    this.updateState({ connected: false, heating: false, deviceType: null });
    this.deviceName = null;
    this.resetLink();
  }

  private handleNotificationData(data: Uint8Array) {
    if (data.length < 2) return;
    const cmd = data[0];

    // c1/c2 = device name echo, c3 = serial, c4 = model. These arrive in the
    // connect burst, mirroring the d1/d2/d3/d4 writes (c = d - 0x10, the same
    // relationship b3/a3 and ba/aa have).
    //
    // This is the ONLY way to get the serial on the web. GATT 0x2a25 is on the
    // Web Bluetooth blocklist, so Chrome hides it from getCharacteristics()
    // entirely — but this is a vendor characteristic, which no blocklist
    // covers. Confirmed by tapping the official web app's own BLE traffic.
    if (cmd === 0xc3) {
      // [c3, len, ...payload..., c3] — len counts the whole packet.
      const end = Math.min(2 + Math.max(0, data[1] - 3), data.length - 1);
      const serial = new TextDecoder()
        .decode(data.subarray(2, end))
        .replace(/\p{C}/gu, '')
        .trim();
      if (serial) {
        this._deviceSerial = serial;
        this.updateState({ linkSerial: serial });
        try {
          localStorage.setItem(
            `switch2_device_serial_${this.state.deviceType ?? 'unknown'}`,
            serial,
          );
        } catch { /* private mode */ }
      }
      return;
    }


    if (cmd === 0xa9 && data.length >= 17) {
      // Just changed a setting? The rig may still echo the old values for a
      // moment; keep ours so the next b9 doesn't write the old ones back.
      // Never on this connection's FIRST a9: until then ours are only the
      // placeholders from before connect, and the rig's are the real ones.
      const settingsEcho = this.settingsReceived && (Date.now() - this._lastSettingsAt) < this.SETTINGS_ECHO_MS;
      this.settingsReceived = true;
      const a9ReceivedCount = this.state.a9ReceivedCount + 1;
      const newProfile = data[3];
      const lightMode = settingsEcho ? this.state.lightMode : data[6];
      const isHeating = data[7] === 0xaa;
      const autoShutOff = settingsEcho ? this.state.autoShutOff : data[8];
      const a9Mode = data.length >= 10 ? data[9] : 0;
      // SW2-261202+: byte 12 is the rig's unit, and the live temp comes in
      // whole °C when it's 0x0c; byte 2 is the quick adjust offset (signed °F).
      // Older firmware: read exactly as before.
      const fwDate = firmwareDate(this.state.linkFirmware);
      const newFw = isDec2026(fwDate);
      const rawTemp = (data[10] << 8) | data[11];
      const tempInC = data[12] === UNIT_C && (fwDate === null || newFw);
      const temperature = tempInC && rawTemp > 0 ? fahrenheitOfC(rawTemp) : rawTemp;
      const rigUnit: 'F' | 'C' = !newFw ? 'F' : settingsEcho ? this.state.rigUnit : (data[12] === UNIT_C ? 'C' : 'F');
      const recentNudge = (Date.now() - this._lastNudgeAt) < this.NUDGE_ECHO_MS;
      const tempOffset = !newFw ? 0 : recentNudge ? this.state.tempOffset : toSigned8(data[2]);
      const countdown = data[13];
      const haptic = settingsEcho ? this.state.haptic : data[14] === 0xaa;
      const sessionExtend = data.length >= 16 ? data[15] : this.state.sessionExtend;
      const battery = data[16];
      const charging = data.length >= 18 ? data[17] === 0xaa : false;
      const brightness = (!this.stealthMode && !settingsEcho && data.length >= 19)
        ? data[18]
        : this.state.brightness;

      // Guard: stale a9 echoes
      const now = Date.now();
      const recentStart = (now - this._lastStartAt) < this.CMD_COOLDOWN;
      const recentStop = (now - this._lastStopAt) < this.CMD_COOLDOWN;
      const recentAdd = (now - this._lastAddTimeAt) < this.CMD_COOLDOWN;
      const effectiveHeating =
        (!isHeating && recentStart) ? true :
        (!isHeating && recentAdd) ? true :
        (isHeating && recentStop) ? false :
        isHeating;

      const updates: Partial<DeviceState> = {
        lightMode,
        heating: effectiveHeating,
        autoShutOff,
        temperature,
        countdown,
        haptic,
        battery,
        charging,
        brightness,
        sessionExtend,
        rigUnit,
        tempOffset,
        connected: true,
        a9ReceivedCount,
      };

      if (recentAdd) {
        delete updates.countdown;
        delete updates.sessionExtend;
      }

      if (!recentAdd && countdown >= 90 && !this.state.sessionMaxReached) {
        updates.sessionMaxReached = true;
      }

      // Mode/profile handling (same as bluetooth.ts)
      const modeCooldown = (Date.now() - this.modeChangedAt) < 2000;
      const profileCooldown = (Date.now() - this.profileChangedAt) < 2000;
      const validModes = [0xa1, 0xb1, 0xc1, 0xd1, 0xe1, 0xf1];

      if (!profileCooldown || newProfile === this.state.profile) {
        if (!modeCooldown && newProfile >= 1 && newProfile <= 5 && validModes.includes(a9Mode)) {
          const profileModes = { ...this.state.profileModes, [newProfile]: a9Mode };
          updates.profileModes = profileModes;
          try { localStorage.setItem(PROFILE_MODES_KEY, JSON.stringify(profileModes)); } catch (_) {}
          if (!this._holdActive && newProfile === this.state.profile) updates.heatMode = a9Mode;
        } else if (!modeCooldown && !this._holdActive && newProfile === this.state.profile) {
          const storedMode = this.state.profileModes[newProfile];
          if (storedMode) updates.heatMode = storedMode;
        }

        if (newProfile !== this.state.profile && !this._holdActive) {
          updates.profile = newProfile;
          if (this.state.profileTemps[newProfile]) {
            updates.targetTemp = this.state.profileTemps[newProfile];
          }
          // Always assign — see the note in bluetooth.ts. An unset curve has
          // to clear the old one, not inherit it.
          updates.customCurve = this.state.profileCustomCurves[newProfile] ?? [];
        } else {
          updates.profile = newProfile;
        }
      }

      // Stealth detection
      const justStarted = !this.prevHeating && isHeating;
      const justFinished = this.prevHeating && !isHeating;
      this.prevHeating = isHeating;

      // Init session counters on any heating start — covers device-triggered fire
      // (physical button / device panel) where startHeat()/stealthFire() never ran.
      if (justStarted) {
        updates.sessionExtend = 0;
        updates.sessionMaxReached = false;
        const baseSession = this.state.holdTime || countdown || 0;
        updates.maxExtensions = Math.max(0, Math.floor((90 - baseSession) / 10));
      }

      this.updateState(updates);

      if (this.stealthMode) {
        if (justStarted) {
          this.setBrightness(100).catch(console.error);
        } else if (justFinished) {
          this.setBrightness(0).catch(console.error);
        }
      }

      // Stats refresh after heating ends
      if (justFinished && !this._holdActive) {
        if (this.statsRefreshTimer) clearTimeout(this.statsRefreshTimer);
        this.statsRefreshTimer = window.setTimeout(() => {
          this.statsRefreshTimer = null;
          this.requestStatsRefresh();
        }, 2000);
      } else if (justStarted && this.statsRefreshTimer) {
        clearTimeout(this.statsRefreshTimer);
        this.statsRefreshTimer = null;
      }

      // Hold cleanup
      const holdProtected = this.holdEnteredAt > 0 && (Date.now() - this.holdEnteredAt) < 3000;
      if (justFinished && this._holdActive && !holdProtected) {
        const prevMode = this.preHoldMode;
        const prevTemp = this.preHoldTemp;
        this.holdEnteredAt = 0;
        this._holdActive = false;
        this.updateState({ holdActive: false, heatMode: prevMode, targetTemp: prevTemp });
        this.writeModePacket(prevMode).catch(console.error);
        this.writeTempPacket(prevTemp, this.state.profile || 1).catch(console.error);
      }
    } else if (cmd === 0xa7 && data.length >= 6) {
      const a7Profile = data[2];
      const holdTime = data[4];
      if (a7Profile >= 1 && a7Profile <= 5 && holdTime >= 1 && holdTime <= 90) {
        const profileHoldTimes = { ...this.state.profileHoldTimes, [a7Profile]: holdTime };
        const updates: Partial<DeviceState> = { profileHoldTimes };
        if (a7Profile === this.state.profile) updates.holdTime = holdTime;
        this.updateState(updates);
      }
    } else if (cmd === 0xa2 && data.length >= 8) {
      const totalLen = data.length;
      if (totalLen === 19 && data[data.length - 1] === 0xa2) {
        const favTemp = (data[2] << 8) | data[3];
        const totalCycles = (data[6] << 8) | data[7];
        const mostInDay = (data[8] << 8) | data[9];
        const chargeCycles = (data[10] << 8) | data[11];
        const favProfile = data[12];
        const favHold = data[17];
        if (favTemp >= 200 && favTemp <= 700 && totalCycles > 0) {
          this.updateState({
            stats: {
              favoriteTempF: favTemp,
              totalHeatingCycles: totalCycles,
              mostCyclesInADay: mostInDay,
              totalChargeCycles: chargeCycles,
              favoriteHeatingProfile: favProfile,
              favoriteHoldTime: favHold,
              totalTimeSeconds: this.state.stats?.totalTimeSeconds ?? 0,
            },
          });
        }
      } else if (totalLen === 11 && data[data.length - 1] === 0xa2) {
        const totalSecs = (data[2] << 24) | (data[3] << 16) | (data[4] << 8) | data[5];
        if (totalSecs > 0) {
          this.updateState({
            stats: {
              ...(this.state.stats ?? {
                favoriteTempF: 0, totalHeatingCycles: 0, mostCyclesInADay: 0,
                totalChargeCycles: 0, favoriteHeatingProfile: 0, favoriteHoldTime: 0,
              }),
              totalTimeSeconds: totalSecs,
            },
          });
        }
      }
    } else if (cmd === 0xa3 && data.length >= 5) {
      const profile = data[2];
      const temp = (data[3] << 8) | data[4];
      const profileTemps = { ...this.state.profileTemps, [profile]: temp };
      const updates: Partial<DeviceState> = {
        profileTemps,
        a3ReceivedCount: this.state.a3ReceivedCount + 1,
        linkA3: this.state.linkA3 + 1,
      };
      if (profile === this.state.profile && !this._holdActive) {
        updates.targetTemp = temp;
      }
      try { localStorage.setItem(PROFILE_TEMPS_KEY, JSON.stringify(profileTemps)); } catch (_) {}
      this.updateState(updates);
    } else if (cmd === 0xa5 && data.length >= 4) {
      const modeCooldown = (Date.now() - this.modeChangedAt) < 2000;
      if (modeCooldown) return;
      const profile = data[2];
      const mode = data[3];
      if (profile < 1 || profile > 5) return;
      const profileModes = { ...this.state.profileModes, [profile]: mode };
      try { localStorage.setItem(PROFILE_MODES_KEY, JSON.stringify(profileModes)); } catch (_) {}
      const modeUpdate: Partial<DeviceState> = { profileModes };
      if (profile === this.state.profile && !this._holdActive) modeUpdate.heatMode = mode;
      this.updateState(modeUpdate);
    } else if (cmd === 0xaa && data.length >= 19) {
      const profile = data[2];
      const parse = (off: number): DeviceCurvePoint | null => {
        const tempF = (data[off] << 8) | data[off + 1];
        const timeSecs = data[off + 4];
        return (tempF >= 250 && tempF <= 650 && timeSecs <= 90) ? { tempF, timeSecs } : null;
      };
      const pts123: DeviceCurvePoint[] = [];
      const p1 = parse(3); if (p1) pts123.push(p1);
      const p2 = parse(8); if (p2) pts123.push(p2);
      const p3 = parse(13); if (p3) pts123.push(p3);
      const existing = this.state.profileCustomCurves[profile] || [];
      const combined = [...pts123, ...existing.slice(3)];
      const profileCurves = { ...this.state.profileCustomCurves, [profile]: combined };
      const updates: Partial<DeviceState> = { profileCustomCurves: profileCurves };
      if (profile === this.state.profile) updates.customCurve = combined;
      this.updateState(updates);
    } else if (cmd === 0xab && data.length >= 19) {
      const profile = data[2];
      const parse = (off: number): DeviceCurvePoint | null => {
        const tempF = (data[off] << 8) | data[off + 1];
        const timeSecs = data[off + 4];
        return (tempF >= 250 && tempF <= 650 && timeSecs <= 90) ? { tempF, timeSecs } : null;
      };
      const pts456: DeviceCurvePoint[] = [];
      const p4 = parse(3); if (p4) pts456.push(p4);
      const p5 = parse(8); if (p5) pts456.push(p5);
      const p6 = parse(13); if (p6) pts456.push(p6);
      const existing = this.state.profileCustomCurves[profile] || [];
      const combined = [...existing.slice(0, 3), ...pts456];
      const profileCurves = { ...this.state.profileCustomCurves, [profile]: combined };
      const updates: Partial<DeviceState> = { profileCustomCurves: profileCurves };
      if (profile === this.state.profile) updates.customCurve = combined;
      this.updateState(updates);
    }
  }

  /**
   * The rig's serial number, as it reports it over the vendor protocol.
   *
   * Captured from the c3 notification in the connect burst, NOT from GATT.
   * The standard Serial Number String (0x2a25) is on the Web Bluetooth
   * blocklist, so Chrome hides it from getCharacteristics() outright; the
   * vendor packet is not blocklisted, and it is what the official web app
   * reads too — confirmed by tapping its own BLE traffic.
   *
   * Unlike the advertised name this never changes, and unlike the MAC it is
   * readable on web as well as native, which is what lets two identical rigs
   * be told apart.
   *
   * Only ever hashed before it leaves the device — see socialDevices.
   */
  async getDeviceSerial(): Promise<string | null> {
    // This connection's serial or nothing. See the web service.
    return this._deviceSerial;
  }

  /**
   * The rig's own stored name.
   *
   * Captured from the scan result at connect time and cached, so it survives
   * an auto-connect that reuses a stored device id and never saw a scan.
   */
  async getDeviceName(): Promise<string | null> {
    // Per rig type, so a Go and a Switch 2 don't overwrite each other.
    const key = `switch2_device_name_${this.state.deviceType ?? 'unknown'}`;
    const live = this.deviceName?.trim();
    if (live) {
      try { localStorage.setItem(key, live); } catch { /* ignore */ }
      return live;
    }
    try {
      return localStorage.getItem(key) || null;
    } catch {
      return null;
    }
  }

  /**
   * Renames the rig. Two packets 100ms apart, 29 characters total:
   *   d1 0x14  [d1, 14, name[0..16]  (17 bytes), d1]
   *   d2 0x0f  [d2, 0f, name[17..28] (12 bytes), d2]
   * Characters past the end of the string zero-fill.
   *
   * The advertised name does not refresh until the rig reconnects, so the UI
   * shows the new name optimistically rather than reading it straight back.
   */
  async setDeviceName(name: string): Promise<boolean> {
    const chars = Array.from(name).slice(0, 29);
    const at = (i: number) => chars[i] ? chars[i].charCodeAt(0) & 0xff : 0;

    const first: number[] = [0xd1, 0x14];
    for (let i = 0; i <= 16; i++) first.push(at(i));
    first.push(0xd1);

    const second: number[] = [0xd2, 0x0f];
    for (let i = 17; i <= 28; i++) second.push(at(i));
    second.push(0xd2);

    const ok = await this.write(first);
    if (!ok) return false;
    await new Promise(r => setTimeout(r, 100));
    const done = await this.write(second);
    if (done) {
      const key = `switch2_device_name_${this.state.deviceType ?? 'unknown'}`;
      try { localStorage.setItem(key, name.slice(0, 29)); } catch { /* ignore */ }
    }
    return done;
  }

  private async write(data: number[]): Promise<boolean> {
    if (!this.deviceId) return false;

    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await BleClient.write(
          this.deviceId!,
          this.svcUuid,
          this.writeUuid,
          numbersToDataView(data),
        );
        return true;
      } catch (error) {
        console.error("Capacitor write failed:", error);
        return false;
      }
    });

    return this.writeQueue;
  }

  /** How long after we change a setting an a9 still reporting the old value is ignored. */
  private readonly SETTINGS_ECHO_MS = 1500;
  // A quick adjust press: a9 may still echo the old offset for a moment.
  private readonly NUDGE_ECHO_MS = 1500;
  private _lastNudgeAt = 0;
  private _lastSettingsAt = 0;

  /**
   * Resolves true once this connection's first a9 has arrived (so the rig's
   * real settings are known), false if it doesn't within a few seconds or the
   * connection changes. Normally instant: a9 is part of the connect burst.
   */
  private async settingsReady(timeoutMs = 3000): Promise<boolean> {
    if (this.settingsReceived) return true;
    const id = this.state.connectionId;
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await delay(50);
      if (!this.state.connected || this.state.connectionId !== id) return false;
      if (this.settingsReceived) return true;
    }
    console.warn("[BLE] rig hasn't reported its settings yet; not sending b9 with guessed values");
    return false;
  }

  /** The only way a b9 goes out. Waits for real settings, never guesses. */
  private async writeB9(heat: boolean, extendCount: number, over: { profile?: number; brightness?: number; offset?: number } = {}): Promise<boolean> {
    if (!(await this.settingsReady())) return false;
    return this.write(this.buildB9(heat, extendCount, over));
  }


  /**
   * Every b9 carries ALL the rig's settings (light mode, auto off, haptics,
   * brightness) along with fire/profile. So a b9 can only be built from
   * settings the rig itself reported on this connection (a9). There are no
   * fallback values: guessing used to write auto off = 15 and the default
   * light mode/haptics/brightness over the user's own settings whenever
   * something (stealth fire's brightness on connect) wrote before the first
   * a9 arrived. Callers go through writeB9(), which waits for that a9.
   */
  private buildB9(heat: boolean, extendCount: number, over: { profile?: number; brightness?: number; offset?: number } = {}): number[] {
    const lightMode   = this.state.lightMode;
    const brightness  = over.brightness ?? this.state.brightness;
    const haptic      = this.state.haptic;
    const autoShutOff = this.state.autoShutOff;
    const ec = Math.max(0, Math.min(9, extendCount || 0));
    // SW2-261202+ only: byte 9 is the rig's unit (older firmware: always F,
    // as before), byte 14 the quick adjust offset (older firmware: 0).
    const newFw = isDec2026(firmwareDate(this.state.linkFirmware));
    const offset = Math.max(-NUDGE_MAX_F, Math.min(NUDGE_MAX_F, over.offset ?? (this.state.heating ? this.state.tempOffset : 0)));
    return [
      0xb9, 0x14, 0x00,
      over.profile ?? (this.state.profile || 1),
      0x00, 0x01,
      lightMode,
      0x01,
      autoShutOff,
      newFw && this.state.rigUnit === 'C' ? UNIT_C : UNIT_F,
      heat ? 0xaa : 0x00,
      haptic ? 0xaa : 0x00,
      ec,
      brightness,
      newFw ? fromSigned8(offset) : 0x00,
      0x00, 0x00, 0x00, 0x00,
      0xb9,
    ];
  }

  private async syncTime(): Promise<void> {
    const now = new Date();
    await this.write([
      0xb1, 0x09,
      (now.getFullYear() >> 8) & 0xff,
      now.getFullYear() & 0xff,
      now.getMonth() + 1,
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      0xb1,
    ]);
  }

  private requestStatsRefresh(): void {
    if (!this.deviceId) return;
    const now = new Date();
    this.write([
      0xb1, 0x09,
      (now.getFullYear() >> 8) & 0xff, now.getFullYear() & 0xff,
      now.getMonth() + 1, now.getDate(),
      now.getHours(), now.getMinutes(),
      0xb1,
    ]).catch(() => {});
  }

  private writeModePacket(mode: number): Promise<boolean> {
    this.modeChangedAt = Date.now();
    return this.write([0xb5, 0x05, 0x01, mode, 0xb5]);
  }

  private writeTempPacket(tempF: number, profile?: number): Promise<boolean> {
    const p = profile ?? this.state.profile ?? 1;
    const clamped = Math.max(250, Math.min(650, tempF));
    const sync = celsiusOfF(clamped); // the rig stores °C next to °F
    return this.write([
      0xb3, 0x08, p,
      (clamped >> 8) & 0xff, clamped & 0xff,
      (sync >> 8) & 0xff, sync & 0xff,
      0xb3,
    ]);
  }

  // ---- Public API ----

  async setTemperature(temp: number): Promise<boolean> {
    const clamped = Math.max(250, Math.min(650, temp));
    this.updateState({ targetTemp: clamped });
    return this.writeTempPacket(clamped);
  }

  async setProfile(profile: number): Promise<boolean> {
    const updates: Partial<DeviceState> = { profile };
    if (this.state.profileTemps[profile]) {
      updates.targetTemp = this.state.profileTemps[profile];
    }
    const storedMode = this.state.profileModes[profile];
    if (storedMode) updates.heatMode = storedMode;
    updates.customCurve = this.state.profileCustomCurves[profile] ?? [];
    this.profileChangedAt = Date.now();
    this.updateState(updates);
    return this.writeB9(this.state.heating, this.state.sessionExtend, { profile });
  }

  async setHeatMode(mode: number): Promise<boolean> {
    const profile = this.state.profile || 1;
    const profileModes = { ...this.state.profileModes, [profile]: mode };
    this.updateState({ heatMode: mode, profileModes });
    try { localStorage.setItem(PROFILE_MODES_KEY, JSON.stringify(profileModes)); } catch (_) {}
    this.modeChangedAt = Date.now();
    return this.write([0xb5, 0x05, profile, mode, 0xb5]);
  }

  async setProfileMode(profile: number, mode: number): Promise<boolean> {
    const profileModes = { ...this.state.profileModes, [profile]: mode };
    this.updateState({ profileModes });
    if (profile === this.state.profile) {
      this.updateState({ heatMode: mode });
    }
    this.modeChangedAt = Date.now();
    return this.write([0xb5, 0x05, profile, mode, 0xb5]);
  }

  async setCustomCurve(points: DeviceCurvePoint[]): Promise<boolean> {
    const profile = this.state.profile || 1;
    const active = points.filter(p => p.tempF >= 250).slice(0, 6);
    const profileCustomCurves = { ...this.state.profileCustomCurves, [profile]: active };
    this.updateState({ heatMode: 0xf1, customCurve: active, profileCustomCurves });
    try { localStorage.setItem('switch2_profile_custom_curves', JSON.stringify(profileCustomCurves)); } catch (_) {}

    const mkPt = (pt: DeviceCurvePoint): number[] => {
      const f = Math.max(250, Math.min(650, pt.tempF));
      const t = Math.max(0, Math.min(90, pt.timeSecs));
      const c = celsiusOfF(f);
      return [(f >> 8) & 0xff, f & 0xff, (c >> 8) & 0xff, c & 0xff, t];
    };
    const zero = [0, 0, 0, 0, 0];
    const get = (i: number): number[] => i < active.length ? mkPt(active[i]) : zero;

    await this.write([0xb5, 0x05, profile, 0xf1, 0xb5]);
    await delay(100);
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await delay(100);
    return this.write([0xbb, 0x13, profile, ...get(3), ...get(4), ...get(5), 0xbb]);
  }

  async setProfileCustomCurve(profile: number, points: DeviceCurvePoint[]): Promise<boolean> {
    const active = points.filter(p => p.tempF >= 250).slice(0, 6);
    const profileCustomCurves = { ...this.state.profileCustomCurves, [profile]: active };
    const updates: Partial<DeviceState> = { profileCustomCurves };
    if (profile === this.state.profile) {
      updates.heatMode = 0xf1;
      updates.customCurve = active;
    }
    this.updateState(updates);
    try { localStorage.setItem('switch2_profile_custom_curves', JSON.stringify(profileCustomCurves)); } catch (_) {}

    const mkPt = (pt: DeviceCurvePoint): number[] => {
      const f = Math.max(250, Math.min(650, pt.tempF));
      const t = Math.max(0, Math.min(90, pt.timeSecs));
      const c = celsiusOfF(f);
      return [(f >> 8) & 0xff, f & 0xff, (c >> 8) & 0xff, c & 0xff, t];
    };
    const zero = [0, 0, 0, 0, 0];
    const get = (i: number): number[] => i < active.length ? mkPt(active[i]) : zero;

    await this.write([0xb5, 0x05, profile, 0xf1, 0xb5]);
    await delay(100);
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await delay(100);
    return this.write([0xbb, 0x13, profile, ...get(3), ...get(4), ...get(5), 0xbb]);
  }

  async startHeat(): Promise<boolean> {
    this._lastStartAt = Date.now();
    const startHold = this.state.holdTime || 0;
    const maxExt = Math.max(0, Math.floor((90 - startHold) / 10));
    const prevState = { heating: this.state.heating, countdown: this.state.countdown, sessionExtend: this.state.sessionExtend, sessionMaxReached: this.state.sessionMaxReached, maxExtensions: this.state.maxExtensions };
    this.updateState({ heating: true, countdown: startHold, sessionExtend: 0, sessionMaxReached: false, maxExtensions: maxExt, tempOffset: 0 });
    const ok = await this.writeB9(true, 0, { offset: 0 });
    if (!ok) this.updateState(prevState);
    return ok;
  }

  async stopHeat(): Promise<boolean> {
    this._lastStopAt = Date.now();
    const prevOffset = this.state.tempOffset; // the stop carries it, like the official app's
    const prevState = { heating: this.state.heating, countdown: this.state.countdown, sessionExtend: this.state.sessionExtend };
    this.updateState({ heating: false, countdown: 0, sessionExtend: 0 });
    const ok = await this.writeB9(false, 0, { offset: prevOffset });
    if (!ok) this.updateState(prevState);
    return ok;
  }

  async addTime(): Promise<boolean> {
    if (this.state.sessionMaxReached || this.state.sessionExtend >= this.state.maxExtensions) return false;
    this._lastAddTimeAt = Date.now();
    const currentExtend = this.state.sessionExtend || 0;
    const newExtend = Math.min(currentExtend + 1, this.state.maxExtensions);
    this.updateState({
      countdown: Math.min(90, this.state.countdown + 10),
      sessionExtend: newExtend,
    });
    return this.writeB9(true, newExtend);
  }

  async fire(): Promise<boolean> {
    return this.writeB9(!this.state.heating, this.state.sessionExtend);
  }

  async stealthFire(): Promise<boolean> {
    this._lastStartAt = Date.now();
    const startHold = this.state.holdTime || 0;
    const maxExt = Math.max(0, Math.floor((90 - startHold) / 10));
    this.updateState({ heating: true, countdown: startHold, sessionExtend: 0, sessionMaxReached: false, maxExtensions: maxExt, tempOffset: 0 });
    // Full brightness for this one packet only; the shown brightness is untouched.
    return this.writeB9(true, 0, { brightness: 100, offset: 0 });
  }

  setStealthMode(enabled: boolean): void {
    this.stealthMode = enabled;
  }

  async toggleHold(): Promise<void> {
    if (!this.state.heating) return;
    const profile = this.state.profile || 1;

    if (!this.state.holdActive) {
      this.preHoldMode = this.state.heatMode;
      this.preHoldTemp = this.state.targetTemp;
      const lockTemp = this.state.temperature;

      this.holdEnteredAt = Date.now();
      this._holdActive = true;
      this.updateState({ holdActive: true, heatMode: 0xa1, targetTemp: lockTemp });

      await this.writeB9(false, 0);
      await delay(500);
      await this.writeModePacket(0xa1);
      await delay(200);
      await this.writeTempPacket(lockTemp, profile);
      await delay(200);
      this.updateState({ tempOffset: 0 });
      await this.writeB9(true, 0, { offset: 0 });
    } else {
      this.holdEnteredAt = 0;
      this._holdActive = false;
      const prevMode = this.preHoldMode;
      const prevTemp = this.preHoldTemp;

      this.updateState({ holdActive: false, heatMode: prevMode, targetTemp: prevTemp });

      await this.writeB9(false, 0);
      await delay(500);
      await this.writeModePacket(prevMode);
      await delay(200);
      await this.writeTempPacket(prevTemp, profile);
    }
  }

  async setHaptic(enabled: boolean): Promise<boolean> {
    this._lastSettingsAt = Date.now();
    this.updateState({ haptic: enabled });
    return this.writeB9(this.state.heating, this.state.sessionExtend);
  }

  async setBrightness(val: number): Promise<boolean> {
    this._lastSettingsAt = Date.now();
    this.updateState({ brightness: val });
    return this.writeB9(this.state.heating, this.state.sessionExtend);
  }

  async setLightMode(val: number): Promise<boolean> {
    this._lastSettingsAt = Date.now();
    this.updateState({ lightMode: val });
    return this.writeB9(this.state.heating, this.state.sessionExtend);
  }

  /** SW2-261202+: the rig's own display unit (b9 byte 9). Older rigs: no-op. */
  async setRigUnit(unit: 'F' | 'C'): Promise<boolean> {
    if (!isDec2026(firmwareDate(this.state.linkFirmware))) return false;
    this._lastSettingsAt = Date.now();
    this.updateState({ rigUnit: unit });
    return this.writeB9(this.state.heating, this.state.sessionExtend);
  }

  /**
   * SW2-261202+ quick adjust: shift the running session 5 °F up or down, to
   * ±50 °F. b9 byte 14 carries the TOTAL offset, not the change, the same as
   * the official app. Refused (false) on older firmware, when not heating,
   * during hold, or past the limit.
   */
  async nudgeTemp(dir: 1 | -1): Promise<boolean> {
    if (!isDec2026(firmwareDate(this.state.linkFirmware)) || !this.state.heating || this._holdActive) return false;
    const prev = this.state.tempOffset;
    const next = prev + dir * NUDGE_STEP_F;
    if (Math.abs(next) > NUDGE_MAX_F) return false;
    this._lastNudgeAt = Date.now();
    this.updateState({ tempOffset: next });
    const ok = await this.writeB9(true, this.state.sessionExtend, { offset: next });
    if (!ok) this.updateState({ tempOffset: prev });
    return ok;
  }

  async setAutoShutOff(mins: number): Promise<boolean> {
    this._lastSettingsAt = Date.now();
    this.updateState({ autoShutOff: mins });
    return this.writeB9(this.state.heating, this.state.sessionExtend);
  }

  async startClean(): Promise<boolean> {
    return this.write([0xc6, 0x04, 0xaa, 0xc6]);
  }

  async stopClean(): Promise<boolean> {
    return this.write([0xc6, 0x04, 0x00, 0xc6]);
  }

  async setProfileTemperature(profile: number, temp: number): Promise<boolean> {
    if (profile < 1 || profile > 5) {
      console.error("Profile must be 1-5");
      return false;
    }

    const clamped = Math.max(250, Math.min(650, temp));
    const profileTemps = { ...this.state.profileTemps, [profile]: clamped };
    const updates: Partial<DeviceState> = { profileTemps };
    if (profile === this.state.profile && !this._holdActive) updates.targetTemp = clamped;
    this.updateState(updates);
    try { localStorage.setItem(PROFILE_TEMPS_KEY, JSON.stringify(profileTemps)); } catch (_) {}

    const sync = celsiusOfF(clamped); // the rig stores °C next to °F

    return this.write([
      0xb3, 0x08, profile,
      (clamped >> 8) & 0xff, clamped & 0xff,
      (sync >> 8) & 0xff, sync & 0xff,
      0xb3,
    ]);
  }

  async setHoldTime(seconds: number, profile?: number): Promise<boolean> {
    const clamped = Math.max(0, Math.min(90, seconds));
    const p = profile ?? this.state.profile ?? 1;
    const profileHoldTimes = { ...this.state.profileHoldTimes, [p]: clamped };
    const updates: Partial<DeviceState> = { profileHoldTimes };
    if (p === this.state.profile) updates.holdTime = clamped;
    this.updateState(updates);
    try { localStorage.setItem(PROFILE_HOLD_TIMES_KEY, JSON.stringify(profileHoldTimes)); } catch (_) {}
    return this.write([0xb7, 0x06, p, (clamped >> 8) & 0xff, clamped & 0xff, 0xb7]);
  }

  getState(): DeviceState {
    return this.state;
  }
}

export const bluetoothService = new CapacitorBluetoothService();
