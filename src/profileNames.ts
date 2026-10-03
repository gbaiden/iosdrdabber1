/**
 * Profile names, the parts with no network in them.
 *
 * The controller imports these directly, while everything under
 * services/social* loads only once someone has turned Social on. Keeping the
 * text rules here is what lets the name field live in the main chunk without
 * dragging the Social code in with it — the same split profileColors.ts makes
 * for colours.
 *
 * The names themselves are stored on the account (device_profile_names,
 * supabase/part21). Loading and saving is services/socialProfileNames.ts.
 */

/** Characters, not UTF-16 units: the database counts an emoji as one. */
export const PROFILE_NAME_MAX = 20;

/** Index 0 is profile 1. null means that profile has no name. Always five. */
export type ProfileNames = (string | null)[];

export function emptyProfileNames(): ProfileNames {
  return [null, null, null, null, null];
}

/** Five entries from whatever came back, anything unusable as null. */
export function toProfileNames(raw: unknown): ProfileNames {
  const out = emptyProfileNames();
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < 5; i++) {
    const v: unknown = raw[i];
    out[i] = typeof v === "string" && v ? v : null;
  }
  return out;
}

/** The stored name for profile 1-5, or null. */
export function profileNameOf(
  names: ProfileNames | null | undefined,
  profile: number,
): string | null {
  if (profile < 1 || profile > 5) return null;
  return names?.[profile - 1] ?? null;
}

/** What to call a profile on screen: its name, or "Profile 3". */
export function profileLabel(
  names: ProfileNames | null | undefined,
  profile: number,
): string {
  return profileNameOf(names, profile) ?? `Profile ${profile}`;
}

// Control characters, and the bidi overrides that make text display in a
// different order from the one it is stored in. A profile name has no use for
// either.
const STRIP = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/**
 * The clean-up set_profile_name() applies in the database, done here first so
 * the field shows exactly what will be stored:
 *   - control characters and bidi overrides removed, except that whitespace
 *     ones (tab, newline) become a space rather than gluing words together
 *   - runs of whitespace collapsed to one space, ends trimmed
 *   - cut to PROFILE_NAME_MAX characters
 * An empty result means "no name".
 */
export function normalizeProfileName(input: string): string {
  const cleaned = input
    .replace(STRIP, (ch) => (/\s/.test(ch) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, PROFILE_NAME_MAX).join("").trim();
}
