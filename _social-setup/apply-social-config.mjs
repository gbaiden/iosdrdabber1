/**
 * Applies social-branch-only configuration to a worktree.
 *
 * Everything this touches is marked --skip-worktree afterwards, so these edits
 * stay local to the worktree and can never be committed or merged back into
 * main. package.json is deliberately NOT touched, because you will be adding
 * real dependencies (supabase-js) on this branch and those must commit normally.
 *
 * Usage: node apply-social-config.mjs <path-to-worktree>
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync, appendFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { resolve, join } from 'path';

const WT = process.argv[2];
if (!WT || !existsSync(WT)) {
  console.error(`ERROR: worktree path missing or does not exist: ${WT}`);
  process.exit(1);
}

const HERE = import.meta.dirname;
const APP_ID = 'com.skrunk.dabber.social';
const APP_LABEL = 'Skrunk Social';

// Deliberately absurd so the social APK never sees the real latest.json
// (versionCode ~25) as an update and try to overwrite itself with the
// production build.
const SOCIAL_VERSION_CODE = 9000;
const SOCIAL_VERSION_NAME = 's0.1';

const touched = [];
let warnings = 0;

function patch(relPath, edits) {
  const full = resolve(WT, relPath);
  if (!existsSync(full)) {
    console.warn(`  SKIP  ${relPath} (not found)`);
    warnings++;
    return;
  }
  let text = readFileSync(full, 'utf-8');
  let changed = false;
  for (const [find, replace, label] of edits) {
    if (!find.test(text)) {
      console.warn(`  WARN  ${relPath}: no match for ${label}`);
      warnings++;
      continue;
    }
    text = text.replace(find, replace);
    changed = true;
  }
  if (changed) {
    writeFileSync(full, text);
    touched.push(relPath);
    console.log(`  OK    ${relPath}`);
  }
}

console.log('\nPatching config...');

// 1. Capacitor app identity
patch('capacitor/capacitor.config.ts', [
  [/appId:\s*"[^"]+"/, `appId: "${APP_ID}"`, 'appId'],
  [/appName:\s*"[^"]+"/, `appName: "${APP_LABEL}"`, 'appName'],
]);

// 2. Android install identity. namespace stays com.skrunk.dabber so the Java
//    package path (java/com/skrunk/dabber/...) does not have to move; only
//    applicationId decides what installs as a separate app on the phone.
patch('capacitor/android/app/build.gradle', [
  [/applicationId\s+"[^"]+"/, `applicationId "${APP_ID}"`, 'applicationId'],
  [/versionCode\s+\d+/, `versionCode ${SOCIAL_VERSION_CODE}`, 'versionCode'],
  [/versionName\s+"[^"]+"/, `versionName "${SOCIAL_VERSION_NAME}"`, 'versionName'],
]);

// 3. Launcher label, so you can tell the two apps apart in the app drawer
patch('capacitor/android/app/src/main/res/values/strings.xml', [
  [/(<string name="app_name">)[^<]*(<\/string>)/, `$1${APP_LABEL}$2`, 'app_name'],
  [/(<string name="title_activity_main">)[^<]*(<\/string>)/, `$1${APP_LABEL}$2`, 'title_activity_main'],
]);

// 4. Replace the web build script with the path-relative version
const buildDest = resolve(WT, 'scripts', 'build.mjs');
if (existsSync(buildDest)) {
  copyFileSync(join(HERE, 'social-build.mjs'), buildDest);
  touched.push('scripts/build.mjs');
  console.log('  OK    scripts/build.mjs (replaced with worktree-relative version)');
} else {
  console.warn('  WARN  scripts/build.mjs not found');
  warnings++;
}

// 5. Reset build counters so social versions start at s0.1
const statePath = resolve(WT, 'scripts', 'build-state.json');
if (existsSync(statePath)) {
  writeFileSync(statePath, JSON.stringify({ testCount: 0, releaseCount: 0 }, null, 2));
  touched.push('scripts/build-state.json');
  console.log('  OK    scripts/build-state.json (reset to 0)');
}

// 6. Hard stop on releasing from this worktree. release.mjs regenerates
//    dist-updates/latest.json, which is what update.skrunk.org serves to every
//    real user. Publishing that from here would push the test build to them.
const releasePath = resolve(WT, 'scripts', 'release.mjs');
if (existsSync(releasePath)) {
  const src = readFileSync(releasePath, 'utf-8');
  if (!src.includes('SOCIAL WORKTREE GUARD')) {
    const guard = `// --- SOCIAL WORKTREE GUARD (local only, never committed) ---
console.error('\\n  Refusing to run.\\n\\n' +
  '  This is the social test worktree. release.mjs rewrites\\n' +
  '  dist-updates/latest.json, which update.skrunk.org serves to every real\\n' +
  '  user. Publishing from here would push the test build to all of them.\\n\\n' +
  '  Run releases from the main worktree instead.\\n');
process.exit(1);
// --- end guard ---

`;
    writeFileSync(releasePath, guard + src);
    touched.push('scripts/release.mjs');
    console.log('  OK    scripts/release.mjs (release blocked from this worktree)');
  }
}

// Keep every edit above local to this worktree forever.
console.log('\nMarking patched files skip-worktree...');
for (const f of touched) {
  try {
    execFileSync('git', ['update-index', '--skip-worktree', f], { cwd: WT });
    console.log(`  OK    ${f}`);
  } catch {
    console.warn(`  WARN  could not skip-worktree ${f}`);
    warnings++;
  }
}

// social-guard scratch files should not show up as untracked noise
try {
  const exclude = resolve(WT, '.git', 'info', 'exclude');
  if (existsSync(exclude)) appendFileSync(exclude, '\n.env.local\n');
} catch { /* worktrees share the main .git, harmless if this fails */ }

console.log(`\nDone${warnings ? ` with ${warnings} warning(s) - check above` : ''}.`);
console.log(`\n  App ID      ${APP_ID}`);
console.log(`  App label   ${APP_LABEL}`);
console.log(`  Builds      testing/s0.1, s0.2, ... inside the worktree only`);
console.log(`  Releasing   blocked from this worktree\n`);
