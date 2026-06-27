// Stub for Tauri-specific packages (@mnlphlp/plugin-blec, @tauri-apps/api)
// Used in the web-only build — these are never called because isTauri is false,
// but the bundler still needs to resolve the imports in bluetooth-native.ts.
export const startScan = async () => {};
export const stopScan = async () => {};
export const connect = async () => {};
export const disconnect = async () => {};
export const send = async () => {};
export const subscribe = async () => {};
export const checkPermissions = async () => ({});
export type BleDevice = { address: string; name: string };

// Tauri API generic exports
export const invoke = async () => {};
export const tauri = {};
export default {};
