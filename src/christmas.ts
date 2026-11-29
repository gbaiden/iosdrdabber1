/**
 * Christmas decorations (Neko's Santa hat, string lights, snow, the snowbank
 * with the snowman and reindeer, frost on the panels) only run from December
 * 1st to the 26th. Nothing here touches the app's colors.
 *
 * `?christmas=1` / `?christmas=0` in the URL forces them on or off, for
 * checking how they look outside the season.
 */
export function isChristmasSeason(now: Date = new Date()): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get("christmas");
    if (q === "1") return true;
    if (q === "0") return false;
  } catch { /* no window */ }
  return now.getMonth() === 11 && now.getDate() <= 26; // 0-based: 11 = December
}
