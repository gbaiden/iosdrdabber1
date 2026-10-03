#!/usr/bin/env node
/**
 * Issue a NEW recovery code for someone who lost theirs.
 *
 * There is no way to look up an existing code. The account's email address is
 * a SHA-256 of the code and the password IS the code, stored by GoTrue as a
 * bcrypt hash. Neither is reversible, which is the point. What you can do is
 * re-key: point the existing auth row at a code you generate now, so the
 * person keeps their profile, rigs, stats, friends and leaderboard history and
 * only the key changes.
 *
 * Requires the service_role key, which bypasses RLS entirely. Never put it in
 * the app, the repo, or an APK. Set it in the shell for one command and let it
 * go when the window closes.
 *
 * The project URL is read from .env.local when you run this from the repo
 * root, so the key is the only thing you have to hand it:
 *
 *   PowerShell:
 *     $env:SUPABASE_SERVICE_ROLE_KEY="ey..."
 *
 * Usage:
 *   node scripts/rekey-account.mjs --find ABC12345      # by friend code
 *   node scripts/rekey-account.mjs --find 42            # by anon number
 *   node scripts/rekey-account.mjs --find "Skrunk"      # by display name
 *   node scripts/rekey-account.mjs --user <uuid> --yes  # actually re-key
 *
 * --find only ever reads. Nothing changes without --user and --yes together.
 */

import { createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

// Must match services/socialAuth.ts exactly. If either changes there, change
// it here in the same commit, or codes minted by this script won't sign in.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LEN = 20;
const GROUP = 5;
const EMAIL_DOMAIN = "anon.skrunk.org";
const EMAIL_PREFIX = "skrunk-social-email-v1:";

// The URL is not a secret and is already sitting in .env.local, so read it
// from there and let the operator type only the one thing that matters.
function urlFromEnvFile() {
  try {
    const m = readFileSync(".env.local", "utf8")
      .match(/^\s*VITE_SUPABASE_URL\s*=\s*(\S+)/m);
    return m ? m[1].replace(/^["']|["']$/g, "") : null;
  } catch {
    return null;
  }
}

const url = process.env.SUPABASE_URL || urlFromEnvFile();
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url) {
  console.error(
    "No project URL. Run this from the repo root so .env.local is found, or\n" +
      "set SUPABASE_URL.",
  );
  process.exit(1);
}
if (!key) {
  console.error(
    "Set SUPABASE_SERVICE_ROLE_KEY first. Supabase dashboard ->\n" +
      "Project Settings -> API -> service_role. It is NOT the anon key in\n" +
      ".env.local, and it must never go in the repo or an APK.",
  );
  process.exit(1);
}

/**
 * "permission denied for table profiles" with a key that bypasses RLS almost
 * always means the key is not the one you think it is. The anon/publishable
 * key makes PostgREST run as `anon`, which has no grants on profiles, and the
 * resulting error says nothing about which key was used. So look first.
 */
function keyRole(k) {
  if (k.startsWith("sb_secret_")) return "service_role";
  if (k.startsWith("sb_publishable_")) return "anon";
  const parts = k.split(".");
  if (parts.length !== 3) return "unknown";
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    return JSON.parse(json).role ?? "unknown";
  } catch {
    return "unknown";
  }
}

const role = keyRole(key);
if (role !== "service_role") {
  console.error(
    `That key is a "${role}" key, not service_role.\n\n` +
      "Supabase dashboard -> Project Settings -> API. You want the one\n" +
      "labelled service_role (or the Secret key on newer projects), not the\n" +
      "anon/publishable key that lives in .env.local. They look alike and\n" +
      "sit next to each other.",
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? true) : null;
};

const sb = createClient(url, key, { auth: { persistSession: false } });

const group = (raw) => {
  const parts = [];
  for (let i = 0; i < raw.length; i += GROUP) parts.push(raw.slice(i, i + GROUP));
  return parts.join("-");
};

const stripped = (code) => code.replace(/-/g, "").toUpperCase();

function generateRecoveryCode() {
  let out = "";
  // randomInt is uniform over the range, so no rejection sampling needed here.
  for (let i = 0; i < CODE_LEN; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return group(out);
}

function emailForCode(code) {
  const hash = createHash("sha256")
    .update(EMAIL_PREFIX + stripped(code))
    .digest("hex");
  return `u${hash.slice(0, 31)}@${EMAIL_DOMAIN}`;
}

/* ----------------------------------------------------------------- find */

async function find(needle) {
  const cols = "id, anon_number, display_name, friend_code, created_at";
  const asNumber = Number(needle);

  let q = sb.from("profiles").select(cols);
  if (Number.isInteger(asNumber) && String(asNumber) === String(needle)) {
    q = q.eq("anon_number", asNumber);
  } else if (/^[2-9A-HJ-NP-Z]{8}$/i.test(needle)) {
    q = q.eq("friend_code", needle.toUpperCase());
  } else {
    q = q.ilike("display_name", `%${needle}%`);
  }

  const { data, error } = await q.limit(10);
  if (error) {
    if (/permission denied/i.test(error.message)) {
      throw new Error(
        `${error.message}\n\n` +
          "The key is service_role, so this is a grants problem, not RLS.\n" +
          "In the SQL editor:\n" +
          "  grant select on public.profiles, public.devices to service_role;",
      );
    }
    throw error;
  }
  if (!data.length) return console.log("No match.");

  for (const p of data) {
    const { count } = await sb
      .from("devices")
      .select("id", { count: "exact", head: true })
      .eq("user_id", p.id);
    console.log(
      `\n  ${p.display_name ?? `Anonymous #${p.anon_number}`}\n` +
        `    user id     ${p.id}\n` +
        `    friend code ${p.friend_code}\n` +
        `    rigs        ${count ?? 0}\n` +
        `    joined      ${new Date(p.created_at).toLocaleDateString()}`,
    );
  }
  console.log(
    "\nCheck this is the right person before re-keying. The only proof you\n" +
      "have is what they told you: there is no email or phone on the account,\n" +
      "so anyone who knows a friend code can ask for that account.\n",
  );
}

/* ---------------------------------------------------------------- rekey */

async function rekey(userId) {
  // Confirm the account exists through the Auth admin API rather than the
  // profiles table. This path never touches PostgREST, so it works regardless
  // of what the table grants say.
  const { data: found, error: uErr } = await sb.auth.admin.getUserById(userId);
  if (uErr || !found?.user) {
    throw new Error(`No auth user ${userId}: ${uErr?.message ?? "not found"}`);
  }

  // Nice-to-have only: it puts a name on the confirmation line. A grant
  // problem here must not stop a recovery that is otherwise fine.
  const { data: profile } = await sb
    .from("profiles")
    .select("anon_number, display_name, friend_code")
    .eq("id", userId)
    .single();

  const code = generateRecoveryCode();
  const email = emailForCode(code);

  // Email and password are both derived from the code, so both have to move
  // together. Changing only the password would leave the account findable at
  // the old address and reachable by neither code.
  const { error } = await sb.auth.admin.updateUserById(userId, {
    email,
    password: stripped(code),
    email_confirm: true,
  });
  if (error) throw error;

  const who = profile
    ? `${profile.display_name ?? `Anonymous #${profile.anon_number}`} (${profile.friend_code})`
    : userId;
  console.log(`\nRe-keyed ${who}.\n`);
  console.log("  New recovery code:\n");
  console.log(`      ${code}\n`);
  console.log(
    "  Their old code is dead. Their profile, rigs, stats, friends and\n" +
      "  leaderboard history are untouched.\n\n" +
      "  Hand this over in person or somewhere you'd send a password, then\n" +
      "  delete your copy. Anyone holding it IS the account.\n\n" +
      "  Devices still signed in keep working on their existing session. If\n" +
      "  the code leaked rather than got lost, sign those out too:\n" +
      "    await sb.auth.admin.signOut(userId, 'global')\n",
  );
}

/* ----------------------------------------------------------------- main */

const needle = flag("--find");
const userId = flag("--user");

if (needle && needle !== true) {
  await find(String(needle));
} else if (userId && userId !== true) {
  if (!args.includes("--yes")) {
    console.error(
      "This replaces their sign-in key and cannot be undone.\n" +
        "Re-run with --yes once you're sure it's the right account.",
    );
    process.exit(1);
  }
  await rekey(String(userId));
} else {
  console.error("Nothing to do. See the usage block at the top of this file.");
  process.exit(1);
}
