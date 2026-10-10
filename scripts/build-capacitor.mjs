import { execSync } from "child_process";
import { existsSync, copyFileSync, mkdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { findAndroidJdk, gradleEnv } from "./find-jdk.mjs";

const isRelease = process.argv.includes("release") || process.argv.includes("--release");

const ROOT = resolve(import.meta.dirname, "..");
const CAPACITOR = resolve(ROOT, "capacitor");
const ANDROID = resolve(CAPACITOR, "android");
const APK_SRC = resolve(ANDROID, "app", "build", "outputs", "apk", isRelease ? "release" : "debug", isRelease ? "app-release.apk" : "app-debug.apk");
const OUT_DIR = resolve(ROOT, isRelease ? "android release" : "android test");
const UPDATES_DIR = resolve(ROOT, "dist-updates", "apks");

// Read versionName from build.gradle
const buildGradle = readFileSync(resolve(ANDROID, "app", "build.gradle"), "utf-8");
const versionMatch = buildGradle.match(/versionName\s+"([^"]+)"/);
const versionName = versionMatch ? versionMatch[1] : "unknown";
const outName = `skrunkcontrollerv${versionName}.apk`;
const OUT_FILE = resolve(OUT_DIR, outName);
const UPDATES_FILE = resolve(UPDATES_DIR, outName);

console.log(`Building ${isRelease ? "RELEASE" : "TEST"} APK (${outName})...`);

// Resolve the JDK up front. Gradle dies on an unsupported JVM ("Unsupported
// class file major version NN") only after the web build has already run, so
// checking here saves a pointless couple of minutes.
let jdk;
try {
  jdk = findAndroidJdk();
  console.log(`Gradle JVM: JDK ${jdk.version} (${jdk.source}) — ${jdk.home}`);
} catch (e) {
  console.error(`\nERROR: ${e.message}`);
  process.exit(1);
}

// Step 1: Build web app
console.log("\n[1/3] Building web app...");
execSync("npx tsc -b && npx vite build", { stdio: "inherit", cwd: ROOT });

// Step 2: Copy to Capacitor
// sync, not copy: it also registers any native plugins added since last time.
console.log("\n[2/3] Syncing to Capacitor...");
execSync("npx cap sync android", { stdio: "inherit", cwd: CAPACITOR });

// Step 3: Build APK
console.log(`\n[3/3] Building Android APK...`);
execSync(`gradlew assemble${isRelease ? "Release" : "Debug"}`, {
  stdio: "inherit",
  cwd: ANDROID,
  shell: "cmd.exe",
  env: gradleEnv(jdk), // gradlew.bat takes its JVM from JAVA_HOME
});

// Step 4: Copy APK to both output directory and dist-updates/apks/
if (!existsSync(APK_SRC)) {
  console.error(`\nERROR: APK not found at ${APK_SRC}`);
  process.exit(1);
}
mkdirSync(OUT_DIR, { recursive: true });
copyFileSync(APK_SRC, OUT_FILE);

mkdirSync(UPDATES_DIR, { recursive: true });
copyFileSync(APK_SRC, UPDATES_FILE);

console.log(`\nDone! APK saved to:`);
console.log(`  ${OUT_FILE}`);
console.log(`  ${UPDATES_FILE}`);
