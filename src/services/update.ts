import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Filesystem, Directory } from "@capacitor/filesystem";
import ApkInstaller from "./apk-installer";
import type { Update } from "@tauri-apps/plugin-updater";

// Windows app (Tauri): its own signed feed at update.skrunk.org/desktop/,
// read by the Tauri updater plugin. The Mac and Linux apps don't update
// themselves (yet).
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const isWindowsApp = isTauri && /Windows/i.test(navigator.userAgent);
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
  if (isWindowsApp) return checkForDesktopUpdate();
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
