import { useCallback, useEffect, useRef, useState } from "react";
import NekoCat from "./NekoCat";
import { ChristmasReindeer } from "./ChristmasScene";

export type NavView = "controller" | "social" | "deals";

interface Props {
  view: NavView;
  onViewChange: (v: NavView) => void;
  /**
   * Whether to show Deals. Deals is in-app now, but its store links still open
   * outside sites, and inside the APK an outside link can take the webview
   * away from the app and drop the BLE connection. So it stays web-only.
   */
  showExternal?: boolean;
  /**
   * Whether the bar can be tucked away. On everywhere now (the handle stays on
   * screen, so the navigation is never lost); kept as a switch just in case.
   */
  allowHide?: boolean;
  /** Halloween season: Neko wears a witch's hat and there are pumpkins. */
  halloween?: boolean;
  /** Christmas season: Neko wears a Santa hat on a dusting of snow. */
  christmas?: boolean;
}

// Remembered, because someone who wants the bar out of the way wants it out of
// the way tomorrow too. The handle stays on screen either way, so this can
// never strand anyone without a way back to Social.
const HIDDEN_KEY = "switch2_nav_hidden";

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

export default function BottomNav({
  view,
  onViewChange,
  showExternal = true,
  allowHide = true,
  halloween = false,
  christmas = false,
}: Props) {
  const linksRef = useRef<HTMLDivElement>(null);
  const [stored, setStored] = useState(readHidden);
  // Never hidden where the handle isn't rendered, whatever is in storage:
  // there would be no way to bring the bar back.
  const hidden = allowHide && stored;

  // The bar is fixed, so the page reserves room for it. Hidden, only the
  // handle needs clearing. The flag goes on <html> because the variable that
  // reserves the room lives on #root, which this component does not own.
  useEffect(() => {
    document.documentElement.classList.toggle("nav-hidden", hidden);
    return () => document.documentElement.classList.remove("nav-hidden");
  }, [hidden]);

  const toggleHidden = useCallback(() => {
    setStored((prev) => {
      const next = !prev;
      try { localStorage.setItem(HIDDEN_KEY, next ? "1" : "0"); } catch { /* private mode */ }
      return next;
    });
  }, []);

  const goController = useCallback(() => {
    // Tapping Controller while already on it keeps the old scroll-to-top
    // behaviour, so the button never feels dead.
    if (view === "controller") window.scrollTo({ top: 0, behavior: "smooth" });
    else onViewChange("controller");
  }, [view, onViewChange]);

  const goSocial = useCallback(() => onViewChange("social"), [onViewChange]);

  return (
    <nav
      className={"bottom-nav" + (hidden ? " hidden" : "")}
      aria-label="Main navigation"
    >
      {/* inert while the bar is off screen, so tabbing can't land on a link
          nobody can see. */}
      <div className="bottom-nav-links" ref={linksRef} inert={hidden || undefined}>
        {showExternal && (
          <button
            data-nav="deals"
            className={"bottom-nav-link" + (view === "deals" ? " active" : "")}
            onClick={() => onViewChange("deals")}
            aria-current={view === "deals" ? "page" : undefined}
          >
            Deals
          </button>
        )}
        <button
          data-nav="controller"
          className={"bottom-nav-link" + (view === "controller" ? " active" : "")}
          onClick={goController}
          aria-current={view === "controller" ? "page" : undefined}
        >
          Controller
        </button>
        <button
          data-nav="social"
          className={"bottom-nav-link" + (view === "social" ? " active" : "")}
          onClick={goSocial}
          aria-current={view === "social" ? "page" : undefined}
        >
          Social
        </button>
        {/* Neko walks to whichever item was tapped and naps on it, all year.
            In October it wears a witch's hat, in a little pumpkin patch at
            either end of the bar. */}
        {halloween && !hidden && (
          <>
            <span className="nav-pumpkin nav-pumpkin-a" aria-hidden="true" />
            <span className="nav-pumpkin nav-pumpkin-b" aria-hidden="true" />
            <span className="nav-pumpkin nav-pumpkin-c" aria-hidden="true" />
          </>
        )}
        {/* In December the bar has a light dusting of snow for Neko to nap on. */}
        {christmas && !hidden && <span className="nav-dusting" aria-hidden="true" />}
        {!hidden && <NekoCat container={linksRef} target={view} hat={halloween ? "witch" : christmas ? "santa" : null} />}
      </div>

      {/* Sits inside the bar on the right, and becomes a small tab on the
          bottom edge once the bar is out of the way. */}
      {allowHide && (
        <button
          className="bottom-nav-toggle"
          onClick={toggleHidden}
          aria-expanded={!hidden}
          aria-label={hidden ? "Show the navigation bar" : "Hide the navigation bar"}
          title={hidden ? "Show the bar" : "Hide the bar"}
        >
          {hidden ? "▴" : "▾"}
          {/* Phones, in December: the reindeer stands on this button, since
              there's no room for it beside the bar. Inside the button, so it
              moves with it; it takes no taps. */}
          {christmas && !hidden && <ChristmasReindeer className="nav-reindeer" />}
        </button>
      )}
    </nav>
  );
}
