// Android only: keeps the app alive in the background while a rig is
// connected, via the native KeepAliveService (a foreground service, which
// Android requires to show a notification). iOS keeps BLE going on its own
// through the bluetooth-central background mode; the web can't do either.
//
// The service is started while the app is in front (on connect) and kept
// through drops while auto-connect is waiting, because Android 12+ won't let
// an app start one from the background.
import { Capacitor, registerPlugin } from "@capacitor/core";

interface KeepAlivePlugin {
  start(options: { text: string }): Promise<void>;
  update(options: { text: string }): Promise<void>;
  stop(): Promise<void>;
}

const KeepAlive = registerPlugin<KeepAlivePlugin>("KeepAlive");
const enabled = Capacitor.getPlatform() === "android";
let running = false;

export function keepAliveConnected(rigName: string | null): void {
  if (!enabled) return;
  const text = `Connected to ${rigName?.trim() || "your rig"}`;
  if (running) {
    KeepAlive.update({ text }).catch(() => {});
  } else {
    KeepAlive.start({ text }).then(() => { running = true; }).catch(() => { running = false; });
  }
}

export function keepAliveWaiting(): void {
  if (!enabled || !running) return;
  KeepAlive.update({ text: "Waiting for your rig to reconnect" }).catch(() => {});
}

/** Auto-connect is looking for the rig: keep the app alive so it can find
 *  it with the app off screen. Started while the app is in front (launch,
 *  toggle on); a start from the background is refused by Android and is
 *  harmless. */
export function keepAliveLooking(): void {
  if (!enabled || running) return;
  KeepAlive.start({ text: "Looking for your rig" }).then(() => { running = true; }).catch(() => { running = false; });
}

export function keepAliveStop(): void {
  if (!enabled) return;
  running = false;
  KeepAlive.stop().catch(() => {});
}
