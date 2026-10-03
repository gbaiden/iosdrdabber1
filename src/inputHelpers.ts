import type { FocusEvent, MouseEvent } from "react";

/* ---------------------------------------------------------------------------
 * Select-all-on-focus, so typing replaces a field's value instead of being
 * appended to it.
 *
 * The important constraint, and the reason this looks over-built:
 * per the HTML spec, select() and setSelectionRange() only apply to inputs of
 * type text, search, url, tel and password. input[type=number] does NOT
 * support selection. Chrome and Firefox let select() work on number fields
 * anyway; WebKit follows the spec and silently does nothing — so on iOS
 * (Safari, Bluefy, any WKWebView) none of this works on a number input.
 *
 * Every field that uses these helpers must therefore be
 * type="text" inputMode="numeric" pattern="[0-9]*", which keeps the numeric
 * keypad on mobile while actually supporting selection. Validation is not lost
 * — min/max on a number input never constrained typed values anyway, and every
 * one of these fields already clamps in its own commit/blur handler.
 * ------------------------------------------------------------------------- */

/** Tracks fields whose current focus is brand new, so a second tap in an
 *  already-focused field can still position the caret normally. */
const freshlyFocused = new WeakSet<HTMLInputElement>();

function selectAll(el: HTMLInputElement) {
  try {
    el.select();
    // select() alone is unreliable in WebKit; an explicit range is what sticks.
    el.setSelectionRange(0, el.value.length);
  } catch {
    /* input type doesn't support selection — see the note above */
  }
}

/**
 * Wire up as `onFocus={selectOnFocus}`.
 *
 * Selects three times on purpose. Mobile browsers position the caret
 * themselves at various points after the focus event — as the keyboard opens,
 * and again on the tap's mouseup — each of which collapses an earlier
 * selection. Synchronous covers desktop, the next frame covers most of mobile,
 * and the short timeout covers iOS opening the keypad. Re-selecting is
 * idempotent, and each attempt bails if focus has since moved elsewhere.
 */
export function selectOnFocus(e: FocusEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  freshlyFocused.add(el);
  selectAll(el);
  requestAnimationFrame(() => { if (document.activeElement === el) selectAll(el); });
  setTimeout(() => { if (document.activeElement === el) selectAll(el); }, 50);
}

/**
 * Wire up as `onMouseUp={keepSelectionOnTap}`.
 *
 * A tap fires focus first, then places the caret on mouseup — which wipes out
 * the selection we just made. Suppressing that default only for the tap that
 * caused the focus keeps select-all working, while leaving later taps free to
 * put the caret where the user wants it.
 */
export function keepSelectionOnTap(e: MouseEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  if (!freshlyFocused.has(el)) return;
  freshlyFocused.delete(el);
  e.preventDefault();
}

/** Spread onto an input: `<input {...selectAllProps} />`. Override onFocus
 *  after the spread if the field needs to do something else on focus too. */
export const selectAllProps = {
  onFocus: selectOnFocus,
  onMouseUp: keepSelectionOnTap,
};
