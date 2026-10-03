import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../halloween";

/**
 * Every so often a bat flaps across the top of the screen. Decorative only:
 * no pointer events, hidden from screen readers, off for reduced motion.
 */
export default function HalloweenBats() {
  const [flight, setFlight] = useState<{ id: number; top: number; reverse: boolean } | null>(null);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    let timer: number;
    let id = 0;
    const schedule = (first: boolean) => {
      // The first one shows up fairly soon, then every 40 to 90 seconds.
      const wait = first ? 6000 + Math.random() * 6000 : 40000 + Math.random() * 50000;
      timer = window.setTimeout(() => {
        setFlight({ id: ++id, top: 70 + Math.random() * 90, reverse: Math.random() < 0.5 });
        schedule(false);
      }, wait);
    };
    schedule(true);
    return () => window.clearTimeout(timer);
  }, []);

  if (!flight) return null;
  return (
    <span
      key={flight.id}
      className={"hbat" + (flight.reverse ? " hbat-reverse" : "")}
      style={{ top: flight.top }}
      onAnimationEnd={() => setFlight(null)}
      aria-hidden="true"
    >
      <span className="hbat-flap">🦇</span>
    </span>
  );
}
