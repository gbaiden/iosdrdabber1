// Writes the update feed the Windows app checks (Tauri updater format).
//
//   node scripts/make-desktop-update.mjs <setup.exe> <setup.exe.sig> [out.json]
//
// Version comes from dist-updates/latest.json, so desktop always matches the
// Android release. "What's new" comes from dist-updates/desktop-changelog.txt
// when its first line names this version ("version: 1.3.3"), otherwise from
// latest.json's (Android) changelog, same as the iPhone notes.
//
// Upload the result to https://update.skrunk.org/desktop/latest.json and the
// installer to https://update.skrunk.org/desktop/<same file name>. The
// installer goes up FIRST: once latest.json is live, apps start downloading.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { basename, dirname, resolve } from "path";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = "https://update.skrunk.org/desktop";

const [exe, sig, outArg] = process.argv.slice(2);
if (!exe || !sig) {
  console.error("usage: node scripts/make-desktop-update.mjs <setup.exe> <setup.exe.sig> [out.json]");
  process.exit(1);
}
const out = outArg || resolve(ROOT, "dist-updates", "desktop", "latest.json");

const latest = JSON.parse(readFileSync(resolve(ROOT, "dist-updates", "latest.json"), "utf-8"));

let notes = latest.changelog;
const desktopNotes = resolve(ROOT, "dist-updates", "desktop-changelog.txt");
if (existsSync(desktopNotes)) {
  const [first, ...rest] = readFileSync(desktopNotes, "utf-8").replace(/\r/g, "").split("\n");
  const m = first.match(/^version:\s*(\S+)/i);
  if (m && m[1] === latest.versionName) {
    notes = rest.join("\n").trim();
  } else {
    console.log(`::warning::desktop-changelog.txt is for ${m ? m[1] : "no version"}, not ${latest.versionName}. Using the Android changelog.`);
  }
}

const feed = {
  version: latest.versionName,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(sig, "utf-8").trim(),
      url: `${BASE}/${basename(exe)}`,
    },
  },
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
console.log(`${out}: ${feed.version} -> ${feed.platforms["windows-x86_64"].url}`);
