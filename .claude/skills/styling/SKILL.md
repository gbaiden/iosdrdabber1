---
name: styling
description: CSS styling for Dr Dabber Switch 2 controller web app — App.css conventions, #root scroll fix pattern, bottom nav (web-only), responsive breakpoints, BEM class naming, stealth brightness pattern, media queries. Load when changing CSS or component styling.
---

## Key Files

- `src/App.css` — all component styles, responsive breakpoints
- `src/index.css` — root element styles, `#root { min-height: 0 }`, `#bmc-wbtn` hidden
- `src/App.tsx` — main UI structure (drawers, fire button, device bar, profile tabs, bottom nav)
- `src/components/BottomNav.tsx` — nav links (Tools, TFR Guide, Deals, Controller)
- `src/components/DeviceCurvePanel.tsx` — custom heat curve editor (React.memo'd)
- `src/components/LightDrawer.tsx` — light settings (lazy loaded)
- `src/components/StatsDrawer.tsx` — stats grid (lazy loaded)
- `src/components/ProfileShare.tsx` — profile export/import modal (lazy loaded)

## #root Scroll Fix (IMPORTANT)

The scroll container lives on `#root`, NOT on `body`. Pattern:

```css
html {
  overflow-y: auto;
}

body {
  min-height: 100dvh;
  /* NO padding on body */
}

#root {
  height: 100dvh;
  overflow-y: auto;
  padding-bottom: calc(56px + env(safe-area-inset-bottom, 0px));
}
```

- `#root` has internal scrollbar — no viewport overflow
- `padding-bottom` on `#root` reserves space for bottom nav (56px height + safe area)
- `body` has NO padding — just `min-height: 100dvh`
- Pull-to-refresh preserved (scroll on `#root`, not `body`)
- ShareProfile sits above padding area (sticky/absolute within `#root`)

## Bottom Nav (Web-only)

```css
.bottom-nav {
  position: fixed;
  bottom: 0;
  width: 100%;
  height: 56px;
}
```

Hidden in Capacitor native app via `Capacitor.isNativePlatform()` check in `App.tsx`. Only renders when `!isNativeApp`.

Links: Tools, TFR Guide, Deals, Controller

## Coding Conventions

- CSS per component (App.css is the main stylesheet; inline styles avoided)
- BEM-like class names: `.fire-btn`, `.fire-btn-heating`, `.drawer-slider-row`, `.light-mode-btn`, `.info-btn`
- Mobile-first responsive: breakpoints at 600px (tablet), 380px (small phone)
- No external CSS framework — vanilla CSS
- `useCallback` for all handlers to minimize re-renders

## Responsive Breakpoints

```css
@media (max-width: 600px) { /* tablet adjustments */ }
@media (max-width: 380px) { /* small phone adjustments */ }
```

## Lazy-loaded Components

StatsDrawer, LightDrawer, and ProfileShare use `React.lazy` + `Suspense`. Their code loads on first open, not page load. Main chunk ~3.4% smaller.

## Stealth Mode UI

Stealth toggle suppresses brightness updates from a9 notifications. On fire, temporarily sets brightness=100 for the heat packet, restores on next a9. The `handleToggleStealthFire` does not `await` `setBrightness()` — fire-and-forget so fire button is never blocked.

## Gotchas

- Don't add padding to `body` — it causes double scrollbars with the `#root` pattern
- `#root` must use `height: 100dvh` (not `min-height`) for the internal scroll pattern to work
- `<TeamLeader>+Down` navigates to child sessions; `<Leader>+Up` returns to parent