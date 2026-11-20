#!/usr/bin/env node
/* ===========================================================================
   SKRUNK RIG  ->  COZYLIFE BULB        (test tool, runs on Mac/Win/Linux)

   Watches your rig through the API (a Read-only key, the same cheap read the
   OBS overlays use, so it doesn't count against your daily calls) and makes a
   CozyLife smart bulb react:

       RED while it heats  ->  GREEN the moment it's ready

   When it's done (or you Ctrl+C) it puts the bulb back to WHATEVER IT WAS
   DOING before the dab, so your room isn't left black. It reads that straight
   off the bulb, so if you change your room lighting in the CozyLife app
   between dabs it picks up the new look on the next heat.

   Talks to the bulb straight over your home wifi (no cloud, the CozyLife app
   doesn't even have to be open). Nothing to install but Node 18+.

   -----  HOW TO RUN  --------------------------------------------------------
   1. Install Node once: https://nodejs.org  (click the big "LTS" button)
   2. Check the bulb IP below (BULB_IPS) is right. Find it in your router, or
      in the CozyLife app under the device's settings.
   3. Terminal, cd into this folder, then:

         node cozylife-rig.mjs setup     <- first time only, paste your rig key
         node cozylife-rig.mjs probe     <- check the bulb answers + what it is
         node cozylife-rig.mjs test      <- red, green, then back to normal
         node cozylife-rig.mjs           <- the real thing, watches the rig

      Handy extra:
         node cozylife-rig.mjs state     <- print what the rig is reporting now

   The rig's app has to be OPEN, connected, with remote control turned ON for
   that rig (Social > Profile > Advanced). A Read-only key is enough.

   Ctrl+C to stop. The bulb goes back to how it was when you stop.
   =========================================================================== */


/* ###########################################################################
   #                 EDIT THIS PART  -  bulb + colors                        #
   #                 (everything below here is just plumbing)                #
   ########################################################################### */

// Your CozyLife bulb(s) on the network. Add more IPs to the list for more bulbs.
const BULB_IPS = ['192.168.0.155'];

// Colors.  hue is 0-360 (the color wheel), sat is 0-1000 (how strong a color).
const PALETTE = {
  red:    { hue: 0,   sat: 1000 },
  orange: { hue: 25,  sat: 1000 },
  yellow: { hue: 50,  sat: 1000 },
  green:  { hue: 120, sat: 1000 },
  cyan:   { hue: 180, sat: 1000 },
  blue:   { hue: 240, sat: 1000 },
  purple: { hue: 275, sat: 1000 },
  pink:   { hue: 310, sat: 1000 },
  white:  { hue: 0,   sat: 0    },
};

// While the rig is heating:
const HEATING = { color: 'red', bri: 1000 };   // bri is brightness, 1 to 1000

// The moment it hits temp:
const READY = {
  color:   'green',
  bri:     1000,
  holdSec: 3,          // how long the green stays
  after:   'restore',  // 'restore' = put the room back how it was,
                       // 'off' = turn the bulb off,
                       // 'stay' = leave it green until the session ends
};

// A sound to play the moment it's ready. Put a .mp3 or .wav next to this
// script and name it here, or set to '' for no sound.
const READY_SOUND = 'beep.mp3';

// When the rig isn't heating (and when you stop) the bulb is put back to
// whatever it was before. How close to the set temp counts as "ready", in
// degrees F. The rig also flips to ready the instant its hold countdown
// starts, so this is just a backup.
const READY_WITHIN_F = 3;


/* ###########################################################################
   #            PLUMBING BELOW  -  you shouldn't need to touch this          #
   ########################################################################### */

import net from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The rig API read. The anon key is Supabase's PUBLIC key (the same one the
// web app and the OBS overlays ship with); your rig key is what unlocks it.
const DB   = 'https://rvhzqvhigfseqgtpkmhl.supabase.co';
// Local vs cloud is chosen in `setup` and saved as secrets.mode. RIG_LOCAL=1
// forces local without setup, handy for a quick test.
function isLocal() { return process.env.RIG_LOCAL === '1' || (secrets && secrets.mode === 'local'); }
const LOCAL_PORT = Number(process.env.RIG_PORT) || 8787;
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ2aHpxdmhpZ2ZzZXFndHBrbWhsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MTU2NzYsImV4cCI6MjEwNDk5MTY3Nn0.2ti9pkZ48gkbDnFranV0R6Kjb8tD90VD4rCMwperqdc';

const SECRETS_PATH = new URL('./cozylife-rig.secrets.json', import.meta.url);
// How often the script checks the rig, in ms. These reads don't count against
// the daily call limit, but they DO use a little egress each, billed to the
// Supabase project across all users. The app publishes state about once a
// second; polling at 500 (twice that) means we never drift into lockstep just
// behind a publish and eat a near-full second of lag, while staying cheap.
const POLL_MS   = 500;
const BULB_PORT = 5555;  // CozyLife local control port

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
      // Not detached: the watcher stays alive for the whole session, so a normal
      // child plays reliably. Detached playback came out silent on Windows.
      const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
      child.on('error', () => tryNext());   // e.g. powershell missing -> try pwsh
    };
    tryNext();
  } catch { /* sound is a nice-to-have */ }
}

// `node <script> sound` -> play loudly and print what the OS reports, so a
// silent failure (wrong player, mp3 unsupported) shows an actual reason.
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
function needKey() {
  if (isLocal()) return; // local mode talks to 127.0.0.1 with no key
  if (!secrets || !secrets.rigKey) { console.error('Not set up yet. Run:  node cozylife-rig.mjs setup'); process.exit(1); }
}

/* ---- CozyLife bulb over TCP (port 5555, newline-delimited JSON) -----------
   SET   packet: {"pv":0,"cmd":3,"sn":"<ms>","msg":{"attr":[...],"data":{...}}}
   QUERY packet: {"pv":0,"cmd":2,"sn":"<ms>","msg":{"attr":[0]}}  -> data back
     attr 1 = on/off (255 on, 0 off),  2 = mode (0 = plain color),
          3 = color temp,  4 = brightness 0-1000,  5 = hue 0-360,
          6 = saturation 0-1000.   (65535 on an attr means "not in use")       */
class CozyBulb {
  constructor(ip, port = BULB_PORT) {
    this.ip = ip; this.port = port;
    this.sock = null; this.connecting = null; this.buf = ''; this._last = 0;
    this.saved = null;            // the room's look before we touched it
    this._queryResolve = null;
    this._chain = Promise.resolve();   // serializes sends so we never flood the bulb
    this._ackWaiter = null;            // resolves when the bulb acks the in-flight send
  }
  _sn() { const n = Date.now(); this._last = Math.max(n, this._last + 1); return String(this._last); }
  _onData(chunk) {
    this.buf += chunk.toString('utf8');
    let i;
    while ((i = this.buf.indexOf('\r\n')) >= 0) {
      const frame = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2);
      if (!frame) continue;
      let m; try { m = JSON.parse(frame); } catch { continue; }
      if (m && m.cmd === 3 && typeof m.res === 'number') {
        if (m.res !== 0) log('bulb', this.ip, 'rejected a command (res ' + m.res + ')');
        if (this._ackWaiter) { const w = this._ackWaiter; this._ackWaiter = null; w(m.res); }
      }
      // Only resolve a snapshot read on a FULL state (one that reports on/off).
      // The bulb also streams partial blips (e.g. just brightness) which must
      // not be mistaken for the room's real look.
      if (m && (m.cmd === 2 || m.cmd === 10) && m.msg && m.msg.data && ('1' in m.msg.data) && this._queryResolve) {
        const r = this._queryResolve; this._queryResolve = null; r(m.msg.data);
      }
    }
  }
  _connect() {
    if (this.sock && !this.sock.destroyed) return Promise.resolve(this.sock);
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.ip, port: this.port });
      const onErr = (e) => { try { s.destroy(); } catch {} this.connecting = null; reject(e); };
      s.setTimeout(5000);
      s.once('error', onErr);
      s.once('timeout', () => onErr(new Error('connect timed out')));
      s.once('connect', () => {
        s.removeListener('error', onErr);
        s.setTimeout(0);
        s.on('data', (c) => this._onData(c));
        s.on('error', () => { try { s.destroy(); } catch {} });
        s.on('close', () => { if (this.sock === s) { this.sock = null; this.buf = ''; } });
        this.sock = s; this.connecting = null; resolve(s);
      });
    });
    return this.connecting;
  }
  // Sends are serialized through a promise chain and each one waits for the
  // bulb's ack (or a short timeout) before the next goes out, with a small gap.
  // That keeps us at the bulb's pace so it stops rejecting with "res 23".
  _send(data) {
    const run = async () => {
      const attempt = async () => {
        const frame = JSON.stringify({ pv: 0, cmd: 3, sn: this._sn(), msg: { attr: Object.keys(data).map(Number), data } }) + '\r\n';
        let s; try { s = await this._connect(); } catch { return false; }
        return await new Promise((resolve) => {
          let settled = false;
          const finish = (ok) => { if (settled) return; settled = true; clearTimeout(t); if (this._ackWaiter === w) this._ackWaiter = null; resolve(ok); };
          const w = (res) => finish(res === 0);
          const t = setTimeout(() => finish(false), 900);
          this._ackWaiter = w;
          try { s.write(frame); } catch { finish(false); }
        });
      };
      let ok = await attempt();
      if (!ok) { this.sock = null; this.connecting = null; ok = await attempt(); }  // one retry on a fresh socket
      await sleep(45);  // breathing room so the bulb isn't hammered
    };
    this._chain = this._chain.then(run, run);
    return this._chain;
  }
  query(timeoutMs = 3000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); if (this._queryResolve === cb) this._queryResolve = null; resolve(v); };
      const cb = (data) => finish(data);
      const timer = setTimeout(() => finish(null), timeoutMs);
      this._queryResolve = cb;
      this._connect()
        .then(s => s.write(JSON.stringify({ pv: 0, cmd: 2, sn: this._sn(), msg: { attr: [0] } }) + '\r\n'))
        .catch(() => finish(null));
    });
  }
  // Remember the bulb's current look so we can put it back later.
  async snapshot() { const d = await this.query(); if (d && typeof d === 'object' && ('1' in d)) this.saved = d; return this.saved; }
  // Put the bulb back to the remembered look.
  async restore() {
    const sv = this.saved; if (!sv) return;
    const g = (k) => (sv[k] ?? sv[String(k)]);
    if (g(1) === 0) return this._send({ 1: 0 });        // it was off -> off
    const mode = g(2);
    if (mode && mode !== 0) return this._send({ 1: 255, 2: mode });  // was a scene/effect
    const d = { 1: 255, 2: 0 };
    if (g(4) != null) d[4] = g(4);
    const hue = g(5), sat = g(6), temp = g(3);
    if (hue != null && hue !== 65535 && sat != null && sat !== 65535) { d[5] = hue; d[6] = sat; }
    else if (temp != null && temp !== 65535) { d[3] = temp; }
    return this._send(d);
  }
  setColor({ on = true, hue, sat = 1000, bri = 1000 }) {
    if (!on) return this._send({ 1: 0 });
    const d = { 1: 255, 2: 0, 4: clamp(bri, 1, 1000) };
    if (hue != null) { d[5] = clamp(hue, 0, 360); d[6] = clamp(sat, 0, 1000); }
    return this._send(d);
  }
  off() { return this._send({ 1: 0 }); }
  close() { try { if (this.sock) this.sock.destroy(); } catch {} this.sock = null; }
}

const bulbs = BULB_IPS.map(ip => new CozyBulb(ip));
async function setAll(state) {
  const body = { ...state };
  if (body.color) { const c = colorOf(body.color); body.hue = c.hue; body.sat = c.sat; delete body.color; }
  await Promise.all(bulbs.map(b => b.setColor(body)));
}
async function snapshotAll() { await Promise.all(bulbs.map(b => b.snapshot())); }
async function restoreAll()  { await Promise.all(bulbs.map(b => b.restore())); }

/* ---- Rig state ------------------------------------------------------------
   remote_read_state returns { online, remote_enabled, updated_at, state }.
   state is null unless the app is open, connected, remote control on.        */
async function readRigEnvelope() {
  needKey();
  const res = isLocal()
    ? await fetch('http://127.0.0.1:' + LOCAL_PORT + '/state')
    : await fetch(DB + '/rest/v1/rpc/remote_read_state', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_key: secrets.rigKey }),
      });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403 || /bad key/.test(data.message || ''))
    throw new Error('API key rejected. Check it in the app (Social > Profile > Advanced).');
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
  await loadSecrets(); needKey();
  console.log(`\n  Heating -> ${HEATING.color},  Ready -> ${READY.color} for ${READY.holdSec}s, then ${READY.after}`);
  console.log(`  Bulbs: ${BULB_IPS.join(', ')}`);
  console.log('  Watching the rig... (Ctrl+C to stop)\n');

  await snapshotAll();                // remember the room as it is right now

  let stage = null;
  const memo = { reached: false, lastCountdown: null };

  process.on('SIGINT', async () => {
    token++;
    try { await restoreAll(); } catch {}
    for (const b of bulbs) b.close();
    process.exit(0);
  });

  for (;;) {
    try {
      const env = await readRigEnvelope();
      const next = stageFor(env, memo);
      if (next !== stage) { stage = next; log('rig is', stage); startStage(stage); }
    } catch (e) {
      log('(waiting)', e.message);
    }
    await sleep(POLL_MS);
  }
}

/* ---- test / state / probe / setup ---------------------------------------- */
async function demo() {
  await loadSecrets();
  console.log('Remembering the room, then red ~4s, green ~3s, then back to normal...');
  await snapshotAll();
  await setAll({ on: true, color: HEATING.color, bri: HEATING.bri });
  await sleep(4000);
  await setAll({ on: true, color: READY.color, bri: READY.bri });
  await sleep(3000);
  await restoreAll();
  await sleep(300);
  for (const b of bulbs) b.close();
  console.log('Done. Red, green, then back to how it was.');
}

async function showState() {
  await loadSecrets(); needKey();
  const env = await readRigEnvelope();
  console.log('\nRaw API response:\n');
  console.log(JSON.stringify(env, null, 2));
  console.log('\nReads as:', stageFor(env, { reached: false, lastCountdown: null }), '\n');
}

function probe(ip) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: ip, port: BULB_PORT });
    let buf = ''; let sn = Date.now(); let got = false;
    const done = () => { try { s.destroy(); } catch {} resolve(); };
    s.setTimeout(4000);
    s.on('timeout', () => { if (!got) console.log(`  ${ip}: no answer (timed out). Wrong IP, or local control is off.`); done(); });
    s.on('error', (e) => { console.log(`  ${ip}: ${e.message}`); done(); });
    s.on('connect', () => {
      s.write(JSON.stringify({ pv: 0, cmd: 0, sn: String(sn++), msg: {} }) + '\r\n');
      s.write(JSON.stringify({ pv: 0, cmd: 2, sn: String(sn++), msg: { attr: [0] } }) + '\r\n');
    });
    s.on('data', (c) => {
      buf += c.toString('utf8'); let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!frame) continue;
        try {
          const m = JSON.parse(frame);
          if (m.cmd === 0 && m.msg) { got = true; console.log(`  ${ip}: ${m.msg.dtp || '?'} type, fw ${m.msg.sv || '?'} (id ${m.msg.did || '?'})`); }
          if ((m.cmd === 2 || m.cmd === 10) && m.msg && m.msg.data) { got = true; console.log(`  ${ip}: reports attrs`, m.msg.data); done(); }
        } catch {}
      }
    });
    setTimeout(done, 4500);
  });
}
async function probeAll() {
  console.log('\nProbing bulb(s)...');
  for (const ip of BULB_IPS) await probe(ip);
  console.log('\n(for color it should report attrs 1 on/off, 4 brightness, 5 hue, 6 sat)\n');
}

async function setup() {
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = async (q, d) => (await rl.question(d ? `${q} [${d}]: ` : `${q}: `)).trim() || d || '';
  console.log('\n=== Setup ===\n');
  const where = (await ask('Read the rig from Local (this machine, no key) or Cloud (API key)?', 'local')).toLowerCase();
  if (where.startsWith('c')) {
    const rigKey = await ask('Your rig API key (starts with skr_, Read access is fine)');
    if (!/^skr_[A-Za-z0-9]{20,64}$/.test(rigKey)) { console.log('That does not look like an skr_ key. Run setup again.'); rl.close(); return; }
    await saveSecrets({ mode: 'cloud', rigKey });
    console.log('\nSaved (Cloud).');
  } else {
    await saveSecrets({ mode: 'local' });
    console.log(`\nSaved (Local). Reads http://127.0.0.1:${LOCAL_PORT} with no key; make sure the app is running with Local on.`);
  }
  rl.close();
  console.log(`Bulb IP(s) in the file: ${BULB_IPS.join(', ')}`);
  console.log('Next:  node cozylife-rig.mjs probe   then   node cozylife-rig.mjs test\n');
}

/* ---- command router ------------------------------------------------------ */
const [cmd] = process.argv.slice(2);
(async () => {
  if (cmd === 'setup') return setup();
  await loadSecrets();
  if (cmd === 'probe') return probeAll();
  if (cmd === 'sound') return testSound();
  if (cmd === 'test')  return demo();
  if (cmd === 'state') return showState();
  if (cmd === 'help' || cmd === '-h') { console.log('Commands: setup | probe | sound | test | state | (nothing = watch)'); return; }
  return watch();
})().catch(e => { console.error('\nError:', e.message, '\n'); process.exit(1); });
