// Buy Me a Coffee, loaded only when someone asks for it.
//
// The widget used to be a <script> in index.html, so every visit downloaded it
// before the app could draw (PageSpeed flagged it as render blocking), and every
// visit pinged a third party. Now it loads the first time the support button is
// pressed.
//
// The widget builds its (hidden) #bmc-wbtn button in a DOMContentLoaded
// listener and never checks document.readyState, so when it's added after the
// page has loaded we fire that event once ourselves. Nothing else in the app
// listens for it. If the widget can't load at all (offline, blocked), the
// support page opens in a new tab instead.
const SRC = "https://cdnjs.buymeacoffee.com/1.0.0/widget.prod.min.js";
const PAGE = "https://buymeacoffee.com/skrunkle";

let loading: Promise<HTMLElement | null> | null = null;

function waitForButton(ms: number): Promise<HTMLElement | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      const btn = document.getElementById("bmc-wbtn");
      if (btn) return resolve(btn);
      if (Date.now() - start > ms) return resolve(null);
      setTimeout(tick, 50);
    };
    tick();
  });
}

function loadWidget(): Promise<HTMLElement | null> {
  const existing = document.getElementById("bmc-wbtn");
  if (existing) return Promise.resolve(existing);
  if (loading) return loading;
  loading = new Promise<HTMLElement | null>((resolve) => {
    const s = document.createElement("script");
    const attrs: Record<string, string> = {
      "data-name": "BMC-Widget",
      "data-cfasync": "false",
      "data-id": "skrunkle",
      "data-description": "Support me on Buy me a coffee!",
      "data-message": "",
      "data-color": "#FF813F",
      "data-position": "Right",
      "data-x_margin": "18",
      "data-y_margin": "18",
    };
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    s.src = SRC;
    s.onload = () => {
      window.dispatchEvent(new Event("DOMContentLoaded"));
      waitForButton(3000).then(resolve);
    };
    s.onerror = () => resolve(null);
    document.body.appendChild(s);
  }).then((btn) => {
    if (!btn) loading = null; // let a later press try again
    return btn;
  });
  return loading;
}

/** The API access Extra (part35): "Skrunks switch controller | Lifetime api
 *  access". Its question asks for the friend code. */
export const API_EXTRA_URL = "https://buymeacoffee.com/skrunkle/e/587199";
export const API_PRICE = "$5";

/** Opens the API Extra in the browser. No widget: the popup only does tips. */
export function openApiExtra(): void {
  window.open(API_EXTRA_URL, "_blank", "noopener");
}

/** Opens the Buy Me a Coffee popup, loading the widget the first time. */
export async function openSupport(): Promise<void> {
  const btn = await loadWidget();
  if (btn) {
    btn.style.pointerEvents = "auto";
    btn.click();
    btn.style.pointerEvents = "none";
  } else {
    window.open(PAGE, "_blank", "noopener");
  }
}
