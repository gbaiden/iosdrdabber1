import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Filesystem, Directory } from "@capacitor/filesystem";
import ApkInstaller from "./apk-installer";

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

export async function checkForUpdate(): Promise<UpdateCheckResult | null> {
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
