#!/usr/bin/env node
// Discord Rich Presence for your rig: your Discord profile shows what your
// rig is up to.
//
//   Heating                       while it heats up
//   Dabbing at 487°F              once it's at temp, following the profile's
//   Profile 2 · Hill  00:32 left  curve (Hill, Ascent, your custom curve...)
//   Standby                       no session, or no rig connected
//
// Nothing shows when the app is closed (or remote control is off in it).
//
// The temp while dabbing is where the curve says it should be, worked out
// here, not the rig's own reading: Discord only takes an update every few
// seconds, so a reading would always be behind. The curve clock is lined up
// with the rig's countdown and the time of the reading, so it starts at the
// right point of the curve, not from the beginning.
//
// It reads your rig through the API with a Read only key (the same read the
// OBS overlays use, so it doesn't count against your daily calls) and talks
// to the Discord desktop app on this computer. Nothing to install: just Node
// 18 or newer. This uses Discord's official Rich Presence, so it's allowed;
// it doesn't touch your account or your custom status.
//
// One time setup:
//   1. https://discord.com/developers/applications > New Application. The
//      name you give it is what shows after "Playing" (e.g. "a dab"). Copy
//      its Application ID.
//   2. Rich Presence > Art Assets, upload a square picture and name it
//      skrunkle (tools/skrunkle-discord.png). That's the big image on your
//      profile; without it Discord shows the app's icon instead.
//   3. Put the Application ID and your API key below (or pass them in:
//      node discord-presence.mjs --app 123... --key skr_...).
//   4. Double click discord-presence.bat (or: node discord-presence.mjs).
//      Leave the window open; close it to stop.
//
// Also needs: Discord's desktop app running on this computer, and in Discord
// Settings > Activity Privacy, "Share your detected activities" turned on.
//
// Options:
//   --c         °C instead of °F
//   --quiet     only print errors

const APP_ID_IN_FILE = "1560201421746606130";   // Discord Application ID
const KEY_IN_FILE = "skr_SjecxzXUa9tWBsG2FwQPaLWBb79empBy";      // skr_... (a Read only key is enough)

// The database read the overlays use. The anon key is Supabase's public key,
// the same one the web app ships; your API key is what unlocks your rig.
const DB = "https://rvhzqvhigfseqgtpkmhl.supabase.co";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ2aHpxdmhpZ2ZzZXFndHBrbWhsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MTU2NzYsImV4cCI6MjEwNDk5MTY3Nn0.2ti9pkZ48gkbDnFranV0R6Kjb8tD90VD4rCMwperqdc";

import net from "node:net";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(name);

const APP_ID = (arg("--app") || process.env.DISCORD_APP_ID || APP_ID_IN_FILE).trim();
const KEY = (arg("--key") || process.env.RIG_KEY || KEY_IN_FILE).trim();
const CELSIUS = flag("--c");
const QUIET = flag("--quiet");
const DB_URL = process.env.RIG_DB || DB;   // only for testing
// RIG_LOCAL=1 reads the desktop app on 127.0.0.1 (no cloud request, no key).
const LOCAL = process.env.RIG_LOCAL === "1";
const LOCAL_PORT = Number(process.env.RIG_PORT) || 8787;

const POLL_MS = 1000;          // the app publishes the rig's state every second
// Discord takes at most 5 updates per 20 seconds and ignores the rest for a
// while (that's what froze the countdown after +10). Routine updates go out
// every 5s and leave one slot spare, so a +10 or a clear can always go out
// straight away without going over.
const MIN_SEND_MS = 5000;
const BUDGET = 5, BUDGET_WINDOW_MS = 21000;   // a second of slack on Discord's 20
const BUMP_HOLD_MS = 12000;   // after a +10, the countdown is left alone this long

if (!/^\d{15,22}$/.test(APP_ID)) fail("Put your Discord Application ID in the file (APP_ID_IN_FILE) or pass --app 123...");
if (!LOCAL && !/^skr_[A-Za-z0-9]{20,64}$/.test(KEY)) fail("Put your API key in the file (KEY_IN_FILE) or pass --key skr_...");

function fail(msg) { console.error(msg); process.exit(1); }
const log = (...m) => { if (!QUIET) console.log(new Date().toLocaleTimeString(), ...m); };
const deg = (f) => CELSIUS ? `${Math.round((f - 32) * 5 / 9)}°C` : `${Math.round(f)}°F`;
const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : "";

// ------------------------------------------------------------ Discord IPC
// The desktop app listens on a local pipe. Each message is an 8 byte header
// (opcode, length, both little endian) followed by JSON.

function pipePath(i) {
  if (process.platform === "win32") return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || os.tmpdir();
  return path.join(dir, `discord-ipc-${i}`);
}

function encode(op, data) {
  const json = Buffer.from(JSON.stringify(data), "utf8");
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

let sock = null, ready = false, nonce = 0;

function tryPipe(i) {
  return new Promise((resolve) => {
    const s = net.createConnection(pipePath(i));
    s.once("connect", () => resolve(s));
    s.once("error", () => resolve(null));
  });
}

async function connectDiscord() {
  for (let i = 0; i < 10; i++) {
    const s = await tryPipe(i);
    if (!s) continue;
    sock = s; ready = false;
    let buf = Buffer.alloc(0);
    s.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 8) {
        const op = buf.readUInt32LE(0), len = buf.readUInt32LE(4);
        if (buf.length < 8 + len) break;
        let msg = null;
        try { msg = JSON.parse(buf.subarray(8, 8 + len).toString("utf8")); } catch { /* ignore */ }
        buf = buf.subarray(8 + len);
        if (op === 2) { log("Discord closed the connection:", msg && msg.message); s.destroy(); return; }
        if (msg && msg.evt === "READY") { ready = true; lastSent = null; log("Connected to Discord as", msg.data?.user?.username || "you"); }
        else if (msg && msg.evt === "ERROR") console.error("Discord said:", msg.data?.message || msg);
      }
    });
    s.on("close", () => { if (sock === s) { sock = null; ready = false; } });
    s.on("error", () => {});
    s.write(encode(0, { v: 1, client_id: APP_ID }));
    return true;
  }
  return false;
}

function setActivity(activity) {
  if (!sock || !ready) return false;
  sock.write(encode(1, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity }, nonce: String(++nonce) }));
  return true;
}

// -------------------------------------------------------------- the rig

async function readRig() {
  const r = LOCAL
    ? await fetch("http://127.0.0.1:" + LOCAL_PORT + "/state")
    : await fetch(DB_URL + "/rest/v1/rpc/remote_read_state", {
        method: "POST",
        headers: { apikey: ANON, Authorization: "Bearer " + ANON, "Content-Type": "application/json" },
        body: JSON.stringify({ p_key: KEY }),
      });
  const data = await r.json().catch(() => ({}));
  if (!LOCAL) {
    if (r.status === 401 || r.status === 403 || /bad key/.test(data.message || "")) fail("That API key doesn't work. Check it in the app (Social > Profile > Advanced).");
    if (!r.ok) throw new Error(data.message || "HTTP " + r.status);
  } else if (!r.ok) {
    throw new Error("Desktop app not reachable on 127.0.0.1:" + LOCAL_PORT);
  }
  return data;
}

// ---------------------------------------------------------- the curves
// Same shapes as the app (src/services/curveShapes.ts): every built-in mode
// moves 1°F a second over the hold time. Points are [seconds, °F].
function shapeOf(p) {
  if (!p || p.temp == null) return null;
  const T = p.temp, H = Math.max(1, p.hold_time || 30), half = Math.round(H / 2);
  switch (p.mode) {
    case "custom":
      if (p.curve && p.curve.length) return p.curve.map((c) => [c.time, c.temp]).sort((a, b) => a[0] - b[0]);
      return [[0, T], [H, T]];
    case "ascent":  return [[0, T], [H, T + H]];
    case "descent": return [[0, T], [H, T - H]];
    case "hill":    return [[0, T], [half, T + half], [H, T]];
    case "valley":  return [[0, T], [half, T - half], [H, T]];
    default:        return [[0, T], [H, T]];
  }
}
function shapeAt(pts, t) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const [t0, f0] = pts[i - 1], [t1, f1] = pts[i];
      return f0 + (f1 - f0) * (t - t0) / Math.max(1e-6, t1 - t0);
    }
  }
  return pts[pts.length - 1][1];
}

// --------------------------------------------------------- what to show

let session = null;          // { reached, lastCountdown, t0, shape, added, end, holdUntil } while firing
let lastTemp = null;

function profileLine(s) {
  const p = (s.profiles || {})[s.profile] || {};
  const mode = cap(p.mode || s.mode || "");
  const name = p.name ? `${p.name} (P${s.profile})` : `Profile ${s.profile}`;
  return mode ? `${name} · ${mode}` : name;
}

function decide(r) {
  // App closed (or remote control off): nothing on Discord at all.
  const s = r && r.online ? r.state : null;
  if (!s) { session = null; return null; }
  // Everything clickable goes to the site: the picture, both lines of text,
  // and the button (Discord only shows buttons to other people, not you).
  const SITE = "https://switch.skrunk.org";
  const base0 = {
    assets: { large_image: "skrunkle", large_text: "Skrunk's Switch Controller", large_url: SITE },
    details_url: SITE,
    state_url: SITE,
    buttons: [{ label: "Get the app", url: SITE }],
  };
  // App open, no rig connected: Standby.
  if (!(s.connected && s.temperature > 0)) {
    session = null;
    return { key: "standby|norig", activity: { ...base0, details: "Standby", state: "No rig connected" } };
  }
  lastTemp = s.temperature;

  // Rig and battery on hover over the picture.
  const rigText = [s.rig, s.battery != null ? `${s.battery}% battery${s.charging ? ", charging" : ""}` : null].filter(Boolean).join(" · ");
  const base = { ...base0, assets: { ...base0.assets, large_text: rigText ? `Skrunk's Switch Controller · ${rigText}` : base0.assets.large_text } };

  if (s.heating) {
    const prof = (s.profiles || {})[s.profile] || {};
    const target = prof.temp || s.target_temp;
    if (!session) session = { reached: false, lastCountdown: s.countdown, t0: 0, shape: null, added: 0, end: 0, holdUntil: 0 };
    // Ready = the countdown has started, or the reading is at the set temp.
    if (!session.reached && (s.countdown < session.lastCountdown || (target && s.temperature >= target - 3))) {
      session.reached = true;
      session.shape = shapeOf({ ...prof, temp: target, mode: prof.mode || s.mode });
      // How far into the hold the rig already was when this reading was
      // taken: hold time minus its countdown. Backdate the curve clock by
      // that plus the reading's age, so delays don't push the curve late.
      const taken = Date.parse(r.updated_at || "") || Date.now();
      const hold = prof.hold_time || s.countdown;
      const into = Math.max(0, hold - s.countdown);
      session.t0 = Math.min(Date.now(), taken) - into * 1000;
    }
    // +10: the countdown jumps up. Discord's end time moves exactly that much,
    // once, and is then left alone for a few seconds so the app's and the
    // rig's numbers settling can't move it again or count as another +10.
    // The curve clock carries on (past the end of the curve it holds the
    // last temp, like the rig) and "+10s" shows next to the profile.
    const now = Date.now();
    let bumped = false;
    if (session.reached && now >= session.holdUntil && s.countdown >= session.lastCountdown + 5) {
      const jump = Math.max(10, Math.round((s.countdown - session.lastCountdown + 1) / 10) * 10);
      session.added += jump;
      session.end = (session.end || now + session.lastCountdown * 1000) + jump * 1000;
      session.holdUntil = now + BUMP_HOLD_MS;
      bumped = true;
    }
    session.lastCountdown = s.countdown;
    if (!session.reached) {
      return { key: `heat|${s.profile}`, activity: { ...base, details: "Heating", state: profileLine(s) } };
    }
    const t = (Date.now() - session.t0) / 1000;
    const temp = session.shape ? shapeAt(session.shape, t) : target;
    // Outside a +10 hold, follow the rig's countdown, but only move Discord's
    // end time when it's really off (more than 2s), so it doesn't jitter.
    const real = now + s.countdown * 1000;
    if (!session.end || (now >= session.holdUntil && Math.abs(real - session.end) > 2000)) session.end = real;
    const end = session.end;
    const extra = session.added ? ` · +${session.added}s` : "";
    return { key: `dab|${Math.round(temp)}|${s.profile}|${session.added}`, end, urgent: bumped, activity: {
      ...base, details: `Dabbing at ${deg(temp)}`, state: profileLine(s) + extra,
      timestamps: { end } } };
  }

  session = null;
  return { key: `standby|${s.profile}`, activity: { ...base, details: "Standby", state: profileLine(s) } };
}

// ------------------------------------------------------------------ loop

let lastSent = null, lastSentAt = 0, lastEnd = 0;
const sentAt = [];   // when the last few updates went out, for Discord's limit
function usedBudget() {
  const cut = Date.now() - BUDGET_WINDOW_MS;
  while (sentAt.length && sentAt[0] < cut) sentAt.shift();
  return sentAt.length;
}

async function tick() {
  if (!sock) {
    if (!(await connectDiscord())) { log("Waiting for the Discord app..."); return; }
  }
  let r;
  try { r = await readRig(); }
  catch (e) { log("Couldn't read the rig:", e.message); return; }

  const want = decide(r);
  const key = want ? want.key : "none";
  // The end time only changes on purpose now (a +10, or the rig really
  // being off), so any change of it is worth sending.
  const endMoved = want && want.end && want.end !== lastEnd;
  if (key === lastSent && !endMoved) return;
  // A +10 or a clear goes out straight away (into the spare slot); routine
  // updates wait 5s and never use the last slot.
  const urgent = !want || want.urgent;
  const used = usedBudget();
  if (urgent ? used >= BUDGET : (used >= BUDGET - 1 || Date.now() - lastSentAt < MIN_SEND_MS)) return;
  if (!setActivity(want ? want.activity : null)) return;
  lastSent = key; lastSentAt = Date.now(); lastEnd = want && want.end ? want.end : 0;
  sentAt.push(lastSentAt);
  log(want ? `${want.activity.details} | ${want.activity.state}` : "Cleared");
}

process.on("SIGINT", () => { setActivity(null); setTimeout(() => process.exit(0), 200); });
log("Discord presence for your rig. Close this window (or Ctrl+C) to stop.");
await tick();
setInterval(() => { tick().catch((e) => log(e.message)); }, POLL_MS);
