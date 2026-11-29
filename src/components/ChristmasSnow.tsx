import { useMemo } from "react";
import { prefersReducedMotion } from "../halloween";

/**
 * Pixel snow drifting down the screen. Square flakes, CSS animation only.
 * Decorative: no pointer events, hidden from screen readers, off for reduced
 * motion.
 */
export default function ChristmasSnow() {
  const flakes = useMemo(
    () =>
      Array.from({ length: 34 }, (_, i) => ({
        left: Math.random() * 100,
        size: i % 5 === 0 ? 3 : 2,
        opacity: 0.45 + Math.random() * 0.5,
        dur: 7 + Math.random() * 7,
        delay: -Math.random() * 14,
      })),
    [],
  );
  if (prefersReducedMotion()) return null;
  return (
    <div className="xm-snow" aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          style={{
            left: `${f.left}vw`, width: f.size, height: f.size, opacity: f.opacity,
            animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`,
          }}
        />
      ))}
    </div>
  );
}
