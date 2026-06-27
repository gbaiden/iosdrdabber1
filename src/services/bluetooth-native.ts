// Native BLE implementation using tauri-plugin-blec
import {
  startScan,
  stopScan,
  connect as blecConnect,
  disconnect as blecDisconnect,
  send,
  subscribe,
  checkPermissions,
  type BleDevice,
} from "@mnlphlp/plugin-blec";
import type { DeviceCurvePoint, DeviceStats } from "./bluetooth";

// BLE UUIDs — tried in order
// Switch Go advertised UUID (for BLE scan filtering)
const SWITCHGO_ADVERTISED_UUID = "000055e4-0000-1000-8000-00805f9b34fb";
// Switch 2 & Switch Go BLE UUIDs
// [serviceUUID, writeUUID, notifyUUID] — used for connect/subscribe/write
const SERVICE_UUIDS: [string, string, string][] = [
  // Switch Go (Skrunk Go) — new UUIDs
  ["55535343-fe7d-4ae5-8fa9-9fafd205e455", "5833ff02-9b8b-5191-6142-22a4536ef123", "5833ff03-9b8b-5191-6142-22a4536ef123"],
  // Switch Go (Skrunk Go) — fallback UUIDs from official app
  ["55535343-fe7d-4ae5-8fa9-9fafd205e455", "49535343-8841-43f4-a8d4-ecbe34729bb3", "49535343-1e4d-4bd9-ba61-23c647249616"],
  // Switch Go (Skrunk Go) — advertised service with new chars
  [SWITCHGO_ADVERTISED_UUID, "5833ff02-9b8b-5191-6142-22a4536ef123", "5833ff03-9b8b-5191-6142-22a4536ef123"],
  // Switch Go (Skrunk Go) — advertised service with fallback chars
  [SWITCHGO_ADVERTISED_UUID, "49535343-8841-43f4-a8d4-ecbe34729bb3", "49535343-1e4d-4bd9-ba61-23c647249616"],
  // Switch 2 (Telink)
  ["0000fee7-0000-1000-8000-00805f9b34fb", "0000fec1-0000-1000-8000-00805f9b34fb", "0000fec2-0000-1000-8000-00805f9b34fb"],
];


// Temperature logging
const TEMP_LOG_STORAGE_KEY = "switch2_temp_log";
const TEMP_LOG_INTERVAL = 1000;
const MAX_TEMP_LOG_ENTRIES = 3600;

export interface TempLogEntry {
  timestamp: number;
  temperature: number;
  heating: boolean;
  targetTemp: number;
}

export const HEAT_MODE_NAMES: Record<number, string> = {
  0xa1: "Steady",
  0xb1: "Ascent",
  0xc1: "Descent",
  0xd1: "Valley",
  0xe1: "Hill",
  0xf1: "Custom",
};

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
  a3ReceivedCount: number;
  a9ReceivedCount: number;
  stats: DeviceStats | null;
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
  a3ReceivedCount: 0,
  a9ReceivedCount: 0,
  stats: null,
};

type StateCallback = (state: Partial<DeviceState>) => void;


// Helper to ensure we actually wait
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start >= ms) {
        resolve();
      } else {
        setTimeout(check, 50);
      }
    };
    setTimeout(check, ms);
  });
}

class NativeBluetoothService {
  private deviceAddress: string | null = null;
  private state: DeviceState = { ...initialState };
  private writeQueue: Promise<boolean> = Promise.resolve(true);
  private stateCallback: StateCallback | null = null;

  // Temperature logging
  private tempLog: TempLogEntry[] = [];
  private tempLogInterval: number | null = null;
  private connectionStartTime: number = 0;

  constructor() {
    this.loadTempLog();
  }

  private loadTempLog() {
    try {
      const saved = localStorage.getItem(TEMP_LOG_STORAGE_KEY);
      if (saved) {
        this.tempLog = JSON.parse(saved);
        console.log(`Loaded ${this.tempLog.length} temp log entries from storage`);
      }
    } catch (e) {
      console.error("Failed to load temp log:", e);
      this.tempLog = [];
    }
  }

  private saveTempLog() {
    try {
      if (this.tempLog.length > MAX_TEMP_LOG_ENTRIES) {
        this.tempLog = this.tempLog.slice(-MAX_TEMP_LOG_ENTRIES);
      }
      localStorage.setItem(TEMP_LOG_STORAGE_KEY, JSON.stringify(this.tempLog));
    } catch (e) {
      console.error("Failed to save temp log:", e);
    }
  }

  private startTempLogging() {
    this.connectionStartTime = Date.now();

    this.tempLog.push({
      timestamp: this.connectionStartTime,
      temperature: 0,
      heating: false,
      targetTemp: 0,
    });

    this.tempLogInterval = window.setInterval(() => {
      if (this.state.connected && this.state.temperature > 0) {
        this.tempLog.push({
          timestamp: Date.now(),
          temperature: this.state.temperature,
          heating: this.state.heating,
          targetTemp: this.state.targetTemp,
        });

        if (this.tempLog.length % 10 === 0) {
          this.saveTempLog();
        }
      }
    }, TEMP_LOG_INTERVAL);
  }

  private stopTempLogging() {
    if (this.tempLogInterval !== null) {
      clearInterval(this.tempLogInterval);
      this.tempLogInterval = null;
    }
    this.saveTempLog();
  }

  getTempLog(): TempLogEntry[] {
    return this.tempLog;
  }

  clearTempLog() {
    this.tempLog = [];
    localStorage.removeItem(TEMP_LOG_STORAGE_KEY);
  }

  getConnectionStartTime(): number {
    return this.connectionStartTime;
  }

  isSupported(): boolean {
    // Always supported in Tauri with blec plugin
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

  async tryAutoConnect(): Promise<boolean> {
    // Native doesn't have "previously paired" like Web Bluetooth
    // Could store last device address in localStorage and try reconnecting
    const lastAddress = localStorage.getItem("switch2_last_device");
    if (!lastAddress) return false;

    try {
      const hasPerms = await checkPermissions(true);
      if (!hasPerms) return false;

      await blecConnect(lastAddress, () => {
        this.handleDisconnect();
      });

      this.deviceAddress = lastAddress;
      await this.setupNotifications();
      this.updateState({ connected: true, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      await this.syncTime();
      this.startTempLogging();

      return true;
    } catch {
      return false;
    }
  }

  // Native doesn't use background scan — these are no-ops
  startBackgroundScan(): void {}
  stopBackgroundScan(): void {}

  async connect(deviceType: 'switch2' | 'switchgo'): Promise<boolean> {
    try {
      const hasPerms = await checkPermissions(true);
      if (!hasPerms) {
        console.error("Bluetooth permissions denied");
        return false;
      }

      // Build service prefix list to match in scan
      const scanPrefixes = deviceType === 'switchgo'
        ? [SERVICE_UUIDS[0][0].toLowerCase().slice(0, 8), SWITCHGO_ADVERTISED_UUID.toLowerCase().slice(0, 8)]
        : [SERVICE_UUIDS[1][0].toLowerCase().slice(0, 8)];

      // Scan for devices - startScan returns immediately, we need to wait
      let foundDevices: BleDevice[] = [];
      let allDevices: BleDevice[] = [];
      let deviceFound = false;
      const scanDuration = 60000; // 60 seconds max to ensure we find the device

      console.log(`Starting BLE scan for ${deviceType} (up to 60 seconds)...`);

      // Start the scan - handler will be called as devices are found
      await startScan((devices: BleDevice[]) => {
        allDevices = devices;
        console.log(`Scan: ${devices.length} total devices`);

        // Match by service UUIDs - only the selected device type
        foundDevices = devices.filter(d => {
          const hasMatchingService = d.services?.some(s => {
            const svc = s.toLowerCase();
            return scanPrefixes.some(p => svc.includes(p));
          });
          return hasMatchingService;
        });

        if (foundDevices.length > 0) {
          console.log("Found Switch by service UUID:", foundDevices.map(d => `${d.name || "(unnamed)"} (${d.address})`));
          deviceFound = true;
        }
      }, scanDuration);

      // Wait for scan to complete OR device to be found
      const startTime = Date.now();
      while (!deviceFound && (Date.now() - startTime) < scanDuration) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }

      await stopScan();
      console.log("Scan complete, found Switch devices:", foundDevices.length);

      if (foundDevices.length === 0) {
        // Check if any devices advertised services at all
        const devicesWithServices = allDevices.filter(d => d.services && d.services.length > 0);
        console.log(`No Switch found. ${allDevices.length} devices scanned, ${devicesWithServices.length} advertised services.`);

        if (devicesWithServices.length > 0) {
          console.log("Devices with services:");
          devicesWithServices.forEach(d => {
            console.log(`  ${d.name || "(unnamed)"} - ${d.address}`);
            console.log(`    services: ${d.services?.join(", ")}`);
          });
        } else {
          console.log("No devices advertised services during scan - may need connect-test approach");
        }

        console.error("No Switch device found - ensure device is on and Bluetooth enabled");
        return false;
      }

      // Connect to the first Switch device found
      const device = foundDevices[0];
      console.log("Connecting to:", device.name, device.address);

      await blecConnect(device.address, () => {
        this.handleDisconnect();
      });

      this.deviceAddress = device.address;
      localStorage.setItem("switch2_last_device", device.address);

      // Wait for service discovery to complete (can take a few seconds)
      console.log("Connected, waiting for service discovery (2s)...");
      await delay(2000);

      // Retry notification setup a few times (service discovery can be slow)
      let subscribed = false;
      for (let attempt = 1; attempt <= 5; attempt++) {
        try {
          console.log(`Subscription attempt ${attempt}/5...`);
          await this.setupNotifications();
          subscribed = true;
          console.log("Notification subscription successful");
          break;
        } catch (e) {
          console.log(`Attempt ${attempt} failed:`, e);
          if (attempt < 5) {
            console.log("Waiting 1s before retry...");
            await delay(1000);
          }
        }
      }

      if (!subscribed) {
        console.error("Failed to subscribe to notifications after 5 attempts");
        await blecDisconnect();
        this.deviceAddress = null;
        return false;
      }

      this.updateState({ connected: true, deviceType, a3ReceivedCount: 0, a9ReceivedCount: 0 });
      await this.syncTime();
      this.startTempLogging();

      return true;
    } catch (error) {
      console.error("Connection failed:", error);
      return false;
    }
  }

  private handleDisconnect() {
    this.stopTempLogging();
    this.updateState({ connected: false, heating: false, deviceType: null });
    this.deviceAddress = null;
  }

  private async setupNotifications() {
    // Subscribe on whichever notify UUID the device supports
    for (const [, , nuuid] of SERVICE_UUIDS) {
      try {
        await subscribe(nuuid, (data: number[]) => {
          this.handleNotification(new Uint8Array(data));
        });
        return;
      } catch { /* try next */ }
    }
    throw new Error("Failed to subscribe to notifications on any known service");
  }

  async disconnect(): Promise<void> {
    this.stopTempLogging();
    try {
      await blecDisconnect();
    } catch (e) {
      // Ignore disconnect errors
    }
    this.deviceAddress = null;
    this.updateState({ connected: false, heating: false, deviceType: null });
  }

  private handleNotification(data: Uint8Array) {
    if (data.length < 2) return;
    const cmd = data[0];

    if (cmd === 0xa9 && data.length >= 17) {
      const newProfile = data[3];
      const isHeating = data[7] === 0xaa;
      const temperature = (data[10] << 8) | data[11];
      const countdown = data[13];
      const battery = data[16];

      const updates: Partial<DeviceState> = {
        profile: newProfile,
        heating: isHeating,
        temperature,
        countdown,
        battery,
        connected: true,
      };

      if (newProfile !== this.state.profile && this.state.profileTemps[newProfile]) {
        updates.targetTemp = this.state.profileTemps[newProfile];
      }

      this.updateState(updates);
    } else if (cmd === 0xa3 && data.length >= 5) {
      const profile = data[2];
      const temp = (data[3] << 8) | data[4];
      const profileTemps = { ...this.state.profileTemps, [profile]: temp };
      const updates: Partial<DeviceState> = { profileTemps };

      if (profile === this.state.profile) {
        updates.targetTemp = temp;
      }

      this.updateState(updates);
    } else if (cmd === 0xa5 && data.length >= 4) {
      this.updateState({ heatMode: data[3] });
    }
  }

  private async write(data: number[]): Promise<boolean> {
    if (!this.deviceAddress) return false;

    this.writeQueue = this.writeQueue.then(async () => {
      for (const [su, wu] of SERVICE_UUIDS) {
        try {
          await send(wu, data, "withResponse", su);
          return true;
        } catch { /* try next UUID */ }
      }
      console.error("Write failed on all known services");
      return false;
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
    const clamped = Math.max(250, Math.min(600, temp));
    const sync = clamped >= 496 ? clamped - 256 : clamped - 196;

    return this.write([
      0xb3, 0x08, 0x00,
      (clamped >> 8) & 0xff,
      clamped & 0xff,
      (sync >> 8) & 0xff,
      sync & 0xff,
      0xb3,
    ]);
  }

  async setProfile(profile: number): Promise<boolean> {
    return this.write([
      0xb9, 0x14, 0x00, profile, 0x00, 0x01, 0x1a, 0x01,
      0x1f, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xb9,
    ]);
  }

  async setHeatMode(mode: number): Promise<boolean> {
    // Per MD: b5 byte 2 is Fixed 0x01 (not profile)
    return this.write([0xb5, 0x05, 0x01, mode, 0xb5]);
  }

  async setProfileMode(_profile: number, mode: number): Promise<boolean> {
    return this.write([0xb5, 0x05, 0x01, mode, 0xb5]);
  }

  async setCustomCurve(points: Array<{ tempF: number; timeSecs: number }>): Promise<boolean> {
    const profile = this.state.profile || 1;
    const active = points.slice(0, 6);
    this.updateState({ heatMode: 0xf1 });

    const mkPt = (pt: { tempF: number; timeSecs: number }): number[] => {
      const f = Math.max(250, Math.min(650, pt.tempF));
      const t = Math.max(0, Math.min(90, pt.timeSecs));
      const c = Math.round((f - 32) * 5 / 9);
      return [(f >> 8) & 0xff, f & 0xff, 0x00, c, t];
    };
    const zero = [0, 0, 0, 0, 0];
    const get = (i: number): number[] => i < active.length ? mkPt(active[i]) : zero;

    await this.write([0xb5, 0x05, profile, 0xf1, 0xb5]);
    await new Promise(r => setTimeout(r, 100));
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await new Promise(r => setTimeout(r, 100));
    return this.write([0xbb, 0x13, profile, ...get(3), ...get(4), ...get(5), 0xbb]);
  }

  async setProfileCustomCurve(profile: number, points: Array<{ tempF: number; timeSecs: number }>): Promise<boolean> {
    const active = points.slice(0, 6);

    const mkPt = (pt: { tempF: number; timeSecs: number }): number[] => {
      const f = Math.max(250, Math.min(650, pt.tempF));
      const t = Math.max(0, Math.min(90, pt.timeSecs));
      const c = Math.round((f - 32) * 5 / 9);
      return [(f >> 8) & 0xff, f & 0xff, 0x00, c, t];
    };
    const zero = [0, 0, 0, 0, 0];
    const get = (i: number): number[] => i < active.length ? mkPt(active[i]) : zero;

    await this.write([0xb5, 0x05, profile, 0xf1, 0xb5]);
    await new Promise(r => setTimeout(r, 100));
    await this.write([0xba, 0x13, profile, ...get(0), ...get(1), ...get(2), 0xba]);
    await new Promise(r => setTimeout(r, 100));
    return this.write([0xbb, 0x13, profile, ...get(3), ...get(4), ...get(5), 0xbb]);
  }

  async startHeat(): Promise<boolean> {
    return this.write([
      0xb9, 0x14, 0x00, this.state.profile || 1, 0x00, 0x01, 0x1a, 0x01,
      0x1f, 0x0f, 0xaa, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xb9,
    ]);
  }

  async stopHeat(): Promise<boolean> {
    return this.write([
      0xb9, 0x14, 0x00, this.state.profile || 1, 0x00, 0x01, 0x1a, 0x01,
      0x1f, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xb9,
    ]);
  }

  async addTime(): Promise<boolean> {
    return this.write([
      0xb9, 0x14, 0x00, this.state.profile || 1, 0x00, 0x01, 0x1a, 0x01,
      0x1f, 0x0f, 0xaa, 0x00, 0x01, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xb9,
    ]);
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

    const clamped = Math.max(250, Math.min(600, temp));
    const sync = clamped >= 496 ? clamped - 256 : clamped - 196;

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

  async setHoldTime(seconds: number): Promise<boolean> {
    const clamped = Math.max(0, Math.min(90, seconds));
    return this.write([0xb7, 0x06, 0x01, 0x00, clamped, 0xb7]);
  }

  getState(): DeviceState {
    return this.state;
  }
}

export const bluetoothService = new NativeBluetoothService();
