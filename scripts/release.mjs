#!/usr/bin/env node
/**
 * One-command release pipeline for Skrunks Switch Controller.
 *
 *   npm run release              # patch bump: 1.2.5 -> 1.2.6, versionCode 13 -> 14
 *   npm run release -- --minor   # 1.2.5 -> 1.3.0
 *   npm run release -- --major   # 1.2.5 -> 2.0.0
 *   npm run release -- --dry-run # show every change, write nothing
 *   npm run release -- --skip-apk        # web build only (Android version and latest.json untouched)
 *   npm run release -- --skip-web        # APK + latest.json only
 *   npm run release -- --release         # release APK + release/ web dir
 *   npm run release -- --changelog "..." # skip the interactive prompt
 *   (or put the notes in dist-updates/android-changelog.txt, first line "version: x.y.z")
 *
 * Steps:
 *   0. Preflight  — verify build.gradle / latest.json agree and the repo is sane
 *   1. Bump       — build.gradle versionCode + versionName
 *   2. Web        — tsc + vite build, copied into testing/{decimal} (or release/)
 *   3. APK        — gradle assemble, copied to "android test/" + dist-updates/apks/
 *   4. latest.json— regenerated so versionCode/versionName/apkUrl always match
 *
 * Anything that fails aborts the run. Version bumps are written to build.gradle
 * only AFTER preflight passes, and latest.json is written LAST — so a failed APK
 * build can never leave clients seeing an update that doesn't exist (which would
 * cause the update prompt to reappear on every launch).
 */

import {
  readFileSync, writeFileSync, existsSync, mkdirSync,
  cpSync, rmSync, copyFileSync, statSync,
} from 'fs';
import { execSync } from 'child_process';
import { resolve, join } from 'path';
import { createInterface } from 'readline';
import { findAndroidJdk, gradleEnv, MIN_JDK, MAX_JDK } from './find-jdk.mjs';
import { assembleWeb } from './site.mjs';

const ROOT = resolve(import.meta.dirname, '..');

const GRADLE      = resolve(ROOT, 'capacitor', 'android', 'app', 'build.gradle');
const LATEST_JSON = resolve(ROOT, 'dist-updates', 'latest.json');
const APKS_DIR    = resolve(ROOT, 'dist-updates', 'apks');
const STATE       = resolve(ROOT, 'scripts', 'build-state.json');
const CAPACITOR   = resolve(ROOT, 'capacitor');
const ANDROID     = resolve(CAPACITOR, 'android');

const UPDATE_HOST = 'https://update.skrunk.org';

// ---------------------------------------------------------------- args

const argv       = process.argv.slice(2);
const has        = (f) => argv.includes(f);
const DRY        = has('--dry-run') || has('-n');
const IS_RELEASE = has('--release');
const SKIP_APK   = has('--skip-apk');
const SKIP_WEB   = has('--skip-web');
const BUMP       = has('--major') ? 'major' : has('--minor') ? 'minor' : 'patch';

const clFlag = argv.indexOf('--changelog');
const CHANGELOG_ARG = clFlag !== -1 ? argv[clFlag + 1] : null;

// ---------------------------------------------------------------- output

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};
const step = (n, total, msg) => console.log(`\n${C.cyan}${C.bold}[${n}/${total}]${C.reset} ${C.bold}${msg}${C.reset}`);
const ok   = (msg) => console.log(`  ${C.green}✓${C.reset} ${msg}`);
const info = (msg) => console.log(`  ${C.dim}${msg}${C.reset}`);
const warn = (msg) => console.log(`  ${C.yellow}!${C.reset} ${msg}`);

function die(msg, hint) {
  console.error(`\n${C.red}${C.bold}✗ ABORTED${C.reset} ${msg}`);
  if (hint) console.error(`  ${C.dim}${hint}${C.reset}`);
  process.exit(1);
}

/** Every mutation goes through here so --dry-run is honoured everywhere. */
function write(path, contents, label) {
  if (DRY) { info(`[dry-run] would write ${label ?? path}`); return; }
  writeFileSync(path, contents);
  ok(`wrote ${label ?? path}`);
}

function run(cmd, cwd, opts = {}) {
  if (DRY) { info(`[dry-run] would run: ${cmd}`); return; }
  execSync(cmd, { stdio: 'inherit', cwd, ...opts });
}

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question(question, (a) => { rl.close(); res(a); }));
}

// ---------------------------------------------------------------- 0. preflight

// Steps are numbered 1-5; preflight is step 0 so the count stays stable
// regardless of which stages get skipped.
const TOTAL = 5;
step(0, TOTAL, 'Preflight checks');

if (!existsSync(GRADLE))      die(`build.gradle not found at ${GRADLE}`);
if (!existsSync(LATEST_JSON)) die(`latest.json not found at ${LATEST_JSON}`);

// Every package in package.json has to be installed BEFORE the version bump.
// A dependency added since the last `npm install` otherwise fails the web
// build after build.gradle was already bumped, and the next run bumps again.
{
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf-8'));
  const wanted = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const missing = wanted.filter((name) => !existsSync(resolve(ROOT, 'node_modules', name, 'package.json')));
  if (missing.length) {
    die(
      `${missing.length} package(s) not installed: ${missing.join(', ')}`,
      'Run `npm install` in the project folder, then run the release again. Nothing was bumped.',
    );
  }
  ok('all packages installed');
}

const gradleSrc = readFileSync(GRADLE, 'utf-8');

const codeMatch = gradleSrc.match(/versionCode\s+(\d+)/);
const nameMatch = gradleSrc.match(/versionName\s+"([^"]+)"/);
if (!codeMatch) die('Could not parse versionCode from build.gradle');
if (!nameMatch) die('Could not parse versionName from build.gradle');

const curCode = parseInt(codeMatch[1], 10);
const curName = nameMatch[1];

let latest;
try { latest = JSON.parse(readFileSync(LATEST_JSON, 'utf-8')); }
catch (e) { die(`latest.json is not valid JSON — ${e.message}`); }

info(`build.gradle : versionCode ${curCode}, versionName ${curName}`);
info(`latest.json  : versionCode ${latest.versionCode}, versionName ${latest.versionName}`);

// Drift is expected if a previous run bumped the gradle but never published.
// It's only fatal if latest.json is AHEAD — that means clients are being told
// about a build that was never produced, so every launch re-prompts to update.
if (latest.versionCode > curCode) {
  die(
    `latest.json (versionCode ${latest.versionCode}) is AHEAD of build.gradle (${curCode}).`,
    'Clients are being offered an APK that was never built — this causes an endless update loop.\n' +
    '  Fix build.gradle to match, or re-run once the missing APK is published.',
  );
}
if (latest.versionCode < curCode) {
  warn(`latest.json is ${curCode - latest.versionCode} version(s) behind build.gradle — this run will resync them.`);
} else {
  ok('build.gradle and latest.json are in sync');
}

// The APK latest.json currently points at should exist, otherwise the previous
// release was never actually published.
if (latest.apkUrl) {
  const prevApk = resolve(APKS_DIR, latest.apkUrl.split('/').pop());
  if (existsSync(prevApk)) ok(`previously published APK present (${(statSync(prevApk).size / 1e6).toFixed(1)} MB)`);
  else warn(`APK referenced by current latest.json is missing: ${prevApk}`);
}

// Resolve the JDK here, in preflight, rather than at the gradle call in step 3.
// Gradle fails on an unsupported JVM before it compiles anything ("Unsupported
// class file major version NN"), and by then the version bump has already been
// written to build.gradle — leaving the repo half-released. Failing here keeps
// the "nothing is mutated until preflight passes" guarantee intact.
let JDK = null;
if (SKIP_APK) {
  info('JDK check skipped (--skip-apk)');
} else {
  try {
    JDK = findAndroidJdk();
    ok(`JDK ${JDK.version} (${JDK.source}) — ${JDK.home}`);
  } catch (e) {
    die(e.message, `Gradle and AGP need JDK ${MIN_JDK}-${MAX_JDK}; whatever is on PATH right now isn't usable.`);
  }
}

// ---------------------------------------------------------------- 1. version

// A web-only run (--skip-apk) leaves the Android version alone. It used to
// bump build.gradle and then write latest.json for an APK that was never
// built, which would have every phone prompting for an update that 404s.
step(1, TOTAL, SKIP_APK ? 'Version — unchanged (--skip-apk is web only)' : 'Bump version');

const parts = curName.split('.').map((n) => parseInt(n, 10));
while (parts.length < 3) parts.push(0);
if (parts.some(Number.isNaN)) die(`versionName "${curName}" is not in x.y.z form — bump it manually this once.`);

let [maj, min, pat] = parts;
if (BUMP === 'major')      { maj++; min = 0; pat = 0; }
else if (BUMP === 'minor') { min++; pat = 0; }
else                       { pat++; }

const newName = `${maj}.${min}.${pat}`;
const newCode = curCode + 1;
const apkName = `skrunkcontrollerv${newName}.apk`;
const apkUrl  = `${UPDATE_HOST}/apks/${apkName}`;

if (SKIP_APK) {
  info(`Android stays at ${curName} (${curCode})`);
} else {
  console.log(`  ${C.bold}${curName} (${curCode})  →  ${C.green}${newName} (${newCode})${C.reset}  ${C.dim}[${BUMP}]${C.reset}`);

  if (existsSync(resolve(APKS_DIR, apkName))) {
    warn(`${apkName} already exists in dist-updates/apks/ and will be overwritten.`);
  }

  const bumpedGradle = gradleSrc
    .replace(/versionCode\s+\d+/,      `versionCode ${newCode}`)
    .replace(/versionName\s+"[^"]+"/,  `versionName "${newName}"`);

  // Guard against a regex that silently matched nothing.
  if (!bumpedGradle.includes(`versionCode ${newCode}`) || !bumpedGradle.includes(`versionName "${newName}"`)) {
    die('Version replacement in build.gradle produced no change — refusing to continue.');
  }
  write(GRADLE, bumpedGradle, `build.gradle (${newName} / ${newCode})`);
}

// ---------------------------------------------------------------- 2. web build

let webDir = null;

if (SKIP_WEB) {
  step(2, TOTAL, 'Web build — skipped (--skip-web)');
} else {
  step(2, TOTAL, `Web build → ${IS_RELEASE ? 'release' : 'testing'}/`);

  let state = { testCount: 0, releaseCount: 0 };
  try { state = JSON.parse(readFileSync(STATE, 'utf-8')); } catch { warn('build-state.json unreadable, starting counters at 0'); }

  let webVersion;
  if (IS_RELEASE) { state.releaseCount++; webVersion = `1.${state.releaseCount}`; }
  else            { state.testCount++;    webVersion = (state.testCount / 10).toFixed(1); }

  webDir = join(ROOT, IS_RELEASE ? 'release' : 'testing', webVersion);
  info(`target: ${webDir}`);

  run('npx tsc -b && npx vite build', ROOT);

  if (!DRY) {
    if (!existsSync(resolve(ROOT, 'dist'))) die('vite build finished but dist/ is missing.');
    // Homepage at the root, the web app in app/ (scripts/site.mjs). Upload
    // the folder's contents to the switch.skrunk.org web root as they are.
    assembleWeb(resolve(ROOT, 'dist'), webDir);
    writeFileSync(STATE, JSON.stringify(state, null, 2));
    ok(`web ${webVersion} → ${webDir} (homepage at /, app at /app/)`);
  }
}

// Web only: nothing Android-side to do, so stop here, before the APK,
// changelog and latest.json steps.
if (SKIP_APK) {
  console.log(`\n${C.green}${C.bold}${DRY ? 'Dry run complete — nothing was written.' : 'Web build ready.'}${C.reset}`);
  if (webDir) console.log(`  web       ${webDir}`);
  console.log(`  ${C.dim}Android version and latest.json were not touched.${C.reset}`);
  process.exit(0);
}

// ---------------------------------------------------------------- 3. APK

if (SKIP_APK) {
  step(3, TOTAL, 'APK build — skipped (--skip-apk)');
} else {
  step(3, TOTAL, `Android APK (${IS_RELEASE ? 'release' : 'debug'})`);

  // sync, not copy: it also registers any native plugins added since last time.
  run('npx cap sync android', CAPACITOR);

  // JAVA_HOME is forced here rather than inherited: gradlew.bat resolves its JVM
  // from JAVA_HOME first, so this is what actually pins the build to a supported
  // JDK regardless of what the shell had set.
  info(`gradle JVM: JDK ${JDK.version} @ ${JDK.home}`);
  run(`gradlew assemble${IS_RELEASE ? 'Release' : 'Debug'}`, ANDROID, {
    shell: 'cmd.exe',
    env: gradleEnv(JDK),
  });

  const apkSrc = resolve(
    ANDROID, 'app', 'build', 'outputs', 'apk',
    IS_RELEASE ? 'release' : 'debug',
    IS_RELEASE ? 'app-release.apk' : 'app-debug.apk',
  );

  if (!DRY) {
    if (!existsSync(apkSrc)) die(`APK not found at ${apkSrc}`, 'Gradle reported success but produced no artifact.');

    const outDir = resolve(ROOT, IS_RELEASE ? 'android release' : 'android test');
    mkdirSync(outDir, { recursive: true });
    mkdirSync(APKS_DIR, { recursive: true });
    copyFileSync(apkSrc, resolve(outDir, apkName));
    copyFileSync(apkSrc, resolve(APKS_DIR, apkName));

    ok(`${apkName} (${(statSync(apkSrc).size / 1e6).toFixed(1)} MB)`);
    info(resolve(outDir, apkName));
    info(resolve(APKS_DIR, apkName));
  }
}

// ---------------------------------------------------------------- 4. changelog

step(4, TOTAL, 'Changelog');

function toBullets(raw) {
  return raw
    .split(/\r?\n|;/)
    .map((l) => l.trim().replace(/^[•\-*]\s*/, ''))
    .filter(Boolean)
    .map((l) => `• ${l}`)
    .join('\n');
}

let changelog;

// dist-updates/android-changelog.txt, when its first line names the version
// being released ("version: 1.3.3"). Same pattern as ios-changelog.txt and
// desktop-changelog.txt. Written ahead of time, so the release never depends
// on the interactive prompt, which got skipped (no TTY) and published a
// "• Version x.y.z" placeholder twice.
function changelogFromFile() {
  const file = resolve(ROOT, 'dist-updates', 'android-changelog.txt');
  if (!existsSync(file)) return null;
  const [first, ...rest] = readFileSync(file, 'utf-8').replace(/\r/g, '').split('\n');
  const m = first.match(/^version:\s*(\S+)/i);
  if (!m || m[1] !== newName) {
    warn(`android-changelog.txt is for ${m ? m[1] : 'no version'}, not ${newName} — ignoring it`);
    return null;
  }
  const body = rest.join('\n').trim();
  return body ? toBullets(body) : null;
}

const fromFile = CHANGELOG_ARG ? null : changelogFromFile();

if (CHANGELOG_ARG) {
  changelog = toBullets(CHANGELOG_ARG);
  info('using --changelog flag');
} else if (fromFile) {
  changelog = fromFile;
  info('using dist-updates/android-changelog.txt');
} else if (!process.stdin.isTTY) {
  changelog = `• Version ${newName}`;
  warn('no TTY available — using a placeholder changelog');
} else {
  console.log(`  ${C.dim}Enter changelog lines for ${newName}. Blank line when done.${C.reset}`);
  console.log(`  ${C.dim}(bullets are added automatically)${C.reset}\n`);
  const lines = [];
  for (;;) {
    const line = (await ask(`  ${lines.length + 1}> `)).trim();
    if (!line) break;
    lines.push(line);
  }
  if (!lines.length) {
    changelog = `• Version ${newName}`;
    warn('empty changelog — using a placeholder');
  } else {
    changelog = toBullets(lines.join('\n'));
  }
}

console.log(`\n${C.dim}${changelog.split('\n').map((l) => '    ' + l).join('\n')}${C.reset}`);

// ---------------------------------------------------------------- 5. latest.json

// Written LAST and only once the APK actually exists on disk, so clients are
// never told about a build that failed halfway through.
step(5, TOTAL, 'Update latest.json');

if (!SKIP_APK && !DRY && !existsSync(resolve(APKS_DIR, apkName))) {
  die(
    `Refusing to publish latest.json — ${apkName} is not in dist-updates/apks/.`,
    'Publishing it anyway would make every client prompt to update forever.',
  );
}

const nextLatest = {
  versionCode: newCode,
  versionName: newName,
  apkUrl,
  changelog,
};

write(LATEST_JSON, JSON.stringify(nextLatest, null, 2) + '\n', `latest.json (${newName})`);

// ---------------------------------------------------------------- summary

console.log(`\n${C.green}${C.bold}${DRY ? 'Dry run complete — nothing was written.' : `Release ${newName} ready.`}${C.reset}`);
console.log(`  version   ${newName} (versionCode ${newCode})`);
if (webDir)      console.log(`  web       ${webDir}`);
if (!SKIP_APK)   console.log(`  apk       ${resolve(APKS_DIR, apkName)}`);
console.log(`  manifest  ${LATEST_JSON}`);

if (!DRY) {
  console.log(`\n${C.dim}Next: upload dist-updates/ (latest.json + apks/${apkName}) to ${UPDATE_HOST}${C.reset}`);
  if (webDir) console.log(`${C.dim}      upload ${IS_RELEASE ? 'release' : 'testing'}/ build to the web host${C.reset}`);
}
