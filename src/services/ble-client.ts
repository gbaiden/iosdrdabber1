// The BleClient bluetooth-capacitor.ts talks to: the Capacitor BluetoothLe
// plugin on Android and iOS, the native layer in src-tauri on Windows and
// macOS. Same calls either way.
import { BleClient as CapacitorBleClient } from "@capacitor-community/bluetooth-le";
import { isTauri, tauriBleClient } from "./ble-tauri";

export { isTauri };

export const BleClient = (isTauri ? tauriBleClient : CapacitorBleClient) as unknown as typeof CapacitorBleClient;
