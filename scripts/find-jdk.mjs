/**
 * Locate a JDK that Gradle + AGP can actually build with.
 *
 * Why this exists: `gradlew` picks its JVM from JAVA_HOME (or PATH), and if that
 * happens to be a newer JDK than the Gradle distribution understands, the build
 * dies with an opaque error before it compiles a single line:
 *
 *     BUG! exception in phase 'semantic analysis' in source unit '_BuildScript_'
 *     Unsupported class file major version 69
 *
 * "major version 69" is JDK 25; 68 is 24, 67 is 23, and so on. Gradle 8.14 tops
 * out at Java 24, and the Android Gradle Plugin only officially supports 17-21.
 * So rather than depending on whatever JAVA_HOME points at, the build scripts
 * find a JDK in the supported range themselves and hand it to Gradle explicitly.
 *
 * Override with ANDROID_JAVA_HOME if you want a specific JDK:
 *     set ANDROID_JAVA_HOME=C:\Program Files\Eclipse Adoptium\jdk-21.0.5+11
 */

import { existsSync, readdirSync, statSync } from 'fs';
import { spawnSync } from 'child_process';
import { join } from 'path';

/** AGP 8.x supports 17-21. 21 is the version Android Studio itself ships. */
export const MIN_JDK = 17;
export const MAX_JDK = 21;
const PREFERRED_JDK = 21;

const isWin = process.platform === 'win32';
const javaBin = (home) => join(home, 'bin', isWin ? 'java.exe' : 'java');

/**
 * Ask a JDK what version it is. Returns the major version, or null if the path
 * isn't a working JDK.
 *
 * spawnSync rather than execFileSync because `java -version` writes to STDERR
 * and exits 0 — execFileSync only hands back stdout, so this would always come
 * up empty. spawnSync gives us both streams regardless of exit code.
 */
export function probeJavaVersion(home) {
  const bin = javaBin(home);
  if (!existsSync(bin)) return null;
  const r = spawnSync(bin, ['-version'], { encoding: 'utf-8', timeout: 15000 });
  if (r.error) return null;
  const text = `${r.stderr ?? ''}${r.stdout ?? ''}`;
  return text ? parseMajor(text) : null;
}

/** `openjdk version "21.0.5"` -> 21   |   `java version "1.8.0_401"` -> 8 */
export function parseMajor(versionOutput) {
  const m = versionOutput.match(/version\s+"(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  const first = parseInt(m[1], 10);
  if (first === 1) return m[2] ? parseInt(m[2], 10) : null; // legacy 1.8 scheme
  return Number.isNaN(first) ? null : first;
}

function dirsIn(parent) {
  try {
    return readdirSync(parent)
      .map((d) => join(parent, d))
      .filter((p) => { try { return statSync(p).isDirectory(); } catch { return false; } });
  } catch {
    return [];
  }
}

/**
 * Every place worth looking, roughly in order of "most likely to be the JDK the
 * user actually wants". Android Studio's bundled JBR comes first because if
 * you're building an Android app you almost certainly have it, it's always a
 * supported version, and it needs no separate install.
 */
function candidatePaths() {
  const out = [];
  const push = (p) => { if (p && !out.includes(p)) out.push(p); };

  const PF      = process.env.ProgramFiles || 'C:\\Program Files';
  const PF86    = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const LOCAL   = process.env.LOCALAPPDATA || '';

  // 1. Explicit opt-in, checked by the caller before this runs.
  push(process.env.ANDROID_JAVA_HOME);

  // 2. CI-style pinned homes (GitHub Actions sets JAVA_HOME_21_X64 etc).
  for (const [k, v] of Object.entries(process.env)) {
    if (/^JAVA_HOME_(\d+)/.test(k) && v) push(v);
  }

  if (isWin) {
    // 3. Android Studio's bundled JetBrains Runtime.
    for (const base of [PF, PF86, join(LOCAL, 'Programs')]) {
      push(join(base, 'Android', 'Android Studio', 'jbr'));
      push(join(base, 'Android', 'Android Studio Preview', 'jbr'));
      push(join(base, 'Android Studio', 'jbr'));
    }
    // 4. Standalone JDK installs from the usual vendors.
    for (const base of [PF, PF86, join(LOCAL, 'Programs')]) {
      for (const vendor of [
        'Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'Microsoft',
        'Amazon Corretto', 'Zulu', 'BellSoft', 'Semeru', 'RedHat', 'SapMachine',
      ]) {
        for (const d of dirsIn(join(base, vendor))) push(d);
      }
      for (const d of dirsIn(join(base, 'JetBrains'))) push(join(d, 'jbr'));
    }
  } else {
    push('/Applications/Android Studio.app/Contents/jbr/Contents/Home');
    for (const d of dirsIn('/Library/Java/JavaVirtualMachines')) push(join(d, 'Contents', 'Home'));
    for (const d of dirsIn('/usr/lib/jvm')) push(d);
    push('/usr/lib/jvm/default-java');
  }

  // 5. Whatever the environment already points at — fine if it's in range.
  push(process.env.JAVA_HOME);

  return out;
}

/**
 * Returns { home, version } for a usable JDK, or throws with a message that
 * explains what was wrong and where we looked.
 *
 * An explicit ANDROID_JAVA_HOME is never silently ignored: if it's set but
 * unusable we fail loudly rather than quietly picking something else, because
 * silently building against a different JDK than you asked for is worse than
 * not building at all.
 */
export function findAndroidJdk({ quiet = false } = {}) {
  const pinned = process.env.ANDROID_JAVA_HOME;
  if (pinned) {
    const v = probeJavaVersion(pinned);
    if (v == null) {
      throw new Error(`ANDROID_JAVA_HOME is set to "${pinned}" but no working java was found there.`);
    }
    if (v < MIN_JDK || v > MAX_JDK) {
      throw new Error(
        `ANDROID_JAVA_HOME points at JDK ${v}, which Gradle/AGP can't build with ` +
        `(need ${MIN_JDK}-${MAX_JDK}).`,
      );
    }
    return { home: pinned, version: v, source: 'ANDROID_JAVA_HOME' };
  }

  const searched = candidatePaths();
  const usable = [];
  const rejected = [];

  for (const home of searched) {
    const v = probeJavaVersion(home);
    if (v == null) continue;
    if (v >= MIN_JDK && v <= MAX_JDK) {
      // Exact preferred hit — no reason to keep probing (each probe spawns a JVM).
      if (v === PREFERRED_JDK) return { home, version: v, source: 'auto-detected' };
      usable.push({ home, version: v });
    } else {
      rejected.push({ home, version: v });
    }
  }

  if (usable.length) {
    usable.sort((a, b) => b.version - a.version); // newest supported wins
    return { ...usable[0], source: 'auto-detected' };
  }

  const found = rejected.length
    ? rejected.map((r) => `      JDK ${r.version}  ${r.home}`).join('\n')
    : '      (none)';

  throw new Error(
    `No JDK ${MIN_JDK}-${MAX_JDK} found — Gradle and the Android Gradle Plugin can't build without one.\n\n` +
    `  JDKs that were found but are out of range:\n${found}\n\n` +
    `  Fix by either:\n` +
    `    - installing Android Studio (its bundled JDK 21 is picked up automatically), or\n` +
    `    - installing Temurin 21 from https://adoptium.net/temurin/releases/?version=21, or\n` +
    `    - pointing at one you already have:  set ANDROID_JAVA_HOME=C:\\path\\to\\jdk-21` +
    (quiet ? '' : `\n\n  Searched ${searched.length} location(s).`),
  );
}

/** Env for a gradlew child process, with JAVA_HOME forced to the chosen JDK. */
export function gradleEnv(jdk) {
  return {
    ...process.env,
    JAVA_HOME: jdk.home,
    // gradlew.bat prefers JAVA_HOME, but strip JDK_HOME so nothing downstream
    // (or a stale daemon lookup) reintroduces the wrong JVM.
    JDK_HOME: undefined,
  };
}
