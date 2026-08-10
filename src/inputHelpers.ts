import type { FocusEvent } from "react";

/**
 * Select a field's contents when it gains focus, so typing replaces the value
 * instead of being appended to it. Wire up as `onFocus={selectOnFocus}`.
 *
 * The selection is deferred by a frame on purpose. On iOS and Android the
 * browser positions the caret itself after the focus event fires — as the
 * on-screen keyboard comes up — which collapses any selection made
 * synchronously here. Selecting on the next frame lands after that.
 *
 * Uses select() rather than setSelectionRange(): the latter throws
 * InvalidStateError on input[type=number], which is most of our fields.
 */
export function selectOnFocus(e: FocusEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  requestAnimationFrame(() => {
    // A frame is long enough for the field to have blurred or unmounted.
    if (document.activeElement !== el) return;
    try { el.select(); } catch { /* nothing selectable */ }
  });
}
