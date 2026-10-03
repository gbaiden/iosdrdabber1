/**
 * Turns anything thrown into something readable.
 *
 * Supabase throws PostgrestError objects, which are plain objects with
 * message/details/hint/code and are NOT instanceof Error. The usual
 * `e instanceof Error ? e.message : String(e)` therefore renders them as
 * "[object Object]", which hides the actual problem — a missing function, a
 * policy refusal — behind a useless string.
 */
export function formatError(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;

  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof o.message === "string" && o.message) parts.push(o.message);
    if (typeof o.details === "string" && o.details && o.details !== o.message) {
      parts.push(o.details);
    }
    if (typeof o.hint === "string" && o.hint) parts.push(o.hint);
    if (parts.length) {
      const code = typeof o.code === "string" && o.code ? ` (${o.code})` : "";
      return parts.join(" — ") + code;
    }
    try {
      return JSON.stringify(e);
    } catch {
      return "Something went wrong.";
    }
  }

  return String(e);
}
