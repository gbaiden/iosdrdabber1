// Writes the AltStore / SideStore source for the iOS app.
//
//   node scripts/make-altstore.mjs <path-to.ipa> [out.json]
//
// Version and build number come from dist-updates/latest.json, so the iOS
// source always matches the Android release. "What's new" comes from
// dist-updates/ios-changelog.txt when its first line names this version
// ("version: 1.3.1"), otherwise from latest.json's (Android) changelog. The file size is read
// from the .ipa itself (AltStore checks it). Upload the result to
// https://update.skrunk.org/altstore.json and the .ipa to
// https://update.skrunk.org/ios/<same file name>.
import { existsSync, readFileSync, statSync, writeFileSync } from "fs";
import { basename, resolve } from "path";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = "https://update.skrunk.org";

const ipa = process.argv[2];
const out = process.argv[3] || resolve(ROOT, "dist-updates", "altstore.json");
if (!ipa) {
  console.error("usage: node scripts/make-altstore.mjs <path-to.ipa> [out.json]");
  process.exit(1);
}

const latest = JSON.parse(readFileSync(resolve(ROOT, "dist-updates", "latest.json"), "utf-8"));

// iPhone-only notes, if they're for this version.
let changelog = latest.changelog;
const iosNotes = resolve(ROOT, "dist-updates", "ios-changelog.txt");
if (existsSync(iosNotes)) {
  const [first, ...rest] = readFileSync(iosNotes, "utf-8").replace(/\r/g, "").split("\n");
  const m = first.match(/^version:\s*(\S+)/i);
  if (m && m[1] === latest.versionName) {
    changelog = rest.join("\n").trim();
  } else {
    // ::warning:: shows up on the GitHub Actions run.
    console.log(`::warning::ios-changelog.txt is for ${m ? m[1] : "no version"}, not ${latest.versionName}. Using the Android changelog.`);
  }
}
const size = statSync(ipa).size;
const today = new Date().toISOString().slice(0, 10);

const bluetooth = "This app uses Bluetooth to find and control your Switch 2 or Switch Go.";

const source = {
  name: "Skrunk's Switch Controller",
  identifier: "org.skrunk.switch",
  sourceURL: `${BASE}/altstore.json`,
  subtitle: "Switch 2 & Switch Go controller",
  description: "Unofficial controller app for the Dr Dabber Switch 2 and Switch Go. Tracking free.",
  iconURL: `${BASE}/icon.png`,
  website: "https://switch.skrunk.org",
  tintColor: "191C33",
  apps: [
    {
      name: "Skrunk's Switch Controller",
      bundleIdentifier: "com.skrunk.dabber",
      developerName: "Skrunkle",
      subtitle: "Switch 2 & Switch Go controller",
      localizedDescription:
        "Unofficial controller for the Dr Dabber Switch 2 and Switch Go. Profiles, custom heat curves, " +
        "hold, light modes, stats, share codes, and an optional Social tab with friends and leaderboards.",
      iconURL: `${BASE}/icon.png`,
      tintColor: "191C33",
      category: "utilities",
      screenshots: [],
      appPermissions: {
        entitlements: [],
        privacy: {
          NSBluetoothAlwaysUsageDescription: bluetooth,
          NSBluetoothPeripheralUsageDescription: bluetooth,
        },
      },
      versions: [
        {
          version: latest.versionName,
          buildVersion: String(latest.versionCode),
          date: today,
          localizedDescription: changelog,
          downloadURL: `${BASE}/ios/${basename(ipa)}`,
          size,
          minOSVersion: "15.0",
        },
      ],
    },
  ],
  news: [],
};

writeFileSync(out, JSON.stringify(source, null, 2) + "\n");
console.log(`altstore.json -> ${out}`);
console.log(`  ${latest.versionName} (${latest.versionCode}), ${size} bytes, ${source.apps[0].versions[0].downloadURL}`);
