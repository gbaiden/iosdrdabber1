import { getSupabase } from "./supabase";
import type { AppSettings } from "../appSettings";

/**
 * The app's own settings, kept on the Social account.
 *
 * The backend already knows who someone is across phones, which is the only
 * hard part of this. So the settings in `src/appSettings.ts` — auto connect,
 * the low power warning and its percentage, Advanced Stealth, and the small
 * "you have seen this" flags — get one row per account, and survive clearing
 * site data, reinstalling the APK, or moving to a new phone.
 *
 * Nothing here is shown to anyone. The row is owner-only in the database, no
 * RPC reads it, and it never reaches a leaderboard or a friend. It is a
 * backup of this app's own state, nothing more.
 *
 * Gated on `profiles.sync_app_settings`. The caller checks that switch; this
 * module does the network and nothing else, and lives in a lazy chunk so a
 * phone that never opted in downloads none of it.
 */

/** Exactly the columns in public.app_settings, minus updated_at. */
interface SettingsRow {
  auto_connect: boolean | null;
  low_battery_enabled: boolean | null;
  low_battery_threshold: number | null;
  low_battery_dismissed: boolean | null;
  advanced_stealth: boolean | null;
  native_promo_dismissed: boolean | null;
  skrunkle_shown: string | null;
}

const COLUMNS =
  "auto_connect, low_battery_enabled, low_battery_threshold, " +
  "low_battery_dismissed, advanced_stealth, " +
  "native_promo_dismissed, skrunkle_shown";

/**
 * A null column means the account has never had an opinion on that setting —
 * a row written by an older build, say. It comes back as `undefined` rather
 * than as a value, so `applyRemoteSettings` leaves the phone's own alone
 * instead of resetting it.
 */
function toSettings(row: SettingsRow): Partial<AppSettings> {
  const out: Partial<AppSettings> = {};
  if (row.auto_connect !== null) out.autoConnect = row.auto_connect;
  if (row.low_battery_enabled !== null) out.lowBatteryEnabled = row.low_battery_enabled;
  if (row.low_battery_threshold !== null) {
    out.lowBatteryThreshold = row.low_battery_threshold;
  }
  if (row.low_battery_dismissed !== null) {
    out.lowBatteryDismissed = row.low_battery_dismissed;
  }
  if (row.advanced_stealth !== null) out.advancedStealth = row.advanced_stealth;
  if (row.native_promo_dismissed !== null) {
    out.nativePromoDismissed = row.native_promo_dismissed;
  }
  if (row.skrunkle_shown === "yes" || row.skrunkle_shown === "no") {
    out.skrunkleShown = row.skrunkle_shown;
  }
  return out;
}

async function currentUserId(): Promise<string | null> {
  const sb = await getSupabase();
  const { data } = await sb.auth.getSession();
  return data.session?.user.id ?? null;
}

/**
 * What the account has, or null if it has never been written — a fresh
 * account, or one that opted in before this existed. Null is not an error and
 * not an empty settings object: it means "no opinion", and the caller should
 * leave the phone as it is and push instead.
 */
export async function fetchAppSettings(): Promise<Partial<AppSettings> | null> {
  const userId = await currentUserId();
  if (!userId) return null;

  const sb = await getSupabase();
  const { data, error } = await sb
    .from("app_settings")
    .select(COLUMNS)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;
  return toSettings(data as unknown as SettingsRow);
}

/**
 * Writes the whole set, not a patch.
 *
 * Partial writes look tidier and are wrong here: the row has to be created on
 * the first push, and a patch-shaped insert would leave every setting the
 * caller happened not to be changing as null. Sending all eight every time
 * also means the row is always a complete picture of the phone that wrote it
 * last, which is what makes a restore on a wiped phone actually restore
 * something. It is eight small columns; there is nothing to save by trimming.
 */
export async function pushAppSettings(settings: AppSettings): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;

  const sb = await getSupabase();
  const { error } = await sb.from("app_settings").upsert(
    {
      user_id: userId,
      auto_connect: settings.autoConnect,
      low_battery_enabled: settings.lowBatteryEnabled,
      low_battery_threshold: settings.lowBatteryThreshold,
      low_battery_dismissed: settings.lowBatteryDismissed,
      advanced_stealth: settings.advancedStealth,
      native_promo_dismissed: settings.nativePromoDismissed,
      skrunkle_shown: settings.skrunkleShown,
    },
    { onConflict: "user_id" },
  );
  if (error) throw error;
}

/**
 * Called when the switch is turned off. The row goes, rather than being left
 * behind to be quietly reused if the switch ever comes back on — a privacy
 * switch that leaves the data where it was is not a privacy switch. Nothing
 * local is touched: turning off cloud backup should not also reset the phone.
 */
export async function deleteAppSettings(): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;

  const sb = await getSupabase();
  const { error } = await sb.from("app_settings").delete().eq("user_id", userId);
  if (error) throw error;
}
