/**
 * One-time Android setup for the social worktree.
 *
 * capacitor/android/ is untracked in git, so a fresh worktree has no Android
 * project at all, and the native bits you hand-wrote (MainActivity,
 * ApkInstallerPlugin, splash, launcher icons, manifest) exist only in the main
 * folder. This generates the project and pulls those across.
 *
 *   node scripts/social-android-setup.mjs
 *
 * Re-runnable. Skips generation if android/ already exists.
 */
import { existsSync, mkdirSync, cpSync, rmSync, statSync, readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { resolve, dirname, join } from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const CAPACITOR = resolve(ROOT, 'capacitor');
const ANDROID = resolve(CAPACITOR, 'android');

// The main worktree, where the native customizations live.
const MAIN = resolve(ROOT, '..', 'drdabber app');
const MAIN_ANDROID = resolve(MAIN, 'capacitor', 'android');

const NAMESPACE = 'com.skrunk.dabber';            // Java package — must match the copied sources
const APP_ID    = 'com.skrunk.dabber.social';     // install identity — separate app on the phone
const APP_NAME  = 'Skrunk Social';
const VERSION_CODE = 9000;                        // never below the real latest.json
const VERSION_NAME = 's0.1';

const step = (n, msg) => console.log(`\n[${n}/6] ${msg}`);
const warn = (msg) => console.warn(`  WARN  ${msg}`);
const ok   = (msg) => console.log(`  ok    ${msg}`);

if (!existsSync(MAIN_ANDROID)) {
  console.error(`\nERROR: can't find the main worktree's Android project at:\n  ${MAIN_ANDROID}\n`);
  console.error('Expected the main folder beside this one. Edit MAIN at the top of this file if it lives elsewhere.\n');
  process.exit(1);
}

// ---------------------------------------------------------------- 1. generate
step(1, 'Generating the Android project');
if (existsSync(ANDROID)) {
  ok('android/ already exists, skipping generation');
} else {
  execSync('npx cap add android', { stdio: 'inherit', cwd: CAPACITOR });
  ok('created');
}

// ------------------------------------------------------------- 2. identity
// cap add reads appId from capacitor.config.ts, which is already the social
// one, so it generates namespace AND applicationId as com.skrunk.dabber.social
// and puts MainActivity under com/skrunk/dabber/social/. We want the namespace
// back at com.skrunk.dabber so the copied Java sources land in the right
// package, while applicationId stays social so both apps install side by side.
step(2, 'Setting app identity');
const gradlePath = resolve(ANDROID, 'app', 'build.gradle');
let gradle = readFileSync(gradlePath, 'utf-8');

const edits = [
  [/namespace\s*=?\s*"[^"]+"/, `namespace = "${NAMESPACE}"`, 'namespace'],
  [/applicationId\s+"[^"]+"/, `applicationId "${APP_ID}"`, 'applicationId'],
  [/versionCode\s+\d+/, `versionCode ${VERSION_CODE}`, 'versionCode'],
  [/versionName\s+"[^"]+"/, `versionName "${VERSION_NAME}"`, 'versionName'],
];
for (const [find, replace, label] of edits) {
  if (!find.test(gradle)) { warn(`no match for ${label}`); continue; }
  gradle = gradle.replace(find, replace);
  ok(label);
}
writeFileSync(gradlePath, gradle);

// ------------------------------------------------------------ 3. java sources
step(3, 'Copying native sources');
const genJava = resolve(ANDROID, 'app/src/main/java/com/skrunk/dabber/social');
if (existsSync(genJava)) {
  rmSync(genJava, { recursive: true, force: true });
  ok('removed the generated com.skrunk.dabber.social package');
}
const javaFrom = resolve(MAIN_ANDROID, 'app/src/main/java/com/skrunk/dabber');
const javaTo   = resolve(ANDROID, 'app/src/main/java/com/skrunk/dabber');
mkdirSync(dirname(javaTo), { recursive: true });
cpSync(javaFrom, javaTo, { recursive: true });
ok('MainActivity.java + ApkInstallerPlugin.java');

// ------------------------------------------------------------- 4. resources
step(4, 'Copying manifest, icons and splash');
const copies = [
  ['app/src/main/AndroidManifest.xml',           'manifest (FileProvider, permissions)'],
  ['app/src/main/res/drawable',                  'splash'],
  ['app/src/main/res/drawable-v24',              'icon foreground'],
  ['app/src/main/res/values/styles.xml',         'themes'],
  ['app/src/main/res/xml',                       'file_paths.xml'],
];
for (const density of ['mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi','anydpi-v26']) {
  copies.push([`app/src/main/res/mipmap-${density}`, `launcher icon (${density})`]);
}
for (const [rel, label] of copies) {
  const from = resolve(MAIN_ANDROID, rel);
  if (!existsSync(from)) { warn(`missing in main worktree: ${rel}`); continue; }
  const to = resolve(ANDROID, rel);

  // Resource DIRECTORIES are replaced, not merged. cap add generates its own
  // splash.xml, and merging left that sitting next to the splash.png copied
  // from main — two resources both named "splash", which Android refuses with
  // "Duplicate resources". Anything generated in these folders is a template
  // default that main's version is meant to supersede anyway.
  const isDir = statSync(from).isDirectory();
  if (isDir && existsSync(to)) rmSync(to, { recursive: true, force: true });

  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  ok(isDir ? `${label} (replaced)` : label);
}

// ------------------------------------------------------------ 5. launcher name
step(5, 'Setting the launcher name');
const stringsPath = resolve(ANDROID, 'app/src/main/res/values/strings.xml');
if (existsSync(stringsPath)) {
  let s = readFileSync(stringsPath, 'utf-8');
  s = s.replace(/(<string name="app_name">)[^<]*(<\/string>)/, `$1${APP_NAME}$2`);
  s = s.replace(/(<string name="title_activity_main">)[^<]*(<\/string>)/, `$1${APP_NAME}$2`);
  writeFileSync(stringsPath, s);
  ok(`app_name = ${APP_NAME}`);
} else {
  warn('strings.xml not found');
}

// ------------------------------------------------------------ 6. SDK path
// local.properties tells Gradle where the Android SDK is. It is machine
// specific and gitignored, so a fresh worktree has none and Gradle fails with
// "SDK location not found" after an otherwise clean configure.
step(6, 'Pointing Gradle at the Android SDK');
const localProps = resolve(ANDROID, 'local.properties');

// Unescape Java properties form: sdk.dir=C\:\\Users\\me\\... -> C:\Users\me\...
const readSdkDir = (file) => {
  try {
    const m = readFileSync(file, 'utf-8').match(/^\s*sdk\.dir\s*=\s*(.+)$/m);
    if (!m) return null;
    return m[1].trim().replace(/\\:/g, ':').replace(/\\\\/g, '\\');
  } catch {
    return null;
  }
};

const candidates = [];
const mainProps = resolve(MAIN_ANDROID, 'local.properties');
if (existsSync(mainProps)) {
  const p = readSdkDir(mainProps);
  if (p) candidates.push([p, "the main worktree's local.properties"]);
}
if (process.env.ANDROID_HOME) candidates.push([process.env.ANDROID_HOME, 'ANDROID_HOME']);
if (process.env.ANDROID_SDK_ROOT) candidates.push([process.env.ANDROID_SDK_ROOT, 'ANDROID_SDK_ROOT']);
if (process.env.LOCALAPPDATA) {
  candidates.push([join(process.env.LOCALAPPDATA, 'Android', 'Sdk'), 'the default install location']);
}
candidates.push(['C:\\Android\\Sdk', 'C:\\Android\\Sdk']);

// Every candidate is checked for real. An earlier version copied the main
// worktree's local.properties unverified, which was useless when that file
// pointed at an SDK that no longer existed: Gradle reports a dead sdk.dir
// with the same "SDK location not found" message as a missing file, so it
// looked like the copy had not happened.
let chosen = null;
for (const [path, source] of candidates) {
  if (path && existsSync(path)) { chosen = [path, source]; break; }
}

if (existsSync(localProps) && readSdkDir(localProps) && existsSync(readSdkDir(localProps))) {
  ok('local.properties already points at a real SDK');
} else if (chosen) {
  const [path, source] = chosen;
  writeFileSync(localProps, `sdk.dir=${path.replace(/\\/g, '/')}\n`);
  ok(`sdk.dir=${path.replace(/\\/g, '/')}  (found via ${source})`);
} else {
  warn('No Android SDK found anywhere. Checked:');
  for (const [path, source] of candidates) warn(`  ${path}   (${source})`);
  warn('');
  warn('Install it via Android Studio\'s SDK Manager, or the command line tools,');
  warn('then set ANDROID_HOME and re-run this script.');
  warn(`This build needs platform 36 (see ${resolve(ANDROID, 'variables.gradle')}).`);
}

console.log(`
============================================================
  Done.

  App ID        ${APP_ID}    (installs alongside the real app)
  Launcher      ${APP_NAME}
  versionCode   ${VERSION_CODE}   (so it never self-updates into production)

  Now build:    npm run build:android
  Output:       android test/  and  dist-updates/apks/

  Releasing is still blocked from this worktree, on purpose.
============================================================
`);
