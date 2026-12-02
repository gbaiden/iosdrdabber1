// Re-export types from bluetooth (they're the same in both implementations)
export type { DeviceState, DeviceCurvePoint } from "./bluetooth";
export { HEAT_MODE_NAMES, HEAT_MODES, LIGHT_MODES, initialState } from "./bluetooth";

// Common interface for both bluetooth implementations
interface IBluetoothService {
  isSupported(): boolean;
  hasPermissionsBackend(): boolean;
  setStateCallback(callback: (state: Partial<import("./bluetooth").DeviceState>) => void): void;
  tryAutoConnect(): Promise<boolean>;
  setAutoConnectEnabled(enabled: boolean): void;
  startBackgroundScan(): void;
  stopBackgroundScan(): void;
  connect(deviceType: 'switch2' | 'switchgo'): Promise<boolean>;
  disconnect(): Promise<void>;
  setTemperature(temp: number): Promise<boolean>;
  setProfile(profile: number): Promise<boolean>;
  setHeatMode(mode: number): Promise<boolean>;
  setProfileMode(profile: number, mode: number): Promise<boolean>;
  setCustomCurve(points: import("./bluetooth").DeviceCurvePoint[]): Promise<boolean>;
  setProfileCustomCurve(profile: number, points: import("./bluetooth").DeviceCurvePoint[]): Promise<boolean>;
  startHeat(): Promise<boolean>;
  stopHeat(): Promise<boolean>;
  addTime(): Promise<boolean>;
  startClean(): Promise<boolean>;
  stopClean(): Promise<boolean>;
  setProfileTemperature(profile: number, temp: number): Promise<boolean>;
  setHoldTime(seconds: number, profile?: number): Promise<boolean>;
  fire(): Promise<boolean>;
  setHaptic(enabled: boolean): Promise<boolean>;
  setBrightness(val: number): Promise<boolean>;
  setLightMode(val: number): Promise<boolean>;
  setAutoShutOff(mins: number): Promise<boolean>;
  setRigUnit(unit: 'F' | 'C'): Promise<boolean>;
  nudgeTemp(dir: 1 | -1): Promise<boolean>;
  toggleHold(): Promise<void>;
  stealthFire(): Promise<boolean>;
  setStealthMode(enabled: boolean): void;
  getDeviceName(): Promise<string | null>;
  getDeviceSerial(): Promise<string | null>;
  setDeviceName(name: string): Promise<boolean>;
  getState(): import("./bluetooth").DeviceState;
}

// Import the web service directly - always available as fallback
import { bluetoothService as webService } from "./bluetooth";

// Detect environment
// Capacitor: native bridge sets window.Capacitor before any JS runs via
// addJavascriptInterface (Android) or WKUserScript (iOS).
const hasWindow = typeof window !== "undefined";
//
// Ask isNativePlatform(), not "is window.Capacitor there": importing
// @capacitor/core (main.tsx and notify.ts do) creates window.Capacitor on the
// plain website too. Checking for the object made the website load the
// Capacitor service and the plugin's web fallback, which never received the
// rig's data: connected, stuck at 0°F with profiles at 0 / 5.
const isCapacitor = hasWindow && !!(window as any).Capacitor?.isNativePlatform?.();
// Tauri (the Windows / macOS app) sets this before any JS runs too. It uses
// the same service as the phones, over native BLE instead of the plugin.
const isTauri = hasWindow && "__TAURI_INTERNALS__" in window;
const isNative = isCapacitor || isTauri;


let _service: IBluetoothService | null = null;
let _servicePromise: Promise<IBluetoothService> | null = null;

async function getService(): Promise<IBluetoothService> {
  if (_service) return _service as IBluetoothService;

  if (isNative) {
    try {
      const { bluetoothService: capService } = await import("./bluetooth-capacitor");
      _service = capService as any;
    } catch (e) {
      console.warn("Failed to load Capacitor bluetooth, falling back to web:", e);
      _service = webService;
    }
  } else {
    _service = webService;
  }
  return _service!;
}

// Initialize service loading
_servicePromise = getService();

// Proxy that delegates to the loaded service
class BluetoothServiceProxy implements IBluetoothService {
  private service: IBluetoothService = webService;
  private pendingCallback: ((state: Partial<import("./bluetooth").DeviceState>) => void) | null = null;
  // The app sets this on mount, often before the native service has loaded,
  // so it has to be handed over again once it has.
  private autoConnect: boolean | null = null;

  constructor() {
    _servicePromise!.then((s) => {
      this.service = s;
      // Apply any pending callback to the real service
      if (this.pendingCallback) {
        this.service.setStateCallback(this.pendingCallback);
      }
      if (this.autoConnect !== null) {
        this.service.setAutoConnectEnabled(this.autoConnect);
      }
    });
  }

  isSupported() { return isNative || this.service.isSupported(); }
  hasPermissionsBackend() { return this.service.hasPermissionsBackend(); }
  setStateCallback(cb: (state: Partial<import("./bluetooth").DeviceState>) => void) {
    this.pendingCallback = cb;
    // Set on current service (might be web), will be re-set on native when it loads
    return this.service.setStateCallback(cb);
  }
  async tryAutoConnect() {
    await _servicePromise;
    return this.service.tryAutoConnect();
  }
  setAutoConnectEnabled(enabled: boolean) {
    this.autoConnect = enabled;
    this.service.setAutoConnectEnabled(enabled);
  }
  startBackgroundScan() { this.service.startBackgroundScan(); }
  stopBackgroundScan() { this.service.stopBackgroundScan(); }
  async connect(deviceType: 'switch2' | 'switchgo') {
    await _servicePromise;
    return this.service.connect(deviceType);
  }
  async disconnect() { return this.service.disconnect(); }
  async setTemperature(temp: number) { return this.service.setTemperature(temp); }
  async setProfile(profile: number) { return this.service.setProfile(profile); }
  async setHeatMode(mode: number) { return this.service.setHeatMode(mode); }
  async setProfileMode(profile: number, mode: number) { return this.service.setProfileMode(profile, mode); }
  async setCustomCurve(points: import("./bluetooth").DeviceCurvePoint[]) { return this.service.setCustomCurve(points); }
  async setProfileCustomCurve(profile: number, points: import("./bluetooth").DeviceCurvePoint[]) { return this.service.setProfileCustomCurve(profile, points); }
  async startHeat() { return this.service.startHeat(); }
  async stopHeat() { return this.service.stopHeat(); }
  async addTime() { return this.service.addTime(); }
  async startClean() { return this.service.startClean(); }
  async stopClean() { return this.service.stopClean(); }
  async setProfileTemperature(profile: number, temp: number) {
    return this.service.setProfileTemperature(profile, temp);
  }
  async setHoldTime(seconds: number, profile?: number) { return this.service.setHoldTime(seconds, profile); }
  async fire() { return this.service.fire(); }
  async setHaptic(enabled: boolean) { return this.service.setHaptic(enabled); }
  async setBrightness(val: number) { return this.service.setBrightness(val); }
  async setLightMode(val: number) { return this.service.setLightMode(val); }
  async setAutoShutOff(mins: number) { return this.service.setAutoShutOff(mins); }
  async setRigUnit(unit: 'F' | 'C') { return this.service.setRigUnit(unit); }
  async nudgeTemp(dir: 1 | -1) { return this.service.nudgeTemp(dir); }
  async toggleHold() { return this.service.toggleHold(); }
  async stealthFire() { return this.service.stealthFire(); }
  setStealthMode(enabled: boolean) { return this.service.setStealthMode(enabled); }
  async getDeviceName() { return this.service.getDeviceName(); }
  async getDeviceSerial() { return this.service.getDeviceSerial(); }
  async setDeviceName(name: string) { return this.service.setDeviceName(name); }
  getState() { return this.service.getState(); }
}

export const bluetoothService = new BluetoothServiceProxy();
