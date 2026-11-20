#!/usr/bin/env node
/* ===========================================================================
   SKRUNK RIG  ->  GOVEE BULBS          (test tool, runs on Mac/Win/Linux)

   Watches your rig through the Skrunk app's Local server on THIS computer
   (no cloud, no API key) and makes your Govee bulbs (A19s, or anything with
   "LAN Control") react:

       RED while it heats  ->  GREEN the moment it's ready

   When it's done (or you Ctrl+C) it puts the bulbs back to WHATEVER THEY
   WERE DOING before the dab, so your room isn't left black. It reads that
   straight off the bulbs, so if you change your lighting in the Govee app
   between dabs it picks up the new look on the next heat.

   Talks to the bulbs straight over your home wifi with Govee's local LAN API
   (no cloud, no Govee API key, the Govee app doesn't have to be open).
   Nothing to install but Node 18+.

   -----  BEFORE YOU START  ---------------------------------------------------
   In the Govee Home app, open EACH bulb > settings (gear) > turn on
   "LAN Control". If a bulb has no LAN Control switch, that model doesn't
   support the local API and this script can't reach it.

   The computer running this must be on the same wifi as the bulbs. On
   Windows, allow Node through the firewall when it asks (Private networks),
   or the bulbs' replies get blocked.

   -----  HOW TO RUN  --------------------------------------------------------
   1. Install Node once: https://nodejs.org  (click the big "LTS" button)
   2. Terminal, cd into this folder, then:

         node govee-rig.mjs setup     <- first time only, finds your bulbs
         node govee-rig.mjs probe     <- check the bulbs answer + their state
         node govee-rig.mjs test      <- red, green, then back to normal
         node govee-rig.mjs           <- the real thing, watches the rig

      Handy extras:
         node govee-rig.mjs scan      <- list every Govee bulb on the network
         node govee-rig.mjs state     <- print what the rig is reporting now
         node govee-rig.mjs sound     <- test the ready sound

   The Skrunk desktop app has to be OPEN on this computer, connected to the
   rig, with Local turned ON (Social > Profile > Advanced).

   Ctrl+C to stop. The bulbs go back to how they were when you stop.
   =========================================================================== */


/* ###########################################################################
   #                 EDIT THIS PART  -  bulbs + colors                       #
   #                 (everything below here is just plumbing)                #
   ########################################################################### */

// Your Govee bulb IPs. Leave this EMPTY to use the bulbs `setup` found.
// Fill it in to override, e.g. ['192.168.0.160', '192.168.0.161']
const BULB_IPS = [];

// Colors, as plain red/green/blue, each 0-255.
const PALETTE = {
  red:    { r: 255, g: 0,   b: 0   },
  orange: { r: 255, g: 100, b: 0   },
  yellow: { r: 255, g: 200, b: 0   },
  green:  { r: 0,   g: 255, b: 0   },
  cyan:   { r: 0,   g: 255, b: 255 },
  blue:   { r: 0,   g: 0,   b: 255 },
  purple: { r: 150, g: 0,   b: 255 },
  pink:   { r: 255, g: 0,   b: 150 },
  white:  { r: 255, g: 255, b: 255 },
};

// While the rig is heating:
const HEATING = { color: 'red', bri: 100 };   // bri is brightness, 1 to 100

// The moment it hits temp:
const READY = {
  color:   'green',
  bri:     100,
  holdSec: 3,          // how long the green stays
  after:   'restore',  // 'restore' = put the room back how it was,
                       // 'off' = turn the bulbs off,
                       // 'stay' = leave them green until the session ends
};

// A sound to play the moment it's ready. Put a .mp3 or .wav next to this
// script and name it here, or set to '' for no sound.
const READY_SOUND = 'beep.mp3';

// How close to the set temp counts as "ready", in degrees F. The rig also
// flips to ready the instant its hold countdown starts, so this is a backup.
const READY_WITHIN_F = 3;


/* ###########################################################################
   #            PLUMBING BELOW  -  you shouldn't need to touch this          #
   ########################################################################### */

import dgram from 'node:dgram';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The rig is read from the Skrunk app's Local server on this machine.
const LOCAL_PORT = Number(process.env.RIG_PORT) || 8787;

const SECRETS_PATH = new URL('./govee-rig.secrets.json', import.meta.url);
// Local is the user's own machine (unlimited), so poll fast.
const POLL_MS = 150;

// Govee LAN API ports (fixed by Govee).
const SCAN_ADDR   = '239.255.255.250';
const SCAN_PORT   = 4001;   // where scan requests go
const LISTEN_PORT = 4002;   // where bulbs send every reply
const CTRL_PORT   = 4003;   // where control commands go
const SEND_GAP_MS = 60;     // Govee drops packets that arrive back to back

if (typeof fetch !== 'function') {
  console.error('Your Node is too old. Install Node 18 or newer from https://nodejs.org');
  process.exit(1);
}

const log     = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sleep   = (ms) => new Promise(r => setTimeout(r, ms));
const colorOf = (name) => PALETTE[name] ?? PALETTE.red;
const clamp   = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

// Play the ready sound. Fire-and-forget: never blocks the lights and never
// crashes the script if the OS has no player or the file is missing.
const SOUND_PATH = READY_SOUND ? fileURLToPath(new URL('./' + READY_SOUND, import.meta.url)) : '';

// Build the OS play command(s) to try in order. On Windows we play through
// MCI (winmm) which needs no UI message pump, so it works from a background
// process and handles mp3 + wav. We try both Windows PowerShell (powershell)
// and PowerShell 7 (pwsh) since a machine may only have one on PATH.
function soundCommands(verbose = false) {
  if (!SOUND_PATH || !existsSync(SOUND_PATH)) return [];
  if (process.platform === 'win32') {
    const p = SOUND_PATH.replace(/'/g, "''");
    const base =
      `Add-Type -Name WinMM -Namespace Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("winmm.dll", CharSet=System.Runtime.InteropServices.CharSet.Auto)] public static extern int mciSendString(string c, System.Text.StringBuilder r, int l, System.IntPtr h);';` +
      `$o=[Native.WinMM]::mciSendString('open "${p}" type mpegvideo alias s',$null,0,[System.IntPtr]::Zero);` +
      `if($o -ne 0){$o2=[Native.WinMM]::mciSendString('open "${p}" alias s',$null,0,[System.IntPtr]::Zero)}else{$o2=0};` +
      `$pl=[Native.WinMM]::mciSendString('play s wait',$null,0,[System.IntPtr]::Zero);` +
      `[Native.WinMM]::mciSendString('close s',$null,0,[System.IntPtr]::Zero)|Out-Null;`;
    const ps = base + (verbose ? `Write-Output ("mci open=$o open2=$o2 play=$pl")` : ``);
    const b64 = Buffer.from(ps, 'utf16le').toString('base64');
    const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64];
    return [{ cmd: 'powershell', args }, { cmd: 'pwsh', args }];
  }
  if (process.platform === 'darwin') return [{ cmd: 'afplay', args: [SOUND_PATH] }];
  return [{ cmd: 'sh', args: ['-c',
    `ffplay -nodisp -autoexit -loglevel quiet '${SOUND_PATH}' 2>/dev/null || ` +
    `mpg123 -q '${SOUND_PATH}' 2>/dev/null || paplay '${SOUND_PATH}' 2>/dev/null || ` +
    `aplay -q '${SOUND_PATH}' 2>/dev/null`] }];
}

function playReadySound() {
  try {
    const cands = soundCommands(); let i = 0;
    const tryNext = () => {
      if (i >= cands.length) return;
      const { cmd, args } = cands[i++];
      const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
      child.on('error', () => tryNext());   // e.g. powershell missing -> try pwsh
    };
    tryNext();
  } catch { /* sound is a nice-to-have */ }
}

// `node govee-rig.mjs sound` -> play loudly and print what the OS reports.
async function testSound() {
  console.log('\nSound file :', SOUND_PATH || '(none configured)');
  console.log('File exists:', SOUND_PATH ? existsSync(SOUND_PATH) : false);
  const cands = soundCommands(true);
  if (!cands.length) { console.log('Nothing to play (no file, or READY_SOUND is empty).\n'); return; }
  for (const { cmd, args } of cands) {
    console.log(`\nTrying: ${cmd}`);
    const ok = await new Promise((res) => {
      let child;
      try { child = spawn(cmd, args, { stdio: 'inherit' }); }
      catch (e) { console.log('  could not start:', e.message); return res(false); }
      child.on('error', (e) => { console.log('  not available:', e.message); res(false); });
      child.on('exit', (code) => { console.log('  exit code:', code); res(code === 0); });
    });
    if (ok) { console.log('\nIf you heard it, you are set.\n'); return; }
  }
  console.log('\nNo player worked. Paste this whole output and I will adjust.\n');
}

let secrets = null;
async function loadSecrets() {
  try { secrets = JSON.parse(await readFile(SECRETS_PATH, 'utf8')); }
  catch { secrets = null; }
  return secrets;
}
async function saveSecrets(s) { await writeFile(SECRETS_PATH, JSON.stringify(s, null, 2)); secrets = s; }
function bulbIps() {
  if (BULB_IPS.length) return BULB_IPS;
  return (secrets && secrets.bulbIps) || [];
}

/* ---- Govee LAN API over UDP ------------------------------------------------
   Every packet is JSON:  {"msg":{"cmd":"<name>","data":{...}}}
     scan       -> 239.255.255.250:4001, bulbs answer with ip/sku/device
     devStatus  -> bulb:4003, answers onOff, brightness, color, colorTemInKelvin
     turn       -> bulb:4003, data {value: 1 on / 0 off}
     brightness -> bulb:4003, data {value: 1-100}
     colorwc    -> bulb:4003, data {color:{r,g,b}, colorTemInKelvin: 0 or 2000-9000}
   Replies always come back to port 4002. Control commands get no reply.     */
let sock = null, sockReady = null;
const listeners = new Set();

function udp() {
  if (sockReady) return sockReady;
  sockReady = new Promise((resolve, reject) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const onBindErr = (e) => {
      sockReady = null;
      try { s.close(); } catch {}
      reject(new Error(e.code === 'EADDRINUSE'
        ? `UDP port ${LISTEN_PORT} is busy. Is another copy of this script (or another Govee LAN tool) running?`
        : e.message));
    };
    s.once('error', onBindErr);
    s.on('message', (buf, rinfo) => {
      let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
      const msg = m && m.msg; if (!msg) return;
      for (const fn of listeners) fn(msg, rinfo);
    });
    s.bind(LISTEN_PORT, () => {
      s.removeListener('error', onBindErr);
      s.on('error', (e) => log('udp error', e.message));
      try { s.setMulticastTTL(2); } catch {}
      sock = s; resolve(s);
    });
  });
  return sockReady;
}

async function sendUdp(ip, port, obj) {
  const s = await udp();
  const buf = Buffer.from(JSON.stringify(obj));
  await new Promise((resolve, reject) => s.send(buf, port, ip, (e) => e ? reject(e) : resolve()));
}

function closeUdp() { try { if (sock) sock.close(); } catch {} sock = null; sockReady = null; }

// Find bulbs. Multicast first, plus a direct scan to any IPs we already know
// (helps on networks or PCs with several adapters where multicast gets lost).
async function scan(ms = 3000, knownIps = []) {
  await udp();
  const found = new Map();
  const fn = (msg, rinfo) => {
    if (msg.cmd !== 'scan' || !msg.data) return;
    const ip = msg.data.ip || rinfo.address;
    found.set(ip, { ip, sku: msg.data.sku || '?', device: msg.data.device || '?' });
  };
  listeners.add(fn);
  const pkt = { msg: { cmd: 'scan', data: { account_topic: 'reserve' } } };
  for (let i = 0; i < 3; i++) {
    try { await sendUdp(SCAN_ADDR, SCAN_PORT, pkt); } catch (e) { if (i === 0) log('multicast scan failed:', e.message); }
    for (const ip of knownIps) { try { await sendUdp(ip, SCAN_PORT, pkt); } catch {} }
    await sleep(ms / 3);
  }
  listeners.delete(fn);
  return [...found.values()];
}

class GoveeBulb {
  constructor(ip) {
    this.ip = ip;
    this.saved = null;                 // the room's look before we touched it
    this._chain = Promise.resolve();   // serializes sends so we never flood the bulb
  }
  // UDP has no acks for control, so sends go out one at a time with a gap.
  _send(cmd, data) {
    const run = async () => {
      try { await sendUdp(this.ip, CTRL_PORT, { msg: { cmd, data } }); }
      catch (e) { log('bulb', this.ip, e.message); }
      await sleep(SEND_GAP_MS);
    };
    this._chain = this._chain.then(run, run);
    return this._chain;
  }
  _queryOnce(timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); listeners.delete(fn); resolve(v); };
      const fn = (msg, rinfo) => {
        if (msg.cmd === 'devStatus' && msg.data && rinfo.address === this.ip) finish(msg.data);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      listeners.add(fn);
      sendUdp(this.ip, CTRL_PORT, { msg: { cmd: 'devStatus', data: {} } }).catch(() => finish(null));
    });
  }
  // UDP can drop a packet, so ask up to three times.
  async query(timeoutMs = 1200) {
    for (let i = 0; i < 3; i++) {
      const d = await this._queryOnce(timeoutMs);
      if (d) return d;
    }
    return null;
  }
  // Remember the bulb's current look so we can put it back later.
  async snapshot() {
    const d = await this.query();
    if (d && typeof d === 'object' && ('onOff' in d)) this.saved = d;
    else log('bulb', this.ip, 'did not answer a status read (is LAN Control on?)');
    return this.saved;
  }
  // Put the bulb back to the remembered look. Govee doesn't report scenes or
  // music mode over LAN, so a bulb that was running a scene comes back on its
  // last plain color instead.
  async restore() {
    const sv = this.saved; if (!sv) return;
    if (sv.onOff === 0) return this._send('turn', { value: 0 });     // it was off -> off
    this._send('turn', { value: 1 });
    const k = Number(sv.colorTemInKelvin) || 0;
    if (k > 0) this._send('colorwc', { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: k });
    else if (sv.color) this._send('colorwc', { color: sv.color, colorTemInKelvin: 0 });
    if (sv.brightness != null) this._send('brightness', { value: clamp(sv.brightness, 1, 100) });
    return this._chain;
  }
  setColor({ on = true, r, g, b, bri = 100 }) {
    if (!on) return this._send('turn', { value: 0 });
    this._send('turn', { value: 1 });
    if (r != null) this._send('colorwc', { color: { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255) }, colorTemInKelvin: 0 });
    return this._send('brightness', { value: clamp(bri, 1, 100) });
  }
  off() { return this._send('turn', { value: 0 }); }
}

let bulbs = [];
function makeBulbs() {
  bulbs = bulbIps().map(ip => new GoveeBulb(ip));
  if (!bulbs.length) { console.error('No bulbs set up. Run:  node govee-rig.mjs setup'); process.exit(1); }
}
async function setAll(state) {
  const body = { ...state };
  if (body.color) { Object.assign(body, colorOf(body.color)); delete body.color; }
  await Promise.all(bulbs.map(b => b.setColor(body)));
}
async function snapshotAll() { await Promise.all(bulbs.map(b => b.snapshot())); }
async function restoreAll()  { await Promise.all(bulbs.map(b => b.restore())); }

/* ---- Rig state ------------------------------------------------------------
   GET /state returns { online, updated_at, state }.
   state is null unless the app is open, connected, with Local on.           */
async function readRigEnvelope() {
  let res;
  try { res = await fetch('http://127.0.0.1:' + LOCAL_PORT + '/state'); }
  catch { throw new Error('Skrunk app not reachable. Is it open with Local on (Social > Profile > Advanced)?'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
  return data;
}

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

/* ---- stage engine (a token cancels the old stage when a new one starts) -- */
let token = 0;
function startStage(stage) {
  const my = ++token;
  if (stage === 'heating') heating(my);
  else if (stage === 'ready') ready(my);
  else restoreAll();                  // idle -> put the room back
}
async function heating(my) {
  await snapshotAll();                // remember the room before we take it red
  if (my !== token) return;
  await setAll({ on: true, color: HEATING.color, bri: HEATING.bri });
}
async function ready(my) {
  playReadySound();
  await setAll({ on: true, color: READY.color, bri: READY.bri });
  await sleep((READY.holdSec ?? 3) * 1000);
  if (my !== token) return;           // stage changed during the hold
  if (READY.after === 'off') await setAll({ on: false });
  else if (READY.after !== 'stay') await restoreAll();   // 'restore' (default)
}

/* ---- the watcher --------------------------------------------------------- */
async function watch() {
  await loadSecrets(); makeBulbs();
  console.log(`\n  Heating -> ${HEATING.color},  Ready -> ${READY.color} for ${READY.holdSec}s, then ${READY.after}`);
  console.log(`  Bulbs: ${bulbIps().join(', ')}`);
  console.log(`  Reading the rig from the Skrunk app (127.0.0.1:${LOCAL_PORT})`);
  console.log('  Watching the rig... (Ctrl+C to stop)\n');

  await snapshotAll();                // remember the room as it is right now

  let stage = null;
  const memo = { reached: false, lastCountdown: null };

  process.on('SIGINT', async () => {
    token++;
    try { await restoreAll(); } catch {}
    closeUdp();
    process.exit(0);
  });

  let lastErr = '';
  for (;;) {
    try {
      const env = await readRigEnvelope();
      lastErr = '';
      const next = stageFor(env, memo);
      if (next !== stage) { stage = next; log('rig is', stage); startStage(stage); }
    } catch (e) {
      if (e.message !== lastErr) { lastErr = e.message; log('(waiting)', e.message); }
    }
    await sleep(POLL_MS);
  }
}

/* ---- test / state / probe / scan / setup --------------------------------- */
async function demo() {
  await loadSecrets(); makeBulbs();
  console.log('Remembering the room, then red ~4s, green ~3s, then back to normal...');
  await snapshotAll();
  await setAll({ on: true, color: HEATING.color, bri: HEATING.bri });
  await sleep(4000);
  await setAll({ on: true, color: READY.color, bri: READY.bri });
  await sleep(3000);
  await restoreAll();
  await sleep(300);
  closeUdp();
  console.log('Done. Red, green, then back to how it was.');
}

async function showState() {
  await loadSecrets();
  const env = await readRigEnvelope();
  console.log('\nRaw API response:\n');
  console.log(JSON.stringify(env, null, 2));
  console.log('\nReads as:', stageFor(env, { reached: false, lastCountdown: null }), '\n');
}

async function probeAll() {
  await loadSecrets(); makeBulbs();
  console.log('\nProbing bulb(s)...');
  for (const b of bulbs) {
    const d = await b.query();
    if (d) console.log(`  ${b.ip}: on=${d.onOff}  brightness=${d.brightness}  color=${JSON.stringify(d.color)}  kelvin=${d.colorTemInKelvin}`);
    else console.log(`  ${b.ip}: no answer. Wrong IP, LAN Control is off, or the firewall is blocking Node.`);
  }
  closeUdp();
  console.log('');
}

async function showScan() {
  await loadSecrets();
  console.log('\nScanning for Govee bulbs (3s)...');
  const found = await scan(3000, bulbIps());
  closeUdp();
  if (!found.length) { console.log('  Nothing answered. Turn on LAN Control in the Govee app, and allow Node through the firewall.\n'); return; }
  for (const f of found) console.log(`  ${f.ip}   ${f.sku}   ${f.device}`);
  console.log('');
}

async function setup() {
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = async (q, d) => (await rl.question(d ? `${q} [${d}]: ` : `${q}: `)).trim() || d || '';
  console.log('\n=== Setup ===\n');
  console.log('\n--- Govee bulbs ---');
  console.log('(LAN Control has to be on for each bulb in the Govee Home app)');
  console.log('Scanning (3s)...');
  let found = [];
  try { found = await scan(3000); } catch (e) { console.log('Scan failed:', e.message); }
  closeUdp();

  let bulbIpsPicked = [];
  if (found.length) {
    console.log('\nFound:');
    found.forEach((f, i) => console.log(`  ${i + 1}: ${f.ip}   ${f.sku}`));
    const pick = await ask('Which ones to use? numbers comma separated, or "all"', 'all');
    bulbIpsPicked = pick.toLowerCase() === 'all'
      ? found.map(f => f.ip)
      : pick.split(',').map(s => found[Number(s.trim()) - 1]).filter(Boolean).map(f => f.ip);
  } else {
    console.log('\nNo bulbs answered the scan. You can type their IPs instead');
    console.log('(find them in your router, or Govee app > bulb > settings > Device info).');
    const typed = await ask('Bulb IPs, comma separated');
    bulbIpsPicked = typed.split(',').map(s => s.trim()).filter(Boolean);
  }
  rl.close();
  if (!bulbIpsPicked.length) { console.log('No bulbs picked. Run setup again.'); return; }

  await saveSecrets({ bulbIps: bulbIpsPicked });
  console.log(`\nSaved. Reads the rig from the Skrunk app on this computer (Local must be on).`);
  console.log(`Bulbs: ${bulbIpsPicked.join(', ')}`);
  console.log('Saved to govee-rig.secrets.json. Next:  node govee-rig.mjs probe   then   node govee-rig.mjs test\n');
}

/* ---- command router ------------------------------------------------------ */
const [cmd] = process.argv.slice(2);
(async () => {
  if (cmd === 'setup') return setup();
  await loadSecrets();
  if (cmd === 'scan')  return showScan();
  if (cmd === 'probe') return probeAll();
  if (cmd === 'sound') return testSound();
  if (cmd === 'test')  return demo();
  if (cmd === 'state') return showState();
  if (cmd === 'help' || cmd === '-h') { console.log('Commands: setup | scan | probe | sound | test | state | (nothing = watch)'); return; }
  return watch();
})().catch(e => { console.error('\nError:', e.message, '\n'); process.exit(1); });
