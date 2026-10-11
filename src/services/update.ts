import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Filesystem, Directory } from "@capacitor/filesystem";
import ApkInstaller from "./apk-installer";
import type { Update } from "@tauri-apps/plugin-updater";

// Desktop apps (Tauri) read their own feed at update.skrunk.org/desktop/.
// Windows and Mac update themselves through the Tauri updater plugin (signed).
// A flatpak can't, so the Linux app only learns where the new .flatpak is and
// offers it as a download (UpdateCheckResult.manual).
const DESKTOP_FEED_URL = "https://update.skrunk.org/desktop/latest.json";
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
const isSelfUpdatingDesktop = isTauri && /Windows|Macintosh|Mac OS X/i.test(ua);
const isLinuxDesktop = isTauri && /Linux/i.test(ua) && !/Android/i.test(ua);
let pendingDesktopUpdate: Update | null = null;
export const DESKTOP_UPDATE_URL = "desktop";

const UPDATE_URL = "https://update.skrunk.org/latest.json";

export interface UpdateInfo {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  changelog: string;
}

export interface UpdateCheckResult {
  available: true;
  versionName: string;
  changelog: string;
  apkUrl: string;
  /** Nothing to install in-app: apkUrl is a download page/file to open. */
  manual?: boolean;
}

export type DownloadProgressCallback = (downloaded: number, total: number) => void;

let cachedVersionCode: number | null = null;

async function getCurrentVersionCode(): Promise<number> {
  if (cachedVersionCode !== null) return cachedVersionCode;
  try {
    const info = await App.getInfo();
    cachedVersionCode = parseInt(info.build) || 0;
  } catch {
    cachedVersionCode = 0;
  }
  return cachedVersionCode;
}

async function checkForDesktopUpdate(): Promise<UpdateCheckResult | null> {
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 10000 });
    if (!update) return null;
    pendingDesktopUpdate = update;
    return {
      available: true,
      versionName: update.version,
      changelog: update.body ?? "",
      apkUrl: DESKTOP_UPDATE_URL,
    };
  } catch {
    return null;
  }
}

/** "1.3.10" > "1.3.9". Missing parts count as 0; anything after a "-" is ignored. */
function isNewer(remote: string, current: string): boolean {
  const parts = (v: string) => v.split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);
  const a = parts(remote);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

async function checkForLinuxUpdate(): Promise<UpdateCheckResult | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(DESKTOP_FEED_URL, { signal: controller.signal, cache: "no-store" });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const feed: { version?: string; notes?: string; linux?: { url?: string } } = await resp.json();
    if (!feed.version || !feed.linux?.url) return null;
    const { getVersion } = await import("@tauri-apps/api/app");
    if (!isNewer(feed.version, await getVersion())) return null;
    return {
      available: true,
      versionName: feed.version,
      changelog: feed.notes ?? "",
      apkUrl: feed.linux.url,
      manual: true,
    };
  } catch {
    return null;
  }
}

/** Opens a manual update's download in the system browser. */
export async function openUpdateDownload(url: string): Promise<void> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

async function installDesktopUpdate(onProgress?: DownloadProgressCallback): Promise<void> {
  const update = pendingDesktopUpdate;
  if (!update) throw new Error("No update to install");
  let total = 0;
  let downloaded = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") total = event.data.contentLength ?? 0;
    else if (event.event === "Progress") {
      downloaded += event.data.chunkLength;
      onProgress?.(downloaded, total);
    }
  });
  // Windows closes the app itself to run the installer, which reopens it.
  // Elsewhere, restart into the new version.
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

export async function checkForUpdate(): Promise<UpdateCheckResult | null> {
  if (isSelfUpdatingDesktop) return checkForDesktopUpdate();
  if (isLinuxDesktop) return checkForLinuxUpdate();
  // The update feed only ships APKs. On iOS (and the web) there is nothing
  // this flow can install, so never offer it there.
  if (Capacitor.getPlatform() !== "android") return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const resp = await fetch(UPDATE_URL, { signal: controller.signal });
    clearTimeout(timeout);

    if (!resp.ok) return null;

    const remote: UpdateInfo = await resp.json();
    const currentVersionCode = await getCurrentVersionCode();

    if (currentVersionCode === 0) return null;

    if (remote.versionCode > currentVersionCode) {
      return {
        available: true,
        versionName: remote.versionName,
        changelog: remote.changelog,
        apkUrl: remote.apkUrl,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export async function downloadAndInstall(
  apkUrl: string,
  onProgress?: DownloadProgressCallback,
): Promise<void> {
  if (apkUrl === DESKTOP_UPDATE_URL) return installDesktopUpdate(onProgress);
  const resp = await fetch(apkUrl);
  const total = parseInt(resp.headers.get("content-length") || "0", 10);
  const reader = resp.body!.getReader();

  const chunks: Uint8Array[] = [];
  let downloaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    downloaded += value.length;
    onProgress?.(downloaded, total);
  }

  const blob = new Blob(chunks as unknown as BlobPart[]);
  const base64 = await blobToBase64(blob);

  const result = await Filesystem.writeFile({
    path: "update.apk",
    data: base64,
    directory: Directory.Cache,
  });

  await ApkInstaller.install({ filePath: result.uri });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
