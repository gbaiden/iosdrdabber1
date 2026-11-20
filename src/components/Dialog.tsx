import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

interface Props {
  title: ReactNode;
  children?: ReactNode;
  /** The buttons. Laid out in one row, or stacked with `stackActions`. */
  actions?: ReactNode;
  stackActions?: boolean;
  /**
   * Called on Escape and on a click outside the box. Leave it out for a popup
   * that has to be answered with one of its own buttons.
   */
  onClose?: () => void;
  /** Escape still closes, a click outside does not. For popups whose close is a real answer. */
  keepOnBackdrop?: boolean;
  className?: string;
}

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * The one popup every dialog in the app is built from: same box, same
 * buttons, same behaviour. Escape closes, Tab stays inside, and focus goes
 * back to whatever opened it.
 */
export default function Dialog({ title, children, actions, stackActions, onClose, keepOnBackdrop, className }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    // The box itself, not its first button: Enter on a popup that just
    // appeared should never press something nobody looked at yet.
    box?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (!box) return;
      if (e.key === "Escape" && closeRef.current) {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (!box.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="dialog-overlay"
      data-nosnippet=""
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && onClose && !keepOnBackdrop) onClose();
      }}
    >
      <div
        ref={boxRef}
        className={`dialog${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h2 className="dialog-title" id={titleId}>{title}</h2>
        {children}
        {actions && (
          <div className={`dialog-actions${stackActions ? " dialog-actions-stack" : ""}`}>{actions}</div>
        )}
      </div>
    </div>
  );
}
