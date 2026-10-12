import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'fs';
import { execSync } from 'child_process';
import { join, resolve } from 'path';
import { assembleWeb } from './site.mjs';

const statePath = resolve('scripts', 'build-state.json');
const isRelease = process.argv.includes('--release');

let state = { testCount: 0, releaseCount: 0 };
try { state = JSON.parse(readFileSync(statePath, 'utf-8')); } catch {}

let version;
let targetBase;

if (isRelease) {
  state.releaseCount++;
  version = `1.${state.releaseCount}`;
  targetBase = `C:\\Users\\owl65\\Documents\\drdabber app\\release`;
} else {
  state.testCount++;
  version = (state.testCount / 10).toFixed(1);
  targetBase = `C:\\Users\\owl65\\Documents\\drdabber app\\testing`;
}

const targetDir = join(targetBase, version);

writeFileSync(statePath, JSON.stringify(state, null, 2));

console.log(`Building version ${version} → ${targetDir}...`);
execSync('npx tsc -b && npx vite build', { stdio: 'inherit', cwd: '.' });

if (rmSync.length === 3) rmSync(targetDir, { recursive: true, force: true });
else {
  try { rmSync(targetDir, { recursive: true, force: true }); } catch {}
}
// Homepage at the root, the web app in app/ (scripts/site.mjs).
assembleWeb(resolve('dist'), targetDir);
console.log(`Done — version ${version} saved to ${targetDir}`);
