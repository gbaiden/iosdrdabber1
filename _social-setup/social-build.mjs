import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'fs';
import { execSync } from 'child_process';
import { join, resolve } from 'path';

// Resolve against the repo THIS SCRIPT lives in, not a hardcoded absolute path.
// This is what keeps the social worktree from building into the main app's
// testing/ and release/ folders.
const ROOT = resolve(import.meta.dirname, '..');
const statePath = resolve(ROOT, 'scripts', 'build-state.json');
const isRelease = process.argv.includes('--release');

let state = { testCount: 0, releaseCount: 0 };
try { state = JSON.parse(readFileSync(statePath, 'utf-8')); } catch {}

let version;
let targetBase;

// "s" prefix so a social build is never mistaken for a main build,
// in a folder listing or in a filename.
if (isRelease) {
  state.releaseCount++;
  version = `s1.${state.releaseCount}`;
  targetBase = resolve(ROOT, 'release');
} else {
  state.testCount++;
  version = `s${(state.testCount / 10).toFixed(1)}`;
  targetBase = resolve(ROOT, 'testing');
}

const targetDir = join(targetBase, version);

writeFileSync(statePath, JSON.stringify(state, null, 2));

console.log(`Building SOCIAL version ${version} -> ${targetDir}...`);
execSync('npx tsc -b && npx vite build', { stdio: 'inherit', cwd: ROOT });

try { rmSync(targetDir, { recursive: true, force: true }); } catch {}
mkdirSync(targetDir, { recursive: true });
cpSync(resolve(ROOT, 'dist'), targetDir, { recursive: true });

console.log(`Done - SOCIAL version ${version} saved to ${targetDir}`);
