import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { IconClose } from "./Icons";

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Settings, Lights and Stats open in one of these. It floats over the
 * controller instead of pushing it down: a panel under the header on wide
 * windows, a sheet from the bottom on phones (the CSS decides which).
 *
 * Closes on Escape, on its X, and on a click anywhere outside it. Clicks on
 * the header icons are left alone, since those open and close panels
 * themselves (marked with data-sheet-toggle).
 */
export default function Sheet({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A popup opened from inside the sheet (cleaning assist) gets Escape first.
      if (e.key === "Escape" && !document.querySelector(".dialog-overlay")) closeRef.current();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t)) return;
      if (t.closest("[data-sheet-toggle], .dialog-overlay")) return;
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);

  // Wide windows: line the panel's left edge up with the header icons that
  // open it, pulled back in when that would run it off the right side. The
  // phone layout ignores this (its CSS pins the sheet to the bottom).
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      const anchor = document.querySelector(".bar-icons")?.getBoundingClientRect();
      if (!el || !anchor) return;
      const left = Math.max(16, Math.min(anchor.left, window.innerWidth - el.offsetWidth - 16));
      el.style.setProperty("--sheet-left", `${Math.round(left)}px`);
      el.style.setProperty("--sheet-right", "auto");
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, []);

  return (
    <>
      <div className="sheet-backdrop" aria-hidden="true" />
      <div ref={ref} className="sheet" role="dialog" aria-label={title}>
        <div className="sheet-head">
          <h2 className="sheet-title">{title}</h2>
          <button className="sheet-close" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}>
            <IconClose />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </>
  );
}
