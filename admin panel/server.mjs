#!/usr/bin/env node
// Local admin panel for the social backend. Runs on this machine only.
//
//   Double click run.bat (asks for the URL and key the first time), or:
//   $env:SUPABASE_SERVICE_ROLE_KEY="ey..."      # NOT the anon key
//   node server.mjs
//
// Settings come from admin.env next to this file, then the environment,
// and the URL can also come from VITE_SUPABASE_URL in the repo's .env.local.
// The service_role key stays in this process: the page talks to this server,
// this server talks to Supabase, and the browser never sees the key.
// The server listens on 127.0.0.1 only and every API call needs the random
// token printed at startup, so other sites and other people on the network
// cannot reach it.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import path from 'node:path';
import { isIP } from 'node:net';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

// Settings saved by run.bat live in admin.env next to this file.
try {
  const t = await readFile(path.join(here, 'admin.env'), 'utf8');
  for (const line of t.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*["']?([^"'\r\n]*)["']?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch { /* no admin.env, use the environment */ }

const PORT = Number(process.env.ADMIN_PORT) || 5199;
const KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

function keyProblem(k) {
  if (!k) return 'Set SUPABASE_SERVICE_ROLE_KEY first (Project Settings -> API, the service_role / secret key).';
  if (k.startsWith('sb_publishable_')) return 'That is the publishable (anon) key. The admin panel needs the service_role / secret key. Delete admin.env and run run.bat again.';
  if (k.startsWith('sb_secret_')) return null;
  try {
    const role = JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString()).role;
    if (role === 'service_role') return null;
    return `That key's role is "${role}", not service_role. Use the service_role key.`;
  } catch {
    return 'SUPABASE_SERVICE_ROLE_KEY does not look like a Supabase key.';
  }
}

async function findUrl() {
  if (process.env.SUPABASE_URL) return process.env.SUPABASE_URL.trim();
  try {
    const t = await readFile(path.join(root, '.env.local'), 'utf8');
    const m = t.match(/^\s*VITE_SUPABASE_URL\s*=\s*["']?([^"'\r\n]+)/m);
    if (m) return m[1].trim();
  } catch { /* fall through */ }
  return null;
}

const problem = keyProblem(KEY);
if (problem) { console.error(problem); process.exit(1); }
const URL_BASE = (await findUrl() || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(URL_BASE)) {
  console.error('No project URL. Delete admin.env and run run.bat again, or set SUPABASE_URL.');
  process.exit(1);
}

const TOKEN = randomBytes(24).toString('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = encodeURIComponent;

function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
function needId(v) { if (typeof v !== 'string' || !UUID.test(v)) throw httpErr(400, 'Bad id'); return v; }
function needInt(v, label, { optional = false, max = 2_000_000_000 } = {}) {
  if (optional && (v === null || v === undefined || v === '')) return null;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < 0 || n > max) throw httpErr(400, `${label} must be a whole number from 0 up`);
  return n;
}
// An address or a range (1.2.3.0/24, 2001:db8::/32). Postgres checks it again.
function needIp(v) {
  const s = String(v ?? '').trim();
  const [addr, bits, extra] = s.split('/');
  const fam = isIP(addr || '');
  const max = fam === 4 ? 32 : 128;
  if (!fam || extra !== undefined || (bits !== undefined && !(/^\d{1,3}$/.test(bits) && Number(bits) <= max))) {
    throw httpErr(400, 'Type an IP address like 1.2.3.4, or a range like 1.2.3.0/24.');
  }
  if (bits !== undefined && Number(bits) < (fam === 4 ? 16 : 32)) {
    throw httpErr(400, 'That range is too wide. Use /16 or narrower for IPv4, /32 or narrower for IPv6.');
  }
  return s;
}

// Calls part 42 tables, with a clear message before it's been run.
async function rest42(method, p, opts) {
  try {
    return await rest(method, p, opts);
  } catch (e) {
    if (e.code === 'PGRST205' || e.code === '42P01') throw httpErr(400, 'Blocking needs part42-blocking.sql. Run it in the Supabase SQL Editor first.');
    if (e.code === '22P02') throw httpErr(400, 'Postgres did not accept that as an IP address or range.');
    throw e;
  }
}

function needDay(v) { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw httpErr(400, 'Bad day'); return v; }

// Calls one of the part 28 functions.
async function rpc(fn, args) {
  try {
    return await rest('POST', 'rpc/' + fn, { body: args });
  } catch (e) {
    if (e.code === 'PGRST202' || /could not find the function/i.test(e.message)) {
      throw httpErr(400, 'That button needs part28-admin-rig-tools.sql. Run it in the Supabase SQL Editor first.');
    }
    throw e;
  }
}

// Calls one of the part 35 (API access) functions.
async function rpc35(fn, args) {
  try {
    return await rest('POST', 'rpc/' + fn, { body: args });
  } catch (e) {
    if (e.code === 'PGRST202' || /could not find the function/i.test(e.message)) {
      throw httpErr(400, 'That needs part35-api-access.sql. Run it in the Supabase SQL Editor first.');
    }
    throw e;
  }
}

// Turns what was typed into an account id: a friend code, #anon number, a
// display name, or the id itself. Friend codes stay on this server.
async function resolveWho(v) {
  const s = String(v ?? '').trim();
  if (!s) throw httpErr(400, 'Type a friend code, #number or name.');
  if (UUID.test(s)) return s;
  const num = s.replace(/^#/, '');
  if (/^\d{1,9}$/.test(num)) {
    const rows = await rest('GET', `profiles?select=id&anon_number=eq.${num}`);
    if (rows && rows.length) return rows[0].id;
    throw httpErr(404, 'No account is #' + num + '.');
  }
  const code = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length === 8) {
    const rows = await rest('GET', `profiles?select=id&friend_code=eq.${enc(code)}`);
    if (rows && rows.length) return rows[0].id;
  }
  const rows = await rest('GET', `profiles?select=id&display_name=eq.${enc(s)}`);
  if (rows && rows.length) return rows[0].id;
  throw httpErr(404, 'No account has that friend code, number or name.');
}

async function sb(method, p, { body, prefer } = {}) {
  // Same headers supabase-js sends. Without Authorization an sb_secret_ key
  // reaches the tables as anon ("permission denied for table ...").
  const headers = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(URL_BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.msg || data.error_description || data.error)) || ('HTTP ' + res.status);
    const e = httpErr(res.status >= 500 ? 502 : res.status, msg);
    e.code = data && data.code;
    throw e;
  }
  return data;
}
const rest = (method, p, opts) => sb(method, '/rest/v1/' + p, opts);

async function settle(jobs) {
  const out = { data: {}, errors: {} };
  await Promise.all(Object.entries(jobs).map(async ([k, fn]) => {
    try { out.data[k] = await fn(); } catch (e) { out.errors[k] = e.message; }
  }));
  return out;
}

async function loadProfiles() {
  let rows;
  try {
    rows = await rest('GET', 'profiles?select=*&order=anon_number');
  } catch (e) {
    if (e.code !== '42501') throw e;
    // a column lock reaches service_role too: fall back to the safe columns
    rows = await rest('GET', 'profiles?select=id,anon_number,display_name,show_on_global,publish_profiles,created_at&order=anon_number');
  }
  return rows.map(({ friend_code, ...p }) => p);
}

// The match keys themselves (hashes) never leave this server: the page only
// needs to know whether a slot is tied to a rig's serial.
async function loadDevices() {
  let rows;
  try {
    rows = await rest('GET', 'devices?select=id,user_id,device_type,nickname,profiles_updated_at,created_at,merged_into,match_keys');
  } catch (e) {
    if (e.code !== '42703') throw e; // merged_into missing: part 26 not run
    rows = await rest('GET', 'devices?select=id,user_id,device_type,nickname,profiles_updated_at,created_at,match_keys');
  }
  return rows.map(({ match_keys, ...d }) => ({
    ...d,
    merged_into: d.merged_into || null,
    has_serial: (match_keys || []).some((k) => k.startsWith('s:')),
    key_count: (match_keys || []).length,
  }));
}

async function loadAuthUsers() {
  const out = [];
  for (let page = 1; page < 100; page++) {
    const d = await sb('GET', `/auth/v1/admin/users?page=${page}&per_page=200`);
    const users = (d && d.users) || [];
    for (const u of users) out.push({ id: u.id, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at });
    if (users.length < 200) break;
  }
  return out;
}

// ---- recovery codes ------------------------------------------------------
// Must match src/services/socialAuth.ts (and scripts/rekey-account.mjs)
// exactly, or a code made here won't sign in. The account's email is a hash
// of the code and its password IS the code, so neither can be read back; a
// lost code is fixed by pointing the same account at a brand new one.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LEN = 20;
const EMAIL_DOMAIN = 'anon.skrunk.org';
const EMAIL_PREFIX = 'skrunk-social-email-v1:';

function newRecoveryCode() {
  let raw = '';
  for (let i = 0; i < CODE_LEN; i++) raw += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return raw.match(/.{5}/g).join('-');
}
const stripCode = (code) => code.replace(/-/g, '').toUpperCase();
const emailForCode = (code) =>
  'u' + createHash('sha256').update(EMAIL_PREFIX + stripCode(code)).digest('hex').slice(0, 31) + '@' + EMAIL_DOMAIN;

const routes = {
  'GET /api/all': () => settle({
    profiles: loadProfiles,
    authUsers: loadAuthUsers,
    devices: loadDevices,
    stats: () => rest('GET', 'device_stats?select=*'),
    names: () => rest('GET', 'name_requests?select=*&order=created_at.desc'),
    friendships: () => rest('GET', 'friendships?select=user_id,friend_id,status'),
    blocked: () => rest('GET', 'blocked_names?select=pattern&order=pattern'),
    // part35. Missing tables only show as an error on the API access tab.
    access: () => rest('GET', 'api_access?select=*&order=granted_at.desc'),
    purchases: () => rest('GET', 'bmc_purchases?select=id,event_type,live_mode,status,user_id,matched_by,supporter_name,supporter_email,answers,note,extra_titles,amount,currency,created_at,updated_at&order=created_at.desc&limit=200'),
    liveKeys: () => rest('GET', 'remote_api_keys?select=user_id&revoked_at=is.null'),
    // part42. Missing tables only show as an error on the Blocking tab.
    blockedIps: () => rest('GET', 'blocked_ips?select=*&order=created_at.desc'),
    blockedAccounts: () => rest('GET', 'blocked_accounts?select=*&order=created_at.desc'),
    seenIps: () => rest('GET', 'seen_ips?select=user_id,ip,first_seen,last_seen&order=last_seen.desc&limit=5000'),
  }),

  // ---- blocking (part42) ----
  'POST /api/ban/ip/add': async (_, b) => {
    const ip = needIp(b.ip);
    await rest42('POST', 'blocked_ips?on_conflict=ip', {
      body: { ip, note: String(b.note ?? '').trim().slice(0, 200) || null },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    return { ok: true, ip };
  },
  'POST /api/ban/ip/remove': async (_, b) => {
    const ip = String(b.ip ?? '').trim();
    if (!ip) throw httpErr(400, 'Missing IP');
    await rest42('DELETE', `blocked_ips?ip=eq.${enc(ip)}`);
    return { ok: true };
  },
  'POST /api/ban/account/add': async (_, b) => {
    const id = b.id ? needId(b.id) : await resolveWho(b.who);
    await rest42('POST', 'blocked_accounts?on_conflict=user_id', {
      body: { user_id: id, note: String(b.note ?? '').trim().slice(0, 200) || null },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    return { ok: true, id };
  },
  'POST /api/ban/account/remove': async (_, b) => {
    await rest42('DELETE', `blocked_accounts?user_id=eq.${needId(b.id)}`);
    return { ok: true };
  },

  // ---- API access (part35) ----
  'POST /api/access/grant': async (_, b) => {
    const id = await resolveWho(b.who);
    await rpc35('admin_grant_api_access', { p_user: id, p_note: String(b.note ?? '').trim().slice(0, 200) || null });
    return { ok: true, id };
  },
  // Deletes their live keys too (a trigger in part35).
  'POST /api/access/revoke': async (_, b) => {
    await rpc35('admin_revoke_api_access', { p_user: needId(b.id) });
    return { ok: true };
  },
  'POST /api/purchases/assign': async (_, b) => {
    const pid = needInt(b.id, 'Purchase', { max: 9e15 });
    const id = await resolveWho(b.who);
    await rpc35('admin_assign_purchase', { p_purchase: pid, p_user: id });
    return { ok: true, id };
  },
  'POST /api/purchases/dismiss': async (_, b) => {
    await rpc35('admin_dismiss_purchase', { p_purchase: needInt(b.id, 'Purchase', { max: 9e15 }) });
    return { ok: true };
  },

  'GET /api/snapshots': (u) => rest('GET',
    `stat_snapshots?select=*&device_id=eq.${needId(u.searchParams.get('device'))}&order=captured_on.desc&limit=60`),

  // Matches on the exact name that was on screen, so a name swapped while the
  // page was open is not approved by accident.
  'POST /api/names/decide': async (_, b) => {
    const id = needId(b.user_id);
    const name = typeof b.requested_name === 'string' ? b.requested_name : '';
    if (!name) throw httpErr(400, 'Missing name');
    const status = b.decision === 'approved' ? 'approved' : b.decision === 'rejected' ? 'rejected' : null;
    if (!status) throw httpErr(400, 'Bad decision');
    const reason = status === 'rejected' ? (String(b.reason || '').trim().slice(0, 200) || null) : null;
    const rows = await rest('PATCH',
      `name_requests?user_id=eq.${id}&requested_name=eq.${enc(name)}&status=eq.pending`,
      { body: { status, reject_reason: reason, reviewed_at: new Date().toISOString() }, prefer: 'return=representation' });
    if (!rows || !rows.length) throw httpErr(409, 'That request changed or was already handled since you loaded it. Reload and check the name again.');
    return rows[0];
  },

  'POST /api/profiles/clear-name': async (_, b) => {
    const rows = await rest('PATCH', `profiles?id=eq.${needId(b.id)}`,
      { body: { display_name: null }, prefer: 'return=representation' });
    if (!rows || !rows.length) throw httpErr(404, 'No such profile');
    return { ok: true };
  },

  // Sets someone's display name directly, same rules the app checks when a
  // name is requested. The column is unique (case-insensitive), so a name
  // someone else has comes back as "taken".
  'POST /api/profiles/set-name': async (_, b) => {
    const id = needId(b.id);
    const n = String(b.name ?? '').trim();
    if (n.length < 3 || n.length > 20) throw httpErr(400, 'Names are 3 to 20 characters.');
    if (!/^[A-Za-z0-9 ._-]+$/.test(n)) throw httpErr(400, 'Letters, numbers, spaces and . _ - only.');
    if (/  /.test(n)) throw httpErr(400, 'No double spaces.');
    let rows;
    try {
      rows = await rest('PATCH', `profiles?id=eq.${id}`, { body: { display_name: n }, prefer: 'return=representation' });
    } catch (e) {
      if (e.code === '23505') throw httpErr(409, 'That name is taken by someone else.');
      throw e;
    }
    if (!rows || !rows.length) throw httpErr(404, 'No such profile');
    return { ok: true, name: n };
  },

  // Deleting the auth user cascades to profiles and everything under it.
  'POST /api/users/delete': async (_, b) => {
    await sb('DELETE', `/auth/v1/admin/users/${needId(b.id)}`);
    return { ok: true };
  },

  // Friend codes never go to the page (see loadProfiles), so the lookup by
  // friend code happens here and only the matching account's id comes back.
  'POST /api/users/find-by-friend-code': async (_, b) => {
    const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!code || code.length > 16) throw httpErr(400, 'Type a friend code');
    const rows = await rest('GET', `profiles?select=id&friend_code=eq.${enc(code)}`);
    if (!rows || !rows.length) throw httpErr(404, 'No account has that friend code.');
    return { id: rows[0].id };
  },

  // New recovery code for someone who lost theirs. Same account, same id, so
  // their profile, rigs, stats, friends and history all stay; only the key
  // changes and the old code stops working. The code is returned once and
  // never stored or logged here.
  'POST /api/users/rekey': async (_, b) => {
    const id = needId(b.id);
    const code = newRecoveryCode();
    await sb('PUT', `/auth/v1/admin/users/${id}`, {
      body: { email: emailForCode(code), password: stripCode(code), email_confirm: true },
    });
    return { code };
  },

  'POST /api/devices/delete': async (_, b) => {
    const rows = await rest('DELETE', `devices?id=eq.${needId(b.id)}`, { prefer: 'return=representation' });
    if (!rows || !rows.length) throw httpErr(404, 'No such rig');
    return { ok: true };
  },

  'POST /api/rigs/rename': async (_, b) => {
    const nickname = String(b.nickname ?? '').trim().slice(0, 40) || null;
    const rows = await rest('PATCH', `devices?id=eq.${needId(b.id)}`, { body: { nickname }, prefer: 'return=representation' });
    if (!rows || !rows.length) throw httpErr(404, 'No such rig');
    return { ok: true };
  },

  'POST /api/rigs/set-stats': async (_, b) => {
    await rpc('admin_set_stats', {
      p_device_id: needId(b.id),
      p_total_cycles: needInt(b.total_cycles, 'Cycles'),
      p_total_seconds: needInt(b.total_seconds, 'Heat time', { max: 9e15 }),
      p_most_in_day: needInt(b.most_in_day, 'Most in a day', { optional: true }),
      p_charge_cycles: needInt(b.charge_cycles, 'Charge cycles', { optional: true }),
      p_clamp_history: b.clamp !== false,
    });
    return { ok: true };
  },

  'POST /api/rigs/reset': async (_, b) => {
    const id = await rpc('admin_rig_was_reset', { p_device_id: needId(b.id) });
    return { ok: true, record: id };
  },

  'POST /api/rigs/merge': async (_, b) => {
    const args = { p_old: needId(b.old), p_live: needId(b.live) };
    if (b.force === true) args.p_force = true;
    await rpc('admin_merge_rigs', args);
    return { ok: true };
  },

  'POST /api/rigs/combine': async (_, b) => {
    try {
      await rest('POST', 'rpc/admin_combine_duplicates', { body: { p_dup: needId(b.dup), p_keep: needId(b.keep) } });
    } catch (e) {
      if (e.code === 'PGRST202' || /could not find the function/i.test(e.message)) {
        throw httpErr(400, 'Combine needs part29-combine-duplicates.sql. Run it in the Supabase SQL Editor first.');
      }
      throw e;
    }
    return { ok: true };
  },

  'POST /api/rigs/unmerge': async (_, b) => {
    await rpc('admin_unmerge_rig', { p_old: needId(b.id) });
    return { ok: true };
  },

  'POST /api/snapshots/set': async (_, b) => {
    const rows = await rest('PATCH',
      `stat_snapshots?device_id=eq.${needId(b.device)}&captured_on=eq.${needDay(b.day)}`,
      { body: { total_cycles: needInt(b.total_cycles, 'Cycles'), total_seconds: needInt(b.total_seconds, 'Heat time', { max: 9e15 }) },
        prefer: 'return=representation' });
    if (!rows || !rows.length) throw httpErr(404, 'That day is gone. Reload.');
    return { ok: true };
  },

  'POST /api/snapshots/delete': async (_, b) => {
    await rest('DELETE', `stat_snapshots?device_id=eq.${needId(b.device)}&captured_on=eq.${needDay(b.day)}`);
    return { ok: true };
  },

  'POST /api/blocked/add': async (_, b) => {
    const pattern = String(b.pattern || '').trim();
    if (!pattern || pattern.length > 60) throw httpErr(400, 'Pattern must be 1 to 60 characters');
    return rest('POST', 'blocked_names', { body: { pattern }, prefer: 'return=representation' });
  },

  'POST /api/blocked/remove': async (_, b) => {
    const pattern = String(b.pattern || '');
    if (!pattern) throw httpErr(400, 'Missing pattern');
    await rest('DELETE', `blocked_names?pattern=eq.${enc(pattern)}`);
    return { ok: true };
  },
};

function readBody(req) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 65536) { bad(httpErr(413, 'Too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { bad(httpErr(400, 'Bad JSON')); } });
    req.on('error', bad);
  });
}

function tokenOk(given) {
  const a = Buffer.from(String(given || '')), b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  // Refuse anything not addressed to this machine (blocks DNS rebinding).
  const host = req.headers.host;
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) { res.writeHead(421); return res.end(); }
  const u = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && u.pathname === '/') {
    const html = await readFile(path.join(here, 'panel.html'));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:",
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    return res.end(html);
  }

  const handler = routes[`${req.method} ${u.pathname}`];
  if (!handler) return send(res, 404, { error: 'Not found' });
  if (!tokenOk(req.headers['x-admin-token'])) return send(res, 401, { error: 'Bad or missing token. Open the link the server printed.' });

  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    send(res, 200, await handler(u, body));
  } catch (e) {
    send(res, e.status || 500, { error: e.message || String(e) });
  }
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Set ADMIN_PORT to another number.` : e.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${PORT}/#t=${TOKEN}`;
  console.log(`Admin panel for ${URL_BASE}`);
  console.log(`Open: ${link}`);
  console.log('Ctrl+C to stop. The link stops working when this does.');
  if (!process.env.ADMIN_NO_OPEN) {
    const cmd = process.platform === 'win32' ? `start "" "${link}"` : process.platform === 'darwin' ? `open "${link}"` : `xdg-open "${link}"`;
    exec(cmd, () => {});
  }
});
