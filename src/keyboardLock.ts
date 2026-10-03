/**
 * Keeps the layout still while the on-screen keyboard is open.
 *
 * Some phone browsers (Bluefy, other in-app webviews, Android Chrome) shrink
 * the page when the keyboard opens. To the CSS that looks like the window just
 * became short and wide, so a portrait phone flipped to the side-by-side
 * layout and resized everything mid-typing.
 *
 * On a touch screen, the moment a text box gets focus (which is before the
 * keyboard animates in) this records which layout the page was in, as classes
 * on <html>. App.css uses them to hold that layout until focus leaves the box.
 *
 *   kb-open      a text box has focus on a touch screen
 *   kb-portrait  the page was taller than wide (stacked)
 *   kb-stack        it was in the stacked layout (sizes follow the height)
 *   kb-stack-short  it was a short stack (labels hidden)
 *   kb-tablet    it was in the tall tablet sizes (portrait iPad and similar)
 */

const STACK = "(orientation: portrait) and (min-height: 560px)";
const STACK_SHORT = "(orientation: portrait) and (min-height: 560px) and (max-height: 639px)";
const TABLET = "(min-width: 601px) and (max-width: 900px) and (min-height: 821px)";
const CLASSES = ["kb-open", "kb-portrait", "kb-stack", "kb-stack-short", "kb-tablet"];

/** The physical screen's shape. The keyboard shrinks the page, never the screen. */
function screenIsPortrait(): boolean {
  return window.screen.height >= window.screen.width;
}

function isTextBox(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return ["text", "search", "email", "tel", "url", "password", "number", ""].includes(el.type);
}

export function installKeyboardLock(): void {
  if (typeof window === "undefined" || !window.matchMedia) return;
  // Mouse and trackpad users have no on-screen keyboard to worry about.
  if (!window.matchMedia("(pointer: coarse)").matches) return;

  const root = document.documentElement;
  let lockedPortrait: boolean | null = null;

  document.addEventListener("focusin", (e) => {
    if (!isTextBox(e.target as Element)) return;
    // Already locked (hopping from one box to the next): keep the first
    // snapshot, which was taken before any keyboard was up.
    if (root.classList.contains("kb-open")) return;
    root.classList.add("kb-open");
    lockedPortrait = screenIsPortrait();
    // The page height before the keyboard, so a vertically centred layout
    // doesn't re-centre into the smaller space.
    root.style.setProperty("--kb-h", `${window.innerHeight}px`);
    if (window.matchMedia("(orientation: portrait)").matches) root.classList.add("kb-portrait");
    if (window.matchMedia(STACK).matches) root.classList.add("kb-stack");
    if (window.matchMedia(STACK_SHORT).matches) root.classList.add("kb-stack-short");
    if (window.matchMedia(TABLET).matches) root.classList.add("kb-tablet");
  });

  document.addEventListener("focusout", () => {
    // Wait a tick: focus may be moving straight to another text box.
    window.setTimeout(() => {
      if (isTextBox(document.activeElement)) return;
      root.classList.remove(...CLASSES);
      root.style.removeProperty("--kb-h");
      lockedPortrait = null;
    }, 0);
  });

  // Turning the phone over is a real layout change: drop the snapshot. Checked
  // against the physical screen, because some webviews also fire
  // orientationchange when the keyboard resizes the page, and that must not
  // release the lock.
  window.addEventListener("orientationchange", () => {
    window.setTimeout(() => {
      if (lockedPortrait === null || screenIsPortrait() === lockedPortrait) return;
      if (isTextBox(document.activeElement)) (document.activeElement as HTMLElement).blur();
      root.classList.remove(...CLASSES);
      root.style.removeProperty("--kb-h");
      lockedPortrait = null;
    }, 100);
  });
}
