// Single source of truth for per-profile colors.
// Profile 5 (white) needs dark text + an outline treatment because a flat
// white-on-white fill would be invisible on the dark UI.
export interface ProfileColor {
  fill: string;
  text: string;
}

export const PROFILE_COLORS: Record<number, ProfileColor> = {
  1: { fill: "#a855f7", text: "#ffffff" }, // purple
  2: { fill: "#3b82f6", text: "#ffffff" }, // blue
  3: { fill: "#06b6d4", text: "#ffffff" }, // cyan
  4: { fill: "#f97316", text: "#ffffff" }, // orange
  5: { fill: "#ffffff", text: "#1a1a2e" }, // white -> dark text
};

export const DEFAULT_PROFILE_COLOR: ProfileColor = { fill: "#ff6b35", text: "#ffffff" };

export function profileColor(profile: number): ProfileColor {
  return PROFILE_COLORS[profile] ?? DEFAULT_PROFILE_COLOR;
}

// Dark text is what marks profile 5 as needing the outline treatment.
export function profileNeedsOutline(profile: number): boolean {
  const c = profileColor(profile);
  return c.text !== "#ffffff";
}