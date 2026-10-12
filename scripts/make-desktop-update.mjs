// Writes the update feed the desktop apps check (Tauri updater format).
//
//   node scripts/make-desktop-update.mjs [--windows <setup.exe> <setup.exe.sig>]
//     [--macos <app.tar.gz> <app.tar.gz.sig>] [--dmg <app.dmg>] [--linux <app.flatpak>] [--out <file>]
//
// Windows and Mac update themselves from their entries under "platforms"
// (signed; the app checks the signature against the key in tauri.conf.json).
// A flatpak can't be updated that way, so "linux" only tells the Linux app
// where the new .flatpak is, and the app offers a download link.
//
// Version comes from dist-updates/latest.json, so desktop always matches the
// Android release. "What's new" comes from dist-updates/desktop-changelog.txt
// when its first line names this version ("version: 1.3.3"), otherwise from
// latest.json's (Android) changelog, same as the iPhone notes.
//
// Upload the result to https://update.skrunk.org/desktop/latest.json and the
// installers to https://update.skrunk.org/desktop/<same file names>. The
// installers go up FIRST: once latest.json is live, apps start downloading.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { basename, dirname, resolve } from "path";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = "https://update.skrunk.org/desktop";

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--windows" || a === "--macos") opts[a.slice(2)] = [args[++i], args[++i]];
  else if (a === "--linux" || a === "--out" || a === "--dmg") opts[a.slice(2)] = args[++i];
  else {
    console.error(`unknown argument ${a}`);
    process.exit(1);
  }
}
for (const k of ["windows", "macos"]) {
  if (opts[k] && (!opts[k][0] || !opts[k][1])) {
    console.error(`--${k} needs the file and its .sig`);
    process.exit(1);
  }
}
if (!opts.windows && !opts.macos && !opts.linux) {
  console.error("usage: node scripts/make-desktop-update.mjs [--windows exe sig] [--macos tar.gz sig] [--linux flatpak] [--out file]");
  process.exit(1);
}
const out = opts.out || resolve(ROOT, "dist-updates", "desktop", "latest.json");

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

const entry = ([file, sig]) => ({
  signature: readFileSync(sig, "utf-8").trim(),
  url: `${BASE}/${basename(file)}`,
});

const platforms = {};
if (opts.windows) platforms["windows-x86_64"] = entry(opts.windows);
if (opts.macos) {
  // One universal build serves both kinds of Mac.
  const mac = entry(opts.macos);
  platforms["darwin-aarch64"] = mac;
  platforms["darwin-x86_64"] = mac;
}

const feed = {
  version: latest.versionName,
  notes,
  pub_date: new Date().toISOString(),
  platforms,
};
if (opts.linux) feed.linux = { url: `${BASE}/${basename(opts.linux)}` };
// First-time downloads for the homepage (switch.skrunk.org), which reads this
// feed. The updater ignores this; the Mac updater uses the .app.tar.gz above.
feed.downloads = {};
if (opts.windows) feed.downloads.windows = `${BASE}/${basename(opts.windows[0])}`;
if (opts.dmg) feed.downloads.macos = `${BASE}/${basename(opts.dmg)}`;
if (opts.linux) feed.downloads.linux = `${BASE}/${basename(opts.linux)}`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
console.log(`${out}: ${feed.version} for ${[...Object.keys(platforms), ...(opts.linux ? ["linux (notice)"] : [])].join(", ")}`);
