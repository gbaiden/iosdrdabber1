#!/usr/bin/env node
/**
 * Decode a share code (devices.share_code in Supabase, or a code someone sent
 * you) into the five heat profiles, for troubleshooting.
 *
 *   node --experimental-strip-types scripts/decode-profiles.mjs <share_code>
 *
 * Uses the app's own decoder (src/services/profileCodec.ts), so it reads codes
 * exactly the way the app does. Read-only: it never touches a rig or the database.
 */
import { decodeProfiles } from '../src/services/profileCodec.ts';

const MODES = ['Steady', 'Ascent', 'Descent', 'Valley', 'Hill', 'Custom'];
const code = (process.argv[2] || '').trim();

if (!code) {
  console.error('Usage: node --experimental-strip-types scripts/decode-profiles.mjs <share_code>');
  process.exit(1);
}

let profiles;
try {
  profiles = decodeProfiles(code);
} catch (e) {
  console.error(`Couldn't decode that code: ${e.message}`);
  process.exit(1);
}

const bySlot = new Map(profiles.map((p) => [p.slot, p]));
console.log('');
for (let slot = 1; slot <= 5; slot++) {
  const p = bySlot.get(slot);
  if (!p) { console.log(`  Profile ${slot}   (empty)`); continue; }
  const mode = MODES[p.modeIdx] ?? `mode ${p.modeIdx}`;
  const hold = p.modeIdx === 5 ? 'set by curve' : `${p.holdTime}s`;
  console.log(`  Profile ${slot}   ${String(p.temperature).padStart(3)}°F   ${mode.padEnd(7)}   hold ${hold}`);
  if (p.customCurve) {
    console.log(`              curve: ${p.customCurve.map((c) => `${c.timeSecs}s/${c.tempF}°F`).join('  ')}`);
  }
}
console.log('');
