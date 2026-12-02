import { DEC2026_FIRMWARE, isDec2026, UNIT_C, UNIT_F, celsiusOfF, fahrenheitOfC, toSigned8, fromSigned8, NUDGE_STEP_F, NUDGE_MAX_F } from "./rigUnits";
// BLE UUIDs
// Switch 2
const SERVICE_UUID = "0000fee7-0000-1000-8000-00805f9b34fb";
const WRITE_CHAR_UUID = "0000fec1-0000-1000-8000-00805f9b34fb";
const NOTIFY_CHAR_UUID = "0000fec2-0000-1000-8000-00805f9b34fb";
// Switch Go (Skrunk Go) — advertised service UUID
const SWITCHGO_ADVERTISED_UUID = "000055e4-0000-1000-8000-00805f9b34fb";
// Switch Go (Skrunk Go) — data service & characteristics
const SWITCHGO_SERVICE_UUID = "55535343-fe7d-4ae5-8fa9-9fafd205e455";
const SWITCHGO_WRITE_UUID = "49535343-8841-43f4-a8d4-ecbe34729bb3";
const SWITCHGO_NOTIFY_UUID = "49535343-1e4d-4bd9-ba61-23c647249616";

// Standard Device Information Service. Kept in optionalServices for model
// and firmware strings; the SERIAL is NOT read from here. 0x2a25 is on the
// Web Bluetooth blocklist and Chrome omits it from getCharacteristics()
// entirely — the serial arrives on the vendor c3 notification instead.
const DEVICE_INFO_SERVICE = "0000180a-0000-1000-8000-00805f9b34fb";
// Software Revision String: the firmware version, e.g. "SW2-260929".
const SOFTWARE_REVISION_CHAR = "00002a28-0000-1000-8000-00805f9b34fb";

// Auto-connect waits this long after the rig is first seen advertising before
// connecting. A rig that was just switched on advertises before it is ready to
// take a connection. Manual connects skip it.
const AUTO_CONNECT_SETTLE_MS = 2000;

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

/**
 * Whether a rig on this firmware (build date, null = not read yet) can use a
 * light mode. Unknown firmware gets only the modes with no firmware rule.
 */
export function lightModeUsable(m: { minFirmware?: number; maxFirmware?: number }, fw: number | null): boolean {
  if (m.minFirmware && !(fw !== null && fw >= m.minFirmware)) return false;
  if (m.maxFirmware && fw !== null && fw >= m.maxFirmware) return false;
  return true;
}

export const HEAT_MODES = [0xa1, 0xb1, 0xc1, 0xd1, 0xe1, 0xf1] as const;

export interface DeviceCurvePoint {
  tempF: number;  // 250–650°F
  timeSecs: number; // 0–90s
}

export interface DeviceStats {
  favoriteTempF: number;
  totalHeatingCycles: number;
  mostCyclesInADay: number;
  totalChargeCycles: number;
  favoriteHeatingProfile: number;
  favoriteHoldTime: number;
  totalTimeSeconds: number;
}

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
  a3ReceivedCount: number; // fresh a3 packets received since last connect
  a9ReceivedCount: number; // fresh a9 packets received since last connect
  stats: DeviceStats | null;
  sessionExtend: number; // 0-9, number of +10s extensions applied
  sessionMaxReached: boolean; // true if countdown hit 90 at any point this session
  maxExtensions: number; // max +10 presses allowed this session
  postConnectSyncing: boolean; // true for ~4s after connect — BLE stack still settling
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
  holdTime: 0, // 0 = not yet read from device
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

class BluetoothService {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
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
    const server = this.server;
    const attempt = async (tries: number): Promise<void> => {
      try {
        if (!server?.connected) return;
        const svc = await server.getPrimaryService(DEVICE_INFO_SERVICE);
        const ch = await svc.getCharacteristic(SOFTWARE_REVISION_CHAR);
        const v = await ch.readValue();
        const rev = new TextDecoder('utf-8').decode(v.buffer).replace(/\p{C}/gu, '').trim();
        if (this.state.connectionId === id) this.updateState({ linkFirmware: rev || null });
      } catch (e) {
        // The rig can be busy right after connect; one retry, then give up.
        if (tries > 0 && this.state.connectionId === id) {
          await this.delay(2000);
          return attempt(tries - 1);
        }
        console.warn('[BLE] could not read firmware version', e);
      }
    };
    void attempt(1);
  }
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
  private _boundHandleNotification: (event: Event) => void;
  private _disconnectHandler: ((event: Event) => void) | null = null;

  private setupDisconnectHandler(dev: BluetoothDevice) {
    // Remove stale handler to prevent accumulation across reconnect cycles
    if (this._disconnectHandler) {
      try { this.device?.removeEventListener("gattserverdisconnected", this._disconnectHandler); } catch {}
    }
    this._disconnectHandler = () => {
      this.stopHealthCheck();
      if (this._postConnectTimer !== null) {
        clearTimeout(this._postConnectTimer);
        this._postConnectTimer = null;
      }
      this.updateState({ connected: false, heating: false, deviceType: null, postConnectSyncing: false });
      this.resetLink();
      if (this._userDisconnected) return;
      if (!this._autoConnectEnabled) return;
      this._foundLogPending = true;
      this._scanning = false;
      setTimeout(() => this.startBackgroundScan(), 15000);
    };
    dev.addEventListener("gattserverdisconnected", this._disconnectHandler);
  }

  private async setupNotifications(char: BluetoothRemoteGATTCharacteristic) {
    // Remove stale listener from previous characteristic before setting up new one
    if (this.notifyChar && this.notifyChar !== char) {
      try { this.notifyChar.removeEventListener("characteristicvaluechanged", this._boundHandleNotification); } catch {}
    }
    this.notifyChar = char;
    await char.startNotifications();
    char.addEventListener("characteristicvaluechanged", this._boundHandleNotification);
  }

  private async discoverService(deviceType?: 'switch2' | 'switchgo' | null): Promise<{write: BluetoothRemoteGATTCharacteristic, notify: BluetoothRemoteGATTCharacteristic}> {
    if (!deviceType) {
      deviceType = localStorage.getItem('switch2_device_type') as 'switch2' | 'switchgo' | null || 'switch2';
    }
    // Try the expected device type's UUIDs first, then fall back to the other type
    const tries: ['switch2', 'switchgo'] = ['switch2', 'switchgo'];
    const startIdx = deviceType === 'switchgo' ? 1 : 0;
    for (let i = 0; i < 2; i++) {
      const type = tries[(startIdx + i) % 2];
      try {
        if (type === 'switchgo') {
          const service = await this.server!.getPrimaryService(SWITCHGO_SERVICE_UUID);
          const write = await service.getCharacteristic(SWITCHGO_WRITE_UUID);
          const notify = await service.getCharacteristic(SWITCHGO_NOTIFY_UUID);
          return { write, notify };
        } else {
          const service = await this.server!.getPrimaryService(SERVICE_UUID);
          const write = await service.getCharacteristic(WRITE_CHAR_UUID);
          const notify = await service.getCharacteristic(NOTIFY_CHAR_UUID);
          return { write, notify };
        }
      } catch (e) {
        console.error(`discoverService: ${type} combo failed:`, e);
        // Chromium drops the GATT session after a failed getPrimaryService;
        // reconnect before trying the other device type.
        if (i === 0 && this.device?.gatt) {
          try {
            this.server = await this.device.gatt.connect();
          } catch {
            throw new Error("GATT reconnect failed after first discoverService attempt");
          }
        }
      }
    }
    throw new Error("No matching BLE service found");
  }
  private state: DeviceState = { ...initialState };
  private writeQueue: Promise<boolean> = Promise.resolve(true);
  private stateCallback: StateCallback | null = null;
  private _scanning = false;
  private _flagWarningShown = false;
  private _scanLoggedOnce = false;
  private _foundLogPending = false;
  private _userDisconnected = false;
  private _autoConnectEnabled = false;
  private _pickerOpen = false;
  private _connecting = false;
  private _postConnectTimer: number | null = null;

  // Hold state
  private preHoldMode: number = 0xc1;
  private preHoldTemp: number = 480;
  // _holdActive mirrors state.holdActive but is always set BEFORE updateState calls
  // so all notification handlers can safely read it at any point in the call stack.
  private _holdActive: boolean = false;
  // Timestamp of when hold was entered. For 3s after entering, notifications cannot clear holdActive
  // (covers the full stop→mode→temp→restart BLE sequence which takes ~1.5s)
  private holdEnteredAt: number = 0;

  // Deferred stats refresh after heating ends
  private statsRefreshTimer: number | null = null;

  // Stealth mode: suppress brightness updates from a9 notifications
  private stealthMode: boolean = false;
  // Track previous heating state to detect device-triggered transitions
  private prevHeating: boolean = false;

  // Command timestamps — guard a9 handler against overwriting optimistic state
  // with stale device echoes that haven't processed the command yet.
  private _lastStartAt = 0;
  private _lastStopAt = 0;
  private _lastAddTimeAt = 0;
  private readonly CMD_COOLDOWN = 500;
  // Per MD: must not echo back settings until at least one a9 has been received —
  // 0 is a valid brightness (stealth), so we can't distinguish "default" from "device reported 0" without this flag.
  private settingsReceived: boolean = false;
  // Per MD / C++ reference: ignore a5 echoes for 2s after sending a b5 mode-change,
  // because the device echoes the OLD mode before finishing the switch.
  private modeChangedAt: number = 0;
  // Suppress a9 profile/heatMode overrides for 2s after sending a profile-switch command.
  private profileChangedAt: number = 0;

  constructor() {
    this._boundHandleNotification = this.handleNotification.bind(this);
    this._healthCheckTimer = null;
    this.loadProfileData();
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private _healthCheckTimer: ReturnType<typeof setInterval> | null = null;

  // Detect hidden disconnects when tab is backgrounded (mobile Chrome drops BLE).
  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && this.state.connected && !this.server?.connected) {
      this.stopHealthCheck();
      this.updateState({ connected: false, heating: false, deviceType: null });
      this.resetLink();
      if (this._userDisconnected) return;
      this._foundLogPending = true;
      this._scanning = false;
      if (this._autoConnectEnabled) {
        setTimeout(() => this.startBackgroundScan(), 5000);
      }
    }
  };

  // Periodic health check — server.connected reflects actual transport state
  // even if gattserverdisconnected event was lost (e.g., tab backgrounded).
  private startHealthCheck() {
    this.stopHealthCheck();
    this._healthCheckTimer = setInterval(() => {
      if (this.state.connected && !this.server?.connected) {
        this.stopHealthCheck();
        this.updateState({ connected: false, heating: false, deviceType: null });
        this.resetLink();
        if (this._userDisconnected) return;
        this._foundLogPending = true;
        this._scanning = false;
        if (this._autoConnectEnabled) {
          setTimeout(() => this.startBackgroundScan(), 5000);
        }
      }
    }, 5000);
  }

  private stopHealthCheck() {
    if (this._healthCheckTimer !== null) {
      clearInterval(this._healthCheckTimer);
      this._healthCheckTimer = null;
    }
  }

  private loadProfileData() {
    try {
      const modes = localStorage.getItem(PROFILE_MODES_KEY);
      if (modes) this.state.profileModes = JSON.parse(modes);
      const curves = localStorage.getItem('switch2_profile_custom_curves');
      if (curves) {
        const parsed: Record<number, DeviceCurvePoint[]> = JSON.parse(curves);
        // Clean old zero-padded entries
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

  isSupported(): boolean {
    return !!navigator.bluetooth;
  }

  // Check if the new permissions backend is available (getDevices exists)
  hasPermissionsBackend(): boolean {
    return !!navigator.bluetooth?.getDevices;
  }

  setStateCallback(callback: StateCallback) {
    this.stateCallback = callback;
  }

  setAutoConnectEnabled(enabled: boolean) {
    this._autoConnectEnabled = enabled;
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

  private updateState(partial: Partial<DeviceState>) {
    this.state = { ...this.state, ...partial };
    this.stateCallback?.(partial);
  }

  // Start a persistent background scan — runs forever until connected, restarts on disconnect.
  startBackgroundScan() {
    if (this._scanning) return;
    if (!this._autoConnectEnabled) return;
    if (!navigator.bluetooth?.getDevices) {
      if (!this._flagWarningShown) {
        console.log("Switch2: enable chrome://flags/#enable-web-bluetooth-new-permissions-backend for auto-connect");
        this._flagWarningShown = true;
      }
      return;
    }
    this._scanning = true;
    this._runScanLoop();
  }

  stopBackgroundScan() {
    this._scanning = false;
  }

  private async _runScanLoop() {
    if (!this._autoConnectEnabled) {
      this._scanning = false;
      return;
    }
    if (!this._scanLoggedOnce) {
      console.log("Switch2: scan started");
      this._scanLoggedOnce = true;
    }
    this._foundLogPending = true;

    if (!navigator.bluetooth?.getDevices) return;

    // Resolve target device once per scan session
    let switchDevice: BluetoothDevice | null = null;
    while (this._scanning && !switchDevice) {
      if (this.state.connected || this._pickerOpen || this._userDisconnected) {
        await new Promise(r => setTimeout(r, 250));
        continue;
      }
      try {
        const devices = await navigator.bluetooth.getDevices();
        const storedId = localStorage.getItem('switch2_device_id');
        switchDevice = storedId ? devices.find(d => d.id === storedId) || null : null;
      } catch { /* ignore */ }
      if (!switchDevice) { await new Promise(r => setTimeout(r, 250)); continue; }
    }
    if (!switchDevice || !this._scanning) return;

    this.device = switchDevice;
    this.setupDisconnectHandler(switchDevice);

    // finalize: wire up characteristics after gatt.connect()
    const finalize = async () => {
      const storedType = localStorage.getItem('switch2_device_type') as 'switch2' | 'switchgo' | null;
      const { write, notify } = await this.discoverService(storedType);
      this.writeChar = write;
      await this.setupNotifications(notify);
      this.resetLink(this.device?.name ?? null);
      this.readFirmware();
      // Detect device type from which service actually matched (don't blindly trust stale storedType)
      const detectedType = write.uuid === SWITCHGO_WRITE_UUID ? 'switchgo' : 'switch2';
      try { localStorage.setItem('switch2_device_type', detectedType); } catch (_) {}
      // Don't reset a3/a9ReceivedCount on background reconnect — only on manual connect
      this.updateState({ connected: true, deviceType: detectedType });
      this._startPostConnectTimer();
      this.startHealthCheck();
      await this.syncTime();
      try { localStorage.setItem('switch2_device_id', switchDevice!.id); } catch (_) {}
      if (this._foundLogPending) {
        console.log("Switch2: device found");
        this._foundLogPending = false;
      }
    };
    // Clean up leaked GATT connections in catch blocks
    const disconnectServer = () => {
      if (this.server?.connected) try { this.server.disconnect(); } catch { /* ignore */ }
      this.server = null;
    };

    // Start watchAdvertisements ONCE — fires instantly when device broadcasts.
    // watchAdvertisements() requires a user gesture on initial page load, so we also
    // hook into the first user interaction as a fallback.
    const supportsWatch = typeof (switchDevice as any).watchAdvertisements === 'function';
    if (supportsWatch) {
      const onAdvert = async () => {
        if (this.state.connected || !this._scanning || this._pickerOpen || this._connecting) return;
        this._connecting = true;
        try {
          await new Promise(r => setTimeout(r, AUTO_CONNECT_SETTLE_MS));
          if (this.state.connected || !this._scanning || this._pickerOpen || this._userDisconnected) return;
          this.server = await switchDevice!.gatt!.connect();
          if (!this._scanning || this.state.connected) {
            disconnectServer();
            return;
          }
          await finalize();
        } catch { disconnectServer(); }
        finally { this._connecting = false; }
      };
      switchDevice.addEventListener('advertisementreceived', onAdvert, { once: true });

      let watchStarted = false;
      const startWatch = () => {
        if (watchStarted) return;
        watchStarted = true;
        try {
          const p = (switchDevice as any).watchAdvertisements();
          if (p && typeof p.catch === 'function') p.catch(() => { watchStarted = false; });
        } catch { watchStarted = false; }
      };

      // Try immediately (works if there was a prior gesture / existing session)
      startWatch();

      // Also hook into first user interaction so page-load case gets a gesture
      const gestureEvents = ['click', 'keydown', 'touchstart', 'pointerdown'] as const;
      const onGesture = () => {
        gestureEvents.forEach(e => document.removeEventListener(e, onGesture));
        startWatch();
      };
      gestureEvents.forEach(e => document.addEventListener(e, onGesture, { once: true, passive: true }));
    }

    // Poll with direct gatt.connect() every 500ms on desktop (faster fallback) 
    // vs 1s on mobile for battery. Better desktop Chromium fallback when watchAdvertisements not available.
    const pollInterval = /mobile|android|iphone|ipad|ipod/i.test(navigator.userAgent) ? 1000 : 500;
    while (this._scanning) {
      if (this.state.connected || this._pickerOpen || this._userDisconnected || this._connecting) {
        await new Promise(r => setTimeout(r, pollInterval));
        continue;
      }
      this._connecting = true;
      try {
        this.server = await switchDevice.gatt!.connect();
        if (!this._scanning || this._userDisconnected || this.state.connected) {
          disconnectServer();
          break;
        }
        await finalize();
      } catch { disconnectServer(); }
      finally { this._connecting = false; }
      await new Promise(r => setTimeout(r, pollInterval));
    }

    // Clean up watcher when scan stops
    try { (switchDevice as any).unwatchAdvertisements?.(); } catch { /* ignore */ }
  }

  // Single-attempt auto-connect (kept for external callers / native proxy).
  async tryAutoConnect(): Promise<boolean> {
    if (!this._autoConnectEnabled) return false;
    if (!navigator.bluetooth?.getDevices) return false;
    try {
      const devices = await navigator.bluetooth.getDevices();
      const storedId = localStorage.getItem('switch2_device_id');
      const switchDevice = storedId ? devices.find(d => d.id === storedId) || null : null;
      if (!switchDevice) return false;
      this.device = switchDevice;
      this.server = await switchDevice.gatt!.connect();
      const storedType = localStorage.getItem('switch2_device_type') as 'switch2' | 'switchgo' | null;
      const { write, notify } = await this.discoverService(storedType);
      this.writeChar = write;
      await this.setupNotifications(notify);
      this.resetLink(this.device?.name ?? null);
      this.readFirmware();
      // Reset counters before syncTime to avoid race (see connect())
      this._userDisconnected = false;
      this.updateState({ connected: true, deviceType: storedType, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      this._startPostConnectTimer();
      this.startHealthCheck();
      await this.syncTime();
      try { localStorage.setItem('switch2_device_id', switchDevice.id); } catch (_) {}
      return true;
    } catch (e) {
      console.error("tryAutoConnect failed:", e);
      if (this.server?.connected) try { this.server.disconnect(); } catch { /* ignore */ }
      return false;
    }
  }

  async connect(deviceType: 'switch2' | 'switchgo'): Promise<boolean> {
    try {
      const targetUuid = deviceType === 'switchgo' ? SWITCHGO_ADVERTISED_UUID : SERVICE_UUID;
      this._pickerOpen = true;
      this.device = await navigator.bluetooth.requestDevice({
        filters: [
          { services: [targetUuid] },
        ],
        optionalServices: [SWITCHGO_SERVICE_UUID, SERVICE_UUID, DEVICE_INFO_SERVICE],
      });
      this.setupDisconnectHandler(this.device);

      this.server = await this.device.gatt!.connect();
      // Keep _pickerOpen true during discoverService + setupNotifications
      // to block the background scan loop from interfering
      const { write, notify } = await this.discoverService(deviceType);
      this.writeChar = write;
      await this.setupNotifications(notify);
      this.resetLink(this.device?.name ?? null);
      this.readFirmware();
      this._pickerOpen = false;

      // Reset counters BEFORE syncTime to avoid race where a9/a3 packets arrive
      // during the B1 await and get wiped by the state update.
      this._userDisconnected = false;
      this.updateState({ connected: true, deviceType, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      this.startHealthCheck();
      await this.syncTime();

      // Remember this device and type for future autoconnect
      try { localStorage.setItem('switch2_device_id', this.device.id); } catch (_) {}
      try {
        const n = this.device.name?.trim();
        if (n) localStorage.setItem(`switch2_device_name_${deviceType}`, n);
      } catch (_) {}
      try { localStorage.setItem('switch2_device_type', deviceType); } catch (_) {}

      return true;
    } catch (e) {
      console.error("connect() failed:", e);
      this._pickerOpen = false;
      // If gatt.connect() succeeded but discoverService threw,
      // disconnect the leaked GATT server so the next attempt isn't blocked
      if (this.server?.connected) {
        try { this.server.disconnect(); } catch {}
      }
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this._userDisconnected = true;
    this._scanning = false;
    this.stopHealthCheck();
    // Force UI update immediately before GATT disconnect fires
    this.updateState({ connected: false, heating: false, deviceType: null });
    this.resetLink();
    if (this.server?.connected) {
      this.server.disconnect();
    }
    this.device = null;
    this.server = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.settingsReceived = false;
  }

  private handleNotification(event: Event) {
    try {
      const target = event.target as BluetoothRemoteGATTCharacteristic;
      // Ignore notifications from stale characteristic objects (leftover from old connections)
      if (target !== this.notifyChar) return;
      const val = target.value;
      if (!val) return;
      const data = new Uint8Array(val.buffer);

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
      // data[9] = heat mode (confirmed by ESPHome YAML: x[9] is mode byte in a9)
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
      // Only update brightness from device if stealth mode is off
      const brightness = (!this.stealthMode && !settingsEcho && data.length >= 19)
        ? data[18]
        : this.state.brightness;

      // Guard: don't let stale a9 echoes overwrite optimistic heating state
      // for 500ms after we sent a start/stop command.
      const now = Date.now();
      const recentStart  = (now - this._lastStartAt) < this.CMD_COOLDOWN;
      const recentStop   = (now - this._lastStopAt) < this.CMD_COOLDOWN;
      const recentAdd    = (now - this._lastAddTimeAt) < this.CMD_COOLDOWN;
      const effectiveHeating =
        (!isHeating && recentStart) ? true  :  // device hasn't processed our start yet
        (!isHeating && recentAdd)   ? true  :  // device hasn't processed our addTime yet
        (isHeating && recentStop)  ? false :  // device hasn't processed our stop yet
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

      // If we just sent addTime, skip overwriting countdown and sessionExtend — let optimistic values stand
      if (recentAdd) {
        delete updates.countdown;
        delete updates.sessionExtend;
      }

      if (!recentAdd && countdown >= 90 && !this.state.sessionMaxReached) {
        updates.sessionMaxReached = true;
      }

      // Update per-profile mode from a9[9] — authoritative, but suppress during cooldowns
      // to avoid device echoes of the old mode/profile flickering the UI.
      const modeCooldown = (Date.now() - this.modeChangedAt) < 2000;
      const profileCooldown = (Date.now() - this.profileChangedAt) < 2000;
      const validModes = [0xa1, 0xb1, 0xc1, 0xd1, 0xe1, 0xf1];

      // During profile-switch cooldown, only accept a9 packets that match the profile
      // we optimistically switched to — ignore stale packets for the old profile.
      if (!profileCooldown || newProfile === this.state.profile) {
        if (!modeCooldown && newProfile >= 1 && newProfile <= 5 && validModes.includes(a9Mode)) {
          const profileModes = { ...this.state.profileModes, [newProfile]: a9Mode };
          updates.profileModes = profileModes;
          try { localStorage.setItem('switch2_profile_modes', JSON.stringify(profileModes)); } catch (_) {}
          // Only update displayed heatMode when the a9 profile matches what we're showing
          if (!this._holdActive && newProfile === this.state.profile) updates.heatMode = a9Mode;
        } else if (!modeCooldown && !this._holdActive && newProfile === this.state.profile) {
          // a9 mode byte unrecognised — fall back to stored mode for this profile
          const storedMode = this.state.profileModes[newProfile];
          if (storedMode) updates.heatMode = storedMode;
        }

        // Profile changed — also restore stored target temp and custom curve.
        // Skip during hold — hold owns targetTemp for the duration.
        if (newProfile !== this.state.profile && !this._holdActive) {
          updates.profile = newProfile;
          if (this.state.profileTemps[newProfile]) {
            updates.targetTemp = this.state.profileTemps[newProfile];
          }
          // Always assign, even when the new profile has no curve stored.
          // The old code left customCurve holding the PREVIOUS profile's
          // points, so switching to an empty Custom profile went on showing
          // the curve you just came from.
          updates.customCurve = this.state.profileCustomCurves[newProfile] ?? [];
        } else {
          updates.profile = newProfile;
        }
      }

      // Detect heating transitions for stealth handling (works for device-triggered fire too)
      const justStarted = !this.prevHeating && isHeating;
      const justFinished = this.prevHeating && !isHeating;
      this.prevHeating = isHeating;

      // Init session counters on any heating start — covers device-triggered fire
      // (physical button / device panel) where startHeat()/stealthFire() never ran.
      // maxExtensions = how many +10s presses are available from the current countdown.
      if (justStarted) {
        updates.sessionExtend = 0;
        updates.sessionMaxReached = false;
        const baseSession = this.state.holdTime || countdown || 0;
        updates.maxExtensions = Math.max(0, Math.floor((90 - baseSession) / 10));
      }

      this.updateState(updates);

      if (this.stealthMode) {
        if (justStarted) {
          // Device or app started heating — turn LED on so user can see it's working
          this.setBrightness(100).catch(console.error);
        } else if (justFinished) {
          // Heating ended — restore stealth idle (LED off)
          this.setBrightness(0).catch(console.error);
        }
      }

      // Auto-refresh stats 2s after heating ends (not during hold)
      if (justFinished && !this._holdActive) {
        if (this.statsRefreshTimer) clearTimeout(this.statsRefreshTimer);
        this.statsRefreshTimer = window.setTimeout(() => {
          this.statsRefreshTimer = null;
          this.requestStatsRefresh();
        }, 2000);
      } else if (justStarted && this.statsRefreshTimer) {
        // New session started before refresh fired — cancel it
        clearTimeout(this.statsRefreshTimer);
        this.statsRefreshTimer = null;
      }

      // If hold was active and heating just ended (Stop, auto-shutoff, device button, etc.)
      // restore the pre-hold mode and target temp regardless of how the session ended.
      // Guard: ignore for 3s after hold entry — the entry sequence does its own stop/restart
      // and we don't want those notifications triggering a premature cleanup.
      const holdProtected = this.holdEnteredAt > 0 && (Date.now() - this.holdEnteredAt) < 3000;
      if (justFinished && this._holdActive && !holdProtected) {
        const prevMode = this.preHoldMode;
        const prevTemp = this.preHoldTemp;
        this.holdEnteredAt = 0;
        this._holdActive = false;
        this.updateState({ holdActive: false, heatMode: prevMode, targetTemp: prevTemp });
        // Re-send mode packet so device registers the restored mode
        this.writeModePacket(prevMode).catch(console.error);
        // Re-send temp packet so device registers the restored target
        this.writeTempPacket(prevTemp, this.state.profile || 1).catch(console.error);
      }
    } else if (cmd === 0xa7 && data.length >= 6) {
      // Hold time notification — [0xa7, len, profile, 0x00, seconds, 0xa7]
      // Device sends a7 for ALL 5 profiles on connect; store each one.
      const a7Profile = data[2];
      const holdTime = data[4];
      if (a7Profile >= 1 && a7Profile <= 5 && holdTime >= 1 && holdTime <= 90) {
        const profileHoldTimes = { ...this.state.profileHoldTimes, [a7Profile]: holdTime };
        const updates: Partial<DeviceState> = { profileHoldTimes };
        if (a7Profile === this.state.profile) updates.holdTime = holdTime;
        this.updateState(updates);
      }
    } else if (cmd === 0xa2 && data.length >= 8) {
      // Statistics packet — [0xa2, len, ...payload..., 0xa2]
      // Sub-types differentiated by total length:
      const totalLen = data.length;
      if (totalLen === 19 && data[data.length - 1] === 0xa2) {
        // Main stats: favTemp, totalCycles, mostInDay, chargeCycles, favProfile, favHold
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
        // Total time packet: [2-5] = uint32 seconds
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

      // Only update active targetTemp from device if we're NOT in hold.
      // During hold, targetTemp is owned by the hold and must not be overwritten.
      if (profile === this.state.profile && !this._holdActive) {
        updates.targetTemp = temp;
      }

      try { localStorage.setItem(PROFILE_TEMPS_KEY, JSON.stringify(profileTemps)); } catch (_) {}
      this.updateState(updates);
    } else if (cmd === 0xa5 && data.length >= 4) {
      // 2-second cooldown: device echoes old mode immediately after a b5 write before applying new one
      const modeCooldown = (Date.now() - this.modeChangedAt) < 2000;
      if (modeCooldown) return;
      // data[2] IS the profile — a5 fires for all 5 profiles on connect burst, NOT just active one.
      const profile = data[2];
      const mode = data[3];
      if (profile < 1 || profile > 5) return;
      const profileModes = { ...this.state.profileModes, [profile]: mode };
      try { localStorage.setItem(PROFILE_MODES_KEY, JSON.stringify(profileModes)); } catch (_) {}
      const modeUpdate: Partial<DeviceState> = { profileModes };
      // Only update displayed heatMode if this packet is for the active profile
      if (profile === this.state.profile && !this._holdActive) modeUpdate.heatMode = mode;
      this.updateState(modeUpdate);
    } else if (cmd === 0xaa && data.length >= 19) {
      // Custom curve pts 1-3 echo: [0xAA, len, profile, f1_hi, f1_lo, 0x00, c1, t1, f2..., 0xAA]
      const profile = data[2];
      const parse = (off: number): DeviceCurvePoint | null => {
        const tempF = (data[off] << 8) | data[off + 1];
        const timeSecs = data[off + 4];
        return (tempF >= 250 && tempF <= 650 && timeSecs <= 90) ? { tempF, timeSecs } : null;
      };
      const pts123: DeviceCurvePoint[] = [];
      const p1 = parse(3);  if (p1) pts123.push(p1);
      const p2 = parse(8);  if (p2) pts123.push(p2);
      const p3 = parse(13); if (p3) pts123.push(p3);
      // Replace pts 1-3 with echoed values, keep existing pts 4+
      const existing = this.state.profileCustomCurves[profile] || [];
      const combined = [...pts123, ...existing.slice(3)];
      const profileCurves = { ...this.state.profileCustomCurves, [profile]: combined };
      const updates: Partial<DeviceState> = { profileCustomCurves: profileCurves };
      if (profile === this.state.profile) updates.customCurve = combined;
      this.updateState(updates);
    } else if (cmd === 0xab && data.length >= 19) {
      // Custom curve pts 4-6 echo: same layout as AA but for slots 4-6
      const profile = data[2];
      const parse = (off: number): DeviceCurvePoint | null => {
        const tempF = (data[off] << 8) | data[off + 1];
        const timeSecs = data[off + 4];
        return (tempF >= 250 && tempF <= 650 && timeSecs <= 90) ? { tempF, timeSecs } : null;
      };
      const pts456: DeviceCurvePoint[] = [];
      const p4 = parse(3);  if (p4) pts456.push(p4);
      const p5 = parse(8);  if (p5) pts456.push(p5);
      const p6 = parse(13); if (p6) pts456.push(p6);
      // Keep existing pts 1-3, append echoed pts 4-6
      const existing = this.state.profileCustomCurves[profile] || [];
      const combined = [...existing.slice(0, 3), ...pts456];
      const profileCurves = { ...this.state.profileCustomCurves, [profile]: combined };
      const updates: Partial<DeviceState> = { profileCustomCurves: profileCurves };
      if (profile === this.state.profile) updates.customCurve = combined;
      this.updateState(updates);
    }
    } catch (e) { console.error("BLE notification handler crashed:", e); }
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
      await this.delay(50);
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
    // Clamp extend count 0-9 (matches official app behavior)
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

  /** Send B1 time sync to trigger a fresh stats (a2) + status burst from device */
  private requestStatsRefresh(): void {
    if (!this.writeChar) return;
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
    // Per MD: b5 byte 2 is Fixed 0x01 (not profile)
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

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * The rig's own stored name.
   *
   * Comes from the advertisement rather than a GATT read: the name lives in
   * characteristic 0x2a00 of the Generic Access service (0x1800), and Web
   * Bluetooth blocklists that service outright. device.name carries the same
   * value, so there is nothing to gain by trying.
   */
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
    // This connection's serial or nothing. Falling back to the copy saved for
    // "the last rig of this type" is how a second Switch 2 used to inherit the
    // first one's slot, and its stats with it.
    return this._deviceSerial;
  }

  async getDeviceName(): Promise<string | null> {
    // Keyed per rig type. One shared key meant connecting a Go overwrote the
    // Switch 2's cached name, and a later auto-connect could then hand the
    // wrong fingerprint to device matching.
    const key = `switch2_device_name_${this.state.deviceType ?? 'unknown'}`;
    const live = this.device?.name?.trim();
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
    if (!this.writeChar) return false;

    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await this.writeChar!.writeValue(new Uint8Array(data));
        return true;
      } catch (error) {
        console.error("Write failed:", error);
        return false;
      }
    });

    return this.writeQueue;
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

  async setTemperature(temp: number): Promise<boolean> {
    const clamped = Math.max(250, Math.min(650, temp));
    this.updateState({ targetTemp: clamped });
    return this.writeTempPacket(clamped);
  }

  async setProfile(profile: number): Promise<boolean> {
    const updates: Partial<DeviceState> = { profile };
    // Immediately restore stored target temp for this profile
    if (this.state.profileTemps[profile]) {
      updates.targetTemp = this.state.profileTemps[profile];
    }
    // Update UI with stored mode — do NOT send b5 (device already tracks mode per profile)
    const storedMode = this.state.profileModes[profile];
    if (storedMode) updates.heatMode = storedMode;
    // Restore stored custom curve for this profile, or clear it. Leaving the
    // previous profile's points in place is what made the editor look stuck.
    updates.customCurve = this.state.profileCustomCurves[profile] ?? [];
    // Stamp cooldown so a9 echoes reporting the old profile don't stomp our optimistic update
    this.profileChangedAt = Date.now();
    this.updateState(updates);
    return this.writeB9(this.state.heating, this.state.sessionExtend, { profile });
  }

  async setHeatMode(mode: number): Promise<boolean> {
    const profile = this.state.profile || 1;
    // Optimistic update — highlight the selected mode immediately without waiting for a5/a9 echo
    const profileModes = { ...this.state.profileModes, [profile]: mode };
    this.updateState({ heatMode: mode, profileModes });
    try { localStorage.setItem(PROFILE_MODES_KEY, JSON.stringify(profileModes)); } catch (_) {}
    // Stamp cooldown so a5 and a9 echoes don't overwrite our optimistic update for 2s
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

    // Step 1: set mode to Custom
    await this.write([0xb5, 0x05, profile, 0xf1, 0xb5]);
    await this.delay(100);
    // Step 2: BA — curve points 1-3
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await this.delay(100);
    // Step 3: BB — curve points 4-6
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
    await this.delay(100);
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await this.delay(100);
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

  // Stealth fire: temporarily use brightness=100 for the fire packet,
  // without updating the displayed brightness state
  async stealthFire(): Promise<boolean> {
    this._lastStartAt = Date.now();
    const startHold = this.state.holdTime || 0;
    const maxExt = Math.max(0, Math.floor((90 - startHold) / 10));
    this.updateState({ heating: true, countdown: startHold, sessionExtend: 0, sessionMaxReached: false, maxExtensions: maxExt, tempOffset: 0 });
    // Full brightness for this one packet only; the shown brightness is untouched.
    return this.writeB9(true, 0, { brightness: 100, offset: 0 });
  }

  // Enable/disable stealth mode — suppresses brightness updates from a9 notifications
  setStealthMode(enabled: boolean): void {
    this.stealthMode = enabled;
    if (!enabled) {
      // When disabling stealth, make sure state reflects current brightness (0 or stealthPrev)
      // App.tsx will call setBrightness(prev) to actually send the packet
    }
  }

  // Hold: stop heat → switch to Steady → lock to current temp → restart heat
  // Resume: stop heat → restore mode → restore target temp → restart heat
  // Exactly mirrors C++ /hold endpoint
  async toggleHold(): Promise<void> {
    if (!this.state.heating) return;
    const profile = this.state.profile || 1;

    if (!this.state.holdActive) {
      // ENTERING hold
      this.preHoldMode = this.state.heatMode;
      this.preHoldTemp = this.state.targetTemp;
      const lockTemp = this.state.temperature; // Lock to current ACTUAL temp (not target)

      this.holdEnteredAt = Date.now(); // stamp before ANY await so the guard is active immediately
      this._holdActive = true;
      this.updateState({ holdActive: true, heatMode: 0xa1, targetTemp: lockTemp });

      await this.writeB9(false, 0);               // stop heat
      await this.delay(500);
      await this.writeModePacket(0xa1);                      // switch to Steady
      await this.delay(200);
      await this.writeTempPacket(lockTemp, profile);         // set to current actual temp
      await this.delay(200);
      this.updateState({ tempOffset: 0 });
      await this.writeB9(true, 0, { offset: 0 });                // restart heat
    } else {
      this.holdEnteredAt = 0; // clear protection when exiting hold
      this._holdActive = false;
      // EXITING hold — stop session, restore mode + temp, do NOT restart heat
      const prevMode = this.preHoldMode;
      const prevTemp = this.preHoldTemp;

      this.updateState({ holdActive: false, heatMode: prevMode, targetTemp: prevTemp });

      await this.writeB9(false, 0);               // stop heat
      await this.delay(500);
      await this.writeModePacket(prevMode);                  // restore mode
      await this.delay(200);
      await this.writeTempPacket(prevTemp, profile);         // restore target temp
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

    // Update local state immediately so UI reflects the change without waiting for A3 echo
    const profileTemps = { ...this.state.profileTemps, [profile]: clamped };
    const updates: Partial<DeviceState> = { profileTemps };
    if (profile === this.state.profile && !this._holdActive) updates.targetTemp = clamped;
    this.updateState(updates);
    try { localStorage.setItem(PROFILE_TEMPS_KEY, JSON.stringify(profileTemps)); } catch (_) {}

    const sync = celsiusOfF(clamped); // the rig stores °C next to °F

    // b3 08 [profile:1-5] [temp_hi] [temp_lo] [sync_hi] [sync_lo] b3
    return this.write([
      0xb3,
      0x08,
      profile,
      (clamped >> 8) & 0xff,
      clamped & 0xff,
      (sync >> 8) & 0xff,
      sync & 0xff,
      0xb3,
    ]);
  }

  async setHoldTime(seconds: number, profile?: number): Promise<boolean> {
    const clamped = Math.max(0, Math.min(90, seconds));
    const p = profile ?? this.state.profile ?? 1;
    // Update local state immediately so UI reflects the change without waiting for device echo
    const profileHoldTimes = { ...this.state.profileHoldTimes, [p]: clamped };
    const updates: Partial<DeviceState> = { profileHoldTimes };
    if (p === this.state.profile) updates.holdTime = clamped;
    this.updateState(updates);
    try { localStorage.setItem(PROFILE_HOLD_TIMES_KEY, JSON.stringify(profileHoldTimes)); } catch (_) {}
    // b7 06 [profile] [high] [low] b7  — matches official app packet
    return this.write([0xb7, 0x06, p, (clamped >> 8) & 0xff, clamped & 0xff, 0xb7]);
  }

  getState(): DeviceState {
    return this.state;
  }
}

export const bluetoothService = new BluetoothService();
