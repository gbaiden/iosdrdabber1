import { getSupabase } from "./supabase";

/**
 * Display name requests.
 *
 * Names are reviewed by hand before they appear. The database refuses to let
 * a user write profiles.display_name directly (part 7 revoked the column
 * grant), so approval genuinely cannot be skipped — the only writer is the
 * trigger that fires when you flip a request to approved.
 *
 * user_id is the primary key of name_requests, so a resubmission replaces the
 * pending one rather than stacking a second request on your queue.
 */

export type NameStatus = "pending" | "approved" | "rejected";

export interface NameRequest {
  requestedName: string;
  status: NameStatus;
  rejectReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

interface NameRow {
  requested_name: string;
  status: NameStatus;
  reject_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
}

const COLUMNS = "requested_name, status, reject_reason, created_at, reviewed_at";

export async function getNameRequest(): Promise<NameRequest | null> {
  const sb = await getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) return null;

  const { data, error } = await sb
    .from("name_requests")
    .select(COLUMNS)
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  const row = data as NameRow;
  return {
    requestedName: row.requested_name,
    status: row.status,
    rejectReason: row.reject_reason,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
  };
}

/** Client-side mirror of the database checks, so typos surface as you type. */
export function checkName(name: string): string | null {
  const n = name.trim();
  if (n.length < 3 || n.length > 20) return "3 to 20 characters.";
  if (!/^[A-Za-z0-9 ._-]+$/.test(n)) return "Letters, numbers, spaces and . _ - only.";
  if (/ {2}/.test(n)) return "No double spaces.";
  return null;
}

/** Replaces any pending request rather than adding another. */
export async function requestName(name: string): Promise<NameRequest> {
  const local = checkName(name);
  if (local) throw new Error(local);

  const sb = await getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) throw new Error("Not signed in.");

  const { error } = await sb
    .from("name_requests")
    .upsert(
      { user_id: auth.user.id, requested_name: name.trim(), status: "pending" },
      { onConflict: "user_id" },
    );

  if (error) throw error;

  const saved = await getNameRequest();
  if (!saved) throw new Error("Request saved but didn't load back.");
  return saved;
}
