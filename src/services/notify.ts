// System notifications (phone notification shade / desktop toast).
//
// Native apps use @capacitor/local-notifications; the web uses the browser
// Notification API. Used next to the in-app popups, never instead of them:
// a notification is only sent while the app is in the background, since the
// popup already covers the case where you're looking at it.
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { LocalNotifications } from "@capacitor/local-notifications";

const native = Capacitor.isNativePlatform();

let appActive = true;
if (native) {
  App.addListener("appStateChange", s => { appActive = s.isActive; }).catch(() => {});
  App.getState().then(s => { appActive = s.isActive; }).catch(() => {});
}

export function appInBackground(): boolean {
  if (native) return !appActive;
  return typeof document !== "undefined" && document.visibilityState !== "visible";
}

/** Ask once. Already granted or denied: does nothing. Never throws. */
export async function askNotificationPermission(): Promise<void> {
  try {
    if (native) {
      const p = await LocalNotifications.checkPermissions();
      if (p.display === "prompt" || p.display === "prompt-with-rationale") {
        await LocalNotifications.requestPermissions();
      }
      return;
    }
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      await Notification.requestPermission();
    }
  } catch { /* unsupported here */ }
}

const LOW_BATTERY_ID = 1001;

export async function notifyLowBattery(percent: number): Promise<void> {
  const title = "🔋 Low Battery";
  const body = `Your Switch is at ${percent}% battery remaining.`;
  try {
    if (native) {
      // Same id every time, so a new alert replaces the old one.
      await LocalNotifications.schedule({ notifications: [{ id: LOW_BATTERY_ID, title, body }] });
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const options: NotificationOptions = { body, icon: "./pfp.webp", tag: "low-battery" };
    // Android Chrome only allows notifications through a service worker.
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg) await reg.showNotification(title, options);
    else new Notification(title, options);
  } catch { /* blocked or unsupported */ }
}
