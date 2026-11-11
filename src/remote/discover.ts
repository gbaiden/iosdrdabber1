// Find a computer on the LAN via mDNS (the desktop advertises _skrunkrig._tcp;
// see src-tauri/src/local_server.rs). Uses the capacitor-zeroconf native plugin,
// reached through Capacitor's global plugin registry rather than an ES import,
// so the plugin's node-only web implementation (it depends on `bonjour`) never
// gets pulled into the web bundle. Discovery is a convenience: if it's missing
// or returns nothing, the UI falls back to a typed IP.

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
interface ZeroConfLike {
  watch(
    req: { type: string; domain: string },
    cb: (e: { action: string; service: ZeroConfService }) => void,
  ): Promise<string>;
  unwatch(req: { type: string; domain: string }): Promise<void>;
}

function zeroconf(): ZeroConfLike | null {
  const c = (window as unknown as { Capacitor?: { Plugins?: { ZeroConf?: ZeroConfLike } } }).Capacitor;
  return c?.Plugins?.ZeroConf ?? null;
}

const TYPE = "_skrunkrig._tcp.";
const DOMAIN = "local.";

/** Whether mDNS discovery is available (native plugin present). */
export function discoveryAvailable(): boolean {
  return !!zeroconf();
}

/**
 * Browse for computers advertising the relay. onFound fires once per resolved
 * service (with its current IP). Returns a stop function; call it when leaving
 * the scan screen.
 */
export function browseForComputers(onFound: (c: FoundComputer) => void): () => void {
  const zc = zeroconf();
  if (!zc) return () => {};
  let active = true;
  zc.watch({ type: TYPE, domain: DOMAIN }, (e) => {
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
    zc.unwatch({ type: TYPE, domain: DOMAIN }).catch(() => {});
  };
}
