import { useEffect, useState } from "react";

/**
 * Halloween easter egg: add the friend "SPOOKY" and a skeleton runs around
 * the screen once.
 *
 * Triggered by a window event rather than a prop, because the friend box
 * lives in the Social chunk, which is lazy loaded and doesn't know App.
 *
 * spooky.webm has a solid black background (no real transparency), so it's
 * drawn with mix-blend-mode: screen: black drops out against the app's dark
 * background and only the skeleton shows. Never takes a tap.
 */

export const SPOOKY_EVENT = "skrunk:spooky";

export function triggerSpooky(): void {
  window.dispatchEvent(new Event(SPOOKY_EVENT));
}

export default function SpookySkeleton() {
  const [run, setRun] = useState(0);

  useEffect(() => {
    const go = () => setRun((n) => n + 1);
    window.addEventListener(SPOOKY_EVENT, go);
    return () => window.removeEventListener(SPOOKY_EVENT, go);
  }, []);

  if (!run) return null;
  return (
    <video
      key={run}
      className="spooky-skeleton"
      src="./spooky.webm"
      autoPlay
      muted
      playsInline
      aria-hidden="true"
      onEnded={() => setRun(0)}
      onError={() => setRun(0)}
    />
  );
}
