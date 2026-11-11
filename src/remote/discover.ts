// Find a computer on the LAN via mDNS (the desktop advertises _skrunkrig._tcp;
// see src-tauri/src/local_server.rs). Uses the capacitor-zeroconf native plugin
// via Capacitor's registerPlugin, so the plugin's node-only web implementation
// (it depends on `bonjour`) is never pulled into the web bundle. Discovery is a
// convenience: if the plugin isn't in this build or returns nothing, the UI
// falls back to a typed IP.

import { registerPlugin, Capacitor } from "@capacitor/core";

export interface FoundComputer {
  /** Bonjour instance name. */
  name: string;
  host: string;
  port: number;
  /** Stable id and friendly name from the service's TXT record. */
  pcId: string;
  pcName: string;
}

interface ZeroConfService {
  name: string;
  port: number;
  hostname: string;
  ipv4Addresses: string[];
  txtRecord: Record<string, string>;
}
interface ZeroConfPlugin {
  watch(
    req: { type: string; domain: string },
    cb: (e: { action: string; service: ZeroConfService }) => void,
  ): Promise<string>;
  unwatch(req: { type: string; domain: string }): Promise<void>;
}

// registerPlugin returns a proxy to the native plugin without importing the
// npm package (so `bonjour` stays out of the bundle). On a platform where the
// native plugin isn't present the proxy's calls reject, which the callers
// swallow; discoveryAvailable() gates it so that normally never happens.
const ZeroConf = registerPlugin<ZeroConfPlugin>("ZeroConf");

const TYPE = "_skrunkrig._tcp.";
const DOMAIN = "local.";

/** Whether mDNS discovery is available (native build with the plugin present). */
export function discoveryAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("ZeroConf");
  } catch {
    return false;
  }
}

/**
 * Browse for computers advertising the relay. onFound fires once per resolved
 * service (with its current IP). Returns a stop function; call it when leaving
 * the scan screen.
 */
export function browseForComputers(onFound: (c: FoundComputer) => void): () => void {
  if (!discoveryAvailable()) return () => {};
  let active = true;
  ZeroConf.watch({ type: TYPE, domain: DOMAIN }, (e) => {
    if (!active || e.action !== "resolved") return;
    const s = e.service;
    const host = s.ipv4Addresses?.[0] ?? "";
    if (!host) return; // not resolved to an address yet
    onFound({
      name: s.name,
      host,
      port: s.port || 8787,
      pcId: s.txtRecord?.pc_id ?? "",
      pcName: s.txtRecord?.pc_name ?? s.name,
    });
  }).catch(() => {
    /* native side not ready; UI falls back to manual */
  });
  return () => {
    active = false;
    ZeroConf.unwatch({ type: TYPE, domain: DOMAIN }).catch(() => {});
  };
}
