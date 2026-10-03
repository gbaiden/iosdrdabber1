import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabase } from "./supabase";

/**
 * Identity for the social feature.
 *
 * There is no email and no password anyone types. Opting in generates a
 * recovery code, which IS the credential: the account's address is derived
 * from it by hash, and the code itself is the password. So the code alone is
 * enough to sign in on another phone, and nothing personal is ever collected.
 *
 * Originally this used Supabase anonymous sign-in and converted the account
 * later. That path needs email and password set in two separate calls and has
 * a history of demanding email verification even with confirmations off,
 * which would strand users with no inbox to confirm from. Signing up directly
 * skips the whole failure mode for an identical result.
 */

const CODE_KEY = "switch2_social_recovery";

/**
 * Mirror of profiles.sync_app_settings, cached so App.tsx can read it from
 * the main bundle without importing any of this. Refreshed on every identity
 * load and cleared on sign out.
 */
const SETTINGS_SYNC_KEY = "switch2_social_settings_sync";
const EMAIL_DOMAIN = "anon.skrunk.org";

// 31 characters. No 0/O/1/I/L, so a code can be read aloud or copied off a
// screen without the usual ambiguities.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LEN = 20;
const GROUP = 5;

export interface SocialIdentity {
  userId: string;
  displayName: string;
  friendCode: string;
  showOnGlobal: boolean;
  publishProfiles: boolean;
  /** Whether friends see the names you gave your rigs, or just the model. */
  showDeviceNames: boolean;
  /** Whether friends see your profile names, or "Profile 1" to "Profile 5". */
  showProfileNames: boolean;
  /**
   * Whether the app's own settings — auto connect, the low power warning,
   * Advanced Stealth — are kept on the account. Unlike the three above, this
   * shows nothing to anybody: the row is owner-only and no RPC reads it.
   */
  syncAppSettings: boolean;
  hasApprovedName: boolean;
}

interface ProfileRow {
  id: string;
  anon_number: number;
  display_name: string | null;
  show_on_global: boolean;
  publish_profiles: boolean;
  show_device_names: boolean;
  show_profile_names: boolean;
  sync_app_settings: boolean;
}

/* --- recovery codes ------------------------------------------------------ */

/**
 * 20 characters of the alphabet above, roughly 99 bits. Rejection sampling
 * rather than a plain modulo: 256 isn't a multiple of 31, so `byte % 31` alone
 * would make the first few letters measurably more likely than the rest.
 */
export function generateRecoveryCode(): string {
  const out: string[] = [];
  const buf = new Uint8Array(1);
  const limit = ALPHABET.length * Math.floor(256 / ALPHABET.length); // 248

  while (out.length < CODE_LEN) {
    crypto.getRandomValues(buf);
    if (buf[0] >= limit) continue;
    out.push(ALPHABET[buf[0] % ALPHABET.length]);
  }

  return group(out.join(""));
}

function group(raw: string): string {
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i += GROUP) parts.push(raw.slice(i, i + GROUP));
  return parts.join("-");
}

/** Strips anything that isn't a code character, upper-cases, regroups. */
export function normalizeRecoveryCode(input: string): string {
  const raw = input
    .toUpperCase()
    .split("")
    .filter((ch) => ALPHABET.includes(ch))
    .slice(0, CODE_LEN)
    .join("");
  return group(raw);
}

export function isValidRecoveryCode(input: string): boolean {
  return normalizeRecoveryCode(input).replace(/-/g, "").length === CODE_LEN;
}

function stripped(code: string): string {
  return code.replace(/-/g, "").toUpperCase();
}

/* --- derivation ---------------------------------------------------------- */

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * The account address, derived from the code so that the code alone is enough
 * to sign in anywhere. The prefix is domain separation: the address and the
 * password come from the same secret, and without it they'd be related in a
 * way that invites someone to try working backwards from one to the other.
 */
async function emailForCode(code: string): Promise<string> {
  const hash = await sha256Hex(`skrunk-social-email-v1:${stripped(code)}`);
  return `u${hash.slice(0, 31)}@${EMAIL_DOMAIN}`;
}

/* --- local storage of the code ------------------------------------------- */

export function getStoredRecoveryCode(): string | null {
  try {
    return localStorage.getItem(CODE_KEY);
  } catch {
    return null;
  }
}

function storeCode(code: string): void {
  try {
    localStorage.setItem(CODE_KEY, code);
  } catch {
    // Private mode. The session still works; the code just can't be shown
    // again later, which is why the UI makes you save it up front.
  }
}

function clearStoredCode(): void {
  try {
    localStorage.removeItem(CODE_KEY);
    localStorage.removeItem(SETTINGS_SYNC_KEY);
  } catch {
    /* nothing to do */
  }
}

/* --- profile ------------------------------------------------------------- */

async function ensureProfile(sb: SupabaseClient, userId: string): Promise<void> {
  // Look first. An INSERT takes the next anon_number BEFORE the primary key is
  // checked, so inserting for an account that already has a profile (every
  // recovery-code sign-in) burns a number even though it fails. Confirmed by
  // watching the sequence move on a duplicate insert.
  const { data: existing } = await sb.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (existing) return;

  const { error } = await sb.from("profiles").insert({ id: userId });
  // 23505 is unique_violation: the row already exists, which is fine.
  if (error && error.code !== "23505") throw error;
}

async function loadIdentity(sb: SupabaseClient): Promise<SocialIdentity | null> {
  const { data: userData } = await sb.auth.getUser();
  const user = userData.user;
  if (!user) return null;

  // Columns are listed explicitly rather than "*" because select is granted
  // per column: friend_code is deliberately not readable, even by its owner.
  const { data, error } = await sb
    .from("profiles")
    .select("id, anon_number, display_name, show_on_global, publish_profiles, show_device_names, show_profile_names, sync_app_settings")
    .eq("id", user.id)
    .single();

  if (error) throw error;
  const row = data as ProfileRow;

  const { data: code, error: codeError } = await sb.rpc("my_friend_code");
  if (codeError) throw codeError;

  try {
    localStorage.setItem(SETTINGS_SYNC_KEY, row.sync_app_settings ? "1" : "0");
  } catch { /* private mode: settings sync just stays off on this phone */ }

  return {
    userId: row.id,
    displayName: row.display_name ?? `Anonymous #${row.anon_number}`,
    friendCode: (code as string | null) ?? "",
    showOnGlobal: row.show_on_global,
    publishProfiles: row.publish_profiles,
    showDeviceNames: row.show_device_names,
    showProfileNames: row.show_profile_names,
    syncAppSettings: row.sync_app_settings,
    hasApprovedName: row.display_name !== null,
  };
}

/* --- public API ---------------------------------------------------------- */

/** Current identity, or null if this device has never opted in. */
export async function getIdentity(): Promise<SocialIdentity | null> {
  const sb = await getSupabase();
  const { data } = await sb.auth.getSession();
  if (!data.session) return null;
  return loadIdentity(sb);
}

/**
 * Creates the account. Returns the recovery code alongside the identity
 * because this is the only moment it can be shown for the first time.
 */
export async function optIn(): Promise<{
  identity: SocialIdentity;
  recoveryCode: string;
}> {
  const sb = await getSupabase();
  const recoveryCode = generateRecoveryCode();
  const email = await emailForCode(recoveryCode);

  const { data, error } = await sb.auth.signUp({
    email,
    password: stripped(recoveryCode),
  });

  if (error) {
    if (/already registered/i.test(error.message)) {
      // 31^20 says this should never happen. If it ever does, a fresh code
      // is the whole fix.
      throw new Error("Code collision, freak accident. Try turning it on again.");
    }
    throw error;
  }

  if (!data.user) throw new Error("Sign up returned no user.");

  // signUp only withholds a session when the project still wants the address
  // confirmed, and these addresses have no inbox behind them.
  if (!data.session) {
    throw new Error(
      "Supabase is still asking for email confirmation. Turn off " +
        "'Confirm email' under Authentication and try again.",
    );
  }

  storeCode(recoveryCode);
  await ensureProfile(sb, data.user.id);

  const identity = await loadIdentity(sb);
  if (!identity) throw new Error("Account created but the profile didn't load.");
  return { identity, recoveryCode };
}

/** Signs this device in to an account that already exists. */
export async function signInWithRecoveryCode(
  input: string,
): Promise<SocialIdentity> {
  if (!isValidRecoveryCode(input)) {
    throw new Error(`A recovery code is ${CODE_LEN} characters.`);
  }

  const sb = await getSupabase();
  const code = normalizeRecoveryCode(input);
  const email = await emailForCode(code);

  const { data, error } = await sb.auth.signInWithPassword({
    email,
    password: stripped(code),
  });

  if (error) {
    if (/invalid login credentials/i.test(error.message)) {
      throw new Error("No account for that code. Check it and try again.");
    }
    throw error;
  }
  if (!data.user) throw new Error("Sign in returned no user.");

  storeCode(code);
  await ensureProfile(sb, data.user.id);

  const identity = await loadIdentity(sb);
  if (!identity) throw new Error("Signed in but the profile didn't load.");
  return identity;
}

/** Updates the privacy switches. Nothing else on the profile is writable. */
export async function setPrivacy(patch: {
  showOnGlobal?: boolean;
  publishProfiles?: boolean;
  showDeviceNames?: boolean;
  showProfileNames?: boolean;
  syncAppSettings?: boolean;
}): Promise<SocialIdentity> {
  const sb = await getSupabase();
  const { data } = await sb.auth.getUser();
  if (!data.user) throw new Error("Not signed in.");

  // Turning settings sync OFF deletes the stored row, and it goes FIRST. If
  // the delete fails the switch stays on, which is the honest outcome: a
  // switch that reads "off" over data still sitting on the server is worse
  // than a switch that failed to move and said so. Nothing local is touched
  // either way — turning off the backup shouldn't reset the phone.
  if (patch.syncAppSettings === false) {
    const { deleteAppSettings } = await import("./socialSettings");
    await deleteAppSettings();
  }

  const update: Record<string, boolean> = {};
  if (patch.showOnGlobal !== undefined) update.show_on_global = patch.showOnGlobal;
  if (patch.publishProfiles !== undefined) {
    update.publish_profiles = patch.publishProfiles;
  }
  if (patch.showDeviceNames !== undefined) {
    update.show_device_names = patch.showDeviceNames;
  }
  if (patch.showProfileNames !== undefined) {
    update.show_profile_names = patch.showProfileNames;
  }
  if (patch.syncAppSettings !== undefined) {
    update.sync_app_settings = patch.syncAppSettings;
  }

  const { error } = await sb.from("profiles").update(update).eq("id", data.user.id);
  if (error) throw error;

  // Turning it ON seeds the account from this phone straight away, so the
  // backup exists before the next change rather than after it. Failure is not
  // fatal — the switch is on, and the next setting someone touches pushes the
  // whole set anyway.
  if (patch.syncAppSettings === true) {
    try {
      const [{ pushAppSettings }, { readAppSettings }] = await Promise.all([
        import("./socialSettings"),
        import("../appSettings"),
      ]);
      await pushAppSettings(readAppSettings());
    } catch { /* the next local change re-sends it */ }
  }

  const identity = await loadIdentity(sb);
  if (!identity) throw new Error("Saved, but the profile didn't reload.");
  return identity;
}

/** Signs out this device only. The account and its data stay put. */
export async function signOutHere(): Promise<void> {
  const sb = await getSupabase();
  await sb.auth.signOut();
  clearStoredCode();
}

/**
 * Deletes the account everywhere, for good. The RPC runs with elevated rights
 * because a client can't touch auth.users, and every social table cascades off
 * it, so one call clears the profile, devices, stats, snapshots, friendships
 * and name request together.
 */
export async function deleteAccount(): Promise<void> {
  const sb = await getSupabase();
  const { error } = await sb.rpc("delete_my_account");
  if (error) throw error;
  await sb.auth.signOut();
  clearStoredCode();
}
