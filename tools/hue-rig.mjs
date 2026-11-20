#!/usr/bin/env node
/* ===========================================================================
   SKRUNK RIG  ->  PHILIPS HUE LIGHTS      (test tool, runs on Mac/Win/Linux)

   Watches your rig through the API (a Read-only key, same cheap read the OBS
   overlays and the Discord tool use, so it doesn't count against your daily
   calls) and makes your Hue lights react:

       red while it heats  ->  green the moment it's ready

   Two built-in styles, both easy to change. Nothing to install but Node 18+.

   -----  HOW TO RUN (Mac)  --------------------------------------------------
   1. Install Node once: https://nodejs.org  (click the big "LTS" button)
   2. Terminal, cd into this folder, then:

         node hue-rig.mjs setup      <- first time only, walks you through it
         node hue-rig.mjs test       <- flashes the lights so you know it works
         node hue-rig.mjs            <- the real thing, watches the rig

      Handy extras:
         node hue-rig.mjs lights     <- list your Hue lights + their numbers
         node hue-rig.mjs state      <- print what the rig is reporting right now
         node hue-rig.mjs run ramp   <- run a specific effect by name

   The rig's app has to be OPEN, connected, with remote control turned ON for
   that rig (Social > Profile > Advanced). A Read-only key is enough.

   Ctrl+C to stop. The lights turn off when you stop.
   =========================================================================== */


/* ###########################################################################
   #                                                                         #
   #                 EDIT THIS PART  -  colors & effects                     #
   #                 (everything below this block is just plumbing)          #
   #                                                                         #
   ########################################################################### */

// Which effect runs by default. Change to 'ramp', or add your own further down.
const EFFECT = 'breathe';

// What the lights do when the rig is just sitting there (not heating).
//   { on: false }                        = turn off
//   { on: true, color: 'blue', bri: 60 } = sit on a dim color
const IDLE = { on: false };

// How close to the set temp counts as "ready", in °F. The rig also flips to
// ready the instant its hold countdown starts, so this is just a backup.
const READY_WITHIN_F = 3;


// ---- COLORS ----------------------------------------------------------------
// Just names you can use below. Change a number to tweak a color, or add a
// line of your own.  hue 0-65535 is the color wheel, sat 0-254 is how strong.
const PALETTE = {
  red:    { hue: 0,     sat: 254 },
  orange: { hue: 4500,  sat: 254 },
  yellow: { hue: 9000,  sat: 254 },
  green:  { hue: 25500, sat: 254 },
  cyan:   { hue: 35000, sat: 254 },
  blue:   { hue: 46920, sat: 254 },
  purple: { hue: 50000, sat: 254 },
  pink:   { hue: 56100, sat: 254 },
  white:  { hue: 0,     sat: 0   },
};


// ---- EFFECTS ---------------------------------------------------------------
// Each effect has a "heating" part (while warming up) and a "ready" part (the
// moment it hits temp). Read the comments, change the values, done.
//
//   color    = any name from PALETTE above
//   bri      = brightness, 1 (dim) to 254 (max)
//   holdSec  = how long the green stays when it's ready
//   after    = what happens once the green hold is done:
//                'off'  turn the lights off   (matches "green for 3 seconds")
//                'stay' leave them green until the session ends
const EFFECTS = {

  // Breathe: red fades in and out like breathing, then green when ready.
  breathe: {
    label: 'Breathe red, then green when ready',
    heating: {
      style:   'breathe',
      color:   'red',
      minBri:  30,      // dimmest point of the breath
      maxBri:  254,     // brightest point of the breath
      periodMs: 2500,   // one full breath in+out, in ms (lower = faster)
    },
    ready: {
      color:   'green',
      bri:     254,
      holdSec: 3,
      after:   'off',
    },
  },

  // Ramp: red slowly climbs in brightness the whole heat, then green.
  ramp: {
    label: 'Red ramps brighter until ready, then green',
    heating: {
      style:   'ramp',
      color:   'red',
      minBri:  20,     // starts this dim
      maxBri:  254,    // climbs to this bright
      rampSec: 15,     // roughly how long your rig takes to heat up, in seconds
    },
    ready: {
      color:   'green',
      bri:     254,
      holdSec: 3,
      after:   'off',
    },
  },

  // Want a third one? Copy a block above, rename it, change the colors, then:
  //   node hue-rig.mjs run yourname
};


/* ###########################################################################
   #                                                                         #
   #            PLUMBING BELOW  -  you shouldn't need to touch this          #
   #                                                                         #
   ########################################################################### */

import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

// The rig API read. The anon key is Supabase's PUBLIC key (the same one the
// web app and the OBS overlays ship with); your rig key is what unlocks it.
// These are safe to have in the file.
const DB   = 'https://rvhzqvhigfseqgtpkmhl.supabase.co';
// Local vs cloud is chosen in `setup` and saved as secrets.mode. RIG_LOCAL=1
// forces local without setup, handy for a quick test.
function isLocal() { return process.env.RIG_LOCAL === '1' || (secrets && secrets.mode === 'local'); }
const LOCAL_PORT = Number(process.env.RIG_PORT) || 8787;
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ2aHpxdmhpZ2ZzZXFndHBrbWhsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MTU2NzYsImV4cCI6MjEwNDk5MTY3Nn0.2ti9pkZ48gkbDnFranV0R6Kjb8tD90VD4rCMwperqdc';

const SECRETS_PATH = new URL('./hue-rig.secrets.json', import.meta.url);
// Local is the user's own machine (unlimited), so poll fast; cloud reads are
// throttled server-side (part40, ~5s) so poll gently there to avoid 429s.
const pollMs = () => isLocal() ? 1000 : 6000;

if (typeof fetch !== 'function') {
  console.error('Your Node is too old. Install Node 18 or newer from https://nodejs.org');
  process.exit(1);
}

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const colorOf = (name) => PALETTE[name] ?? PALETTE.red;

let secrets = null;
async function loadSecrets() {
  try { secrets = JSON.parse(await readFile(SECRETS_PATH, 'utf8')); }
  catch { secrets = null; }
  return secrets;
}
async function saveSecrets(s) { await writeFile(SECRETS_PATH, JSON.stringify(s, null, 2)); secrets = s; }
function needSecrets() {
  if (!secrets) { console.error('Not set up yet. Run:  node hue-rig.mjs setup'); process.exit(1); }
}

// ---- Rig state -------------------------------------------------------------
// remote_read_state returns an envelope:
//   { online, remote_enabled, updated_at, state: {...} | null }
// state is null unless the app is open, connected, with remote control on.
async function readRigEnvelope() {
  needSecrets();
  const res = isLocal()
    ? await fetch('http://127.0.0.1:' + LOCAL_PORT + '/state')
    : await fetch(DB + '/rest/v1/rpc/remote_read_state', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_key: secrets.rigKey }),
      });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403 || /bad key/.test(data.message || ''))
    throw new Error("API key rejected. Check it in the app (Social > Profile > Advanced).");
  if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
  return data;
}

// Decide the stage from the rig state. memo latches "reached" so a little
// temperature wobble doesn't flip it back to red mid-session.
function stageFor(env, memo) {
  const s = env && env.online ? env.state : null;
  if (!s || !s.connected || !(s.temperature > 0) || !s.heating) { memo.reached = false; memo.lastCountdown = null; return 'idle'; }

  const prof = (s.profiles || {})[s.profile] || {};
  const target = prof.temp || s.target_temp || 0;

  const atTemp = target > 0 && s.temperature >= target - READY_WITHIN_F;
  const countdownStarted = memo.lastCountdown != null && s.countdown > 0 && s.countdown < memo.lastCountdown;
  memo.lastCountdown = s.countdown;

  if (memo.reached || atTemp || countdownStarted) { memo.reached = true; return 'ready'; }
  return 'heating';
}

// ---- Hue lights ------------------------------------------------------------
async function setLights(state) {
  needSecrets();
  const body = { ...state };
  if (body.color) { Object.assign(body, colorOf(body.color)); delete body.color; }
  await Promise.all((secrets.lightIds || []).map(id =>
    fetch(`http://${secrets.bridgeIp}/api/${secrets.appKey}/lights/${id}/state`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).catch(e => log('hue error on light', id, e.message))
  ));
}
const td = (ms) => Math.max(0, Math.round(ms / 100)); // ms -> Hue transitiontime (deciseconds)

async function listHueLights(bridgeIp, appKey) {
  const res = await fetch(`http://${bridgeIp}/api/${appKey}/lights`);
  if (!res.ok) throw new Error(`could not list lights (${res.status})`);
  return res.json();
}

// ---- Effect engine. A token cancels the old stage when a new one starts. ---
let token = 0;
function startStage(stage, name) {
  const my = ++token;
  const alive = () => my === token;
  const eff = EFFECTS[name];
  if (stage === 'heating') heating(eff.heating, alive);
  else if (stage === 'ready') ready(eff.ready, alive);
  else idle();
}

async function heating(h, alive) {
  if (h.style === 'ramp') {
    await setLights({ on: true, color: h.color, bri: h.minBri, transitiontime: 1 });
    await setLights({ color: h.color, bri: h.maxBri, transitiontime: td(h.rampSec * 1000) });
    return; // sits bright until the stage changes
  }
  // breathe
  const half = h.periodMs / 2;
  await setLights({ on: true, color: h.color, bri: h.maxBri, transitiontime: td(half) });
  while (alive()) {
    await setLights({ color: h.color, bri: h.minBri, transitiontime: td(half) });
    await sleep(half); if (!alive()) break;
    await setLights({ color: h.color, bri: h.maxBri, transitiontime: td(half) });
    await sleep(half);
  }
}

async function ready(r, alive) {
  await setLights({ on: true, color: r.color, bri: r.bri, transitiontime: 2 });
  await sleep((r.holdSec ?? 3) * 1000);
  if (!alive()) return;
  if (r.after !== 'stay') await setLights({ on: false, transitiontime: 4 }); // 'off'
}

async function idle() {
  if (IDLE.on === false) await setLights({ on: false, transitiontime: 4 });
  else await setLights({ on: true, color: IDLE.color ?? 'white', bri: IDLE.bri ?? 60, transitiontime: 4 });
}

// ---- The watcher -----------------------------------------------------------
async function watch(name) {
  await loadSecrets(); needSecrets();
  const eff = EFFECTS[name];
  if (!eff) { console.error(`No effect called "${name}". Options: ${Object.keys(EFFECTS).join(', ')}`); process.exit(1); }

  console.log(`\n  Effect: ${eff.label}`);
  console.log(`  Heating -> ${eff.heating.color},  Ready -> ${eff.ready.color} for ${eff.ready.holdSec}s (${eff.ready.after})`);
  console.log(`  Lights: ${secrets.lightIds.join(', ')} on bridge ${secrets.bridgeIp}`);
  console.log('  Watching the rig... (Ctrl+C to stop)\n');

  let stage = null;
  const memo = { reached: false, lastCountdown: null };
  await idle();

  process.on('SIGINT', async () => { token++; try { await setLights({ on: false, transitiontime: 4 }); } catch {} process.exit(0); });

  for (;;) {
    try {
      const env = await readRigEnvelope();
      const next = stageFor(env, memo);
      if (next !== stage) { stage = next; log('rig is', stage); startStage(stage, name); }
    } catch (e) {
      log('(waiting)', e.message);
    }
    await sleep(pollMs());
  }
}

// ---- test / state / lights / setup ----------------------------------------
async function demo() {
  await loadSecrets(); needSecrets();
  console.log('Red heating ~6s, then green when ready, then done...');
  startStage('heating', EFFECT);
  await sleep(6000);
  startStage('ready', EFFECT);
  await sleep(((EFFECTS[EFFECT].ready.holdSec ?? 3) * 1000) + 500);
  token++; await setLights({ on: false, transitiontime: 4 });
  console.log('Done. If the lights moved, you are good.');
}

async function showState() {
  await loadSecrets(); needSecrets();
  const env = await readRigEnvelope();
  console.log('\nRaw API response:\n');
  console.log(JSON.stringify(env, null, 2));
  console.log('\nReads as:', stageFor(env, { reached: false, lastCountdown: null }), '\n');
}

async function showLights() {
  await loadSecrets(); needSecrets();
  const lights = await listHueLights(secrets.bridgeIp, secrets.appKey);
  console.log('\nYour Hue lights:');
  for (const [id, l] of Object.entries(lights)) console.log(`  ${id}: ${l.name}`);
  console.log(`\nControlling: ${secrets.lightIds.join(', ')}  (change in setup)\n`);
}

async function setup() {
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = async (q, d) => (await rl.question(d ? `${q} [${d}]: ` : `${q}: `)).trim() || d || '';
  console.log('\n=== Setup ===\n');

  const where = (await ask('Read the rig from Local (this machine, no key) or Cloud (API key)?', 'local')).toLowerCase();
  let mode = 'local', rigKey = '';
  if (where.startsWith('c')) {
    mode = 'cloud';
    rigKey = await ask('Your rig API key (starts with skr_, Read access is fine)');
    if (!/^skr_[A-Za-z0-9]{20,64}$/.test(rigKey)) { console.log('That does not look like an skr_ key. Run setup again.'); rl.close(); return; }
  }

  console.log('\n--- Hue bridge ---');
  let bridgeIp = '';
  try {
    const found = await (await fetch('https://discovery.meethue.com')).json();
    if (found[0]?.internalipaddress) bridgeIp = found[0].internalipaddress;
    if (bridgeIp) console.log('Found a bridge at', bridgeIp);
  } catch { /* fall through to manual */ }
  bridgeIp = await ask('Bridge IP address', bridgeIp || undefined);

  console.log('\nGo press the big round button on top of the Hue bridge now.');
  await ask('Pressed it? hit Enter');
  let appKey = '';
  for (let i = 0; i < 6 && !appKey; i++) {
    const r = await (await fetch(`http://${bridgeIp}/api/`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devicetype: 'skrunk_rig_hue#node' }),
    })).json();
    if (r[0]?.success?.username) appKey = r[0].success.username;
    else { console.log('...not yet. Press the button again, then Enter.'); await sleep(2000); await ask('Enter to retry'); }
  }
  if (!appKey) { console.log('Never paired. Run setup again and press the button first.'); rl.close(); return; }
  console.log('Paired.');

  const lights = await listHueLights(bridgeIp, appKey);
  console.log('\nYour lights:');
  for (const [id, l] of Object.entries(lights)) console.log(`  ${id}: ${l.name}`);
  const pick = await ask('Which light numbers to use? comma separated, or "all"', 'all');
  const lightIds = pick.toLowerCase() === 'all' ? Object.keys(lights) : pick.split(',').map(s => s.trim()).filter(Boolean);

  await saveSecrets(mode === 'cloud'
    ? { mode, rigKey, bridgeIp, appKey, lightIds }
    : { mode, bridgeIp, appKey, lightIds });
  rl.close();
  console.log(mode === 'local'
    ? `\nSaved (Local). Reads http://127.0.0.1:${LOCAL_PORT} with no key; make sure the app is running with Local on.`
    : '\nSaved (Cloud).');
  console.log('Saved to hue-rig.secrets.json. Try:  node hue-rig.mjs test\n');
}

// ---- command router --------------------------------------------------------
const [cmd, arg] = process.argv.slice(2);
(async () => {
  if (cmd === 'setup') return setup();
  await loadSecrets();
  if (cmd === 'test') return demo();
  if (cmd === 'state') return showState();
  if (cmd === 'lights') return showLights();
  if (cmd === 'run') return watch(arg || EFFECT);
  if (cmd === 'help' || cmd === '-h') { console.log('Commands: setup | test | state | lights | run <effect> | (nothing = watch)'); return; }
  return watch(EFFECT);
})().catch(e => { console.error('\nError:', e.message, '\n'); process.exit(1); });
