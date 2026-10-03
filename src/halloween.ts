/**
 * Halloween decorations (the cat on the nav bar, the bats, the pumpkin) only
 * run in October and on November 1st. Nothing here touches the app's colors.
 *
 * `?halloween=1` / `?halloween=0` in the URL forces them on or off, for
 * checking how they look outside the season.
 */
export function isHalloweenSeason(now: Date = new Date()): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get("halloween");
    if (q === "1") return true;
    if (q === "0") return false;
  } catch { /* no window */ }
  const month = now.getMonth(); // 0-based: 9 = October
  return month === 9 || (month === 10 && now.getDate() === 1);
}

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
