import { useEffect, useMemo, useRef, useState } from "react";
import bulb1 from "../assets/xmas/bulb1.png";
import bulb2 from "../assets/xmas/bulb2.png";
import bulb3 from "../assets/xmas/bulb3.png";
import bulb4 from "../assets/xmas/bulb4.png";
import bulb1Dim from "../assets/xmas/bulb1-dim.png";
import bulb2Dim from "../assets/xmas/bulb2-dim.png";
import bulb3Dim from "../assets/xmas/bulb3-dim.png";
import bulb4Dim from "../assets/xmas/bulb4-dim.png";

const ON = [bulb1, bulb2, bulb3, bulb4];
const DIM = [bulb1Dim, bulb2Dim, bulb3Dim, bulb4Dim];
const GLOW = ["#f0a93a", "#e8c074", "#d98c2a", "#f2b950"];
const GAP = 40; // px between bulbs

/**
 * A string of warm pixel bulbs hanging under the header. Each bulb dims for a
 * moment now and then, out of step with the others (CSS only; steady for
 * reduced motion). Decorative: aria-hidden, takes no taps.
 */
export default function ChristmasLights() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Bulbs and the sagging wire between them. Timing is random per bulb but
  // fixed per bulb count, so a resize doesn't reshuffle every bulb.
  const { bulbs, wire } = useMemo(() => {
    const n = Math.max(2, Math.floor((width - 24) / GAP) + 1);
    const list = Array.from({ length: n }, (_, i) => ({
      x: 12 + i * GAP,
      y: i % 2 ? 6 : 3,
      k: i % 4,
      dur: 3.2 + ((i * 37) % 23) / 10,
      delay: -((i * 53) % 41) / 10,
    }));
    let d = "M0 2";
    for (const b of list) d += ` Q${b.x - GAP / 2} ${b.y + 5} ${b.x} ${b.y}`;
    d += ` Q${width - (width - list[list.length - 1].x) / 2} ${list[list.length - 1].y + 5} ${width} 2`;
    return { bulbs: list, wire: d };
  }, [width]);

  return (
    <div className="xm-lights" ref={ref} aria-hidden="true">
      {width > 0 && (
        <>
          <svg className="xm-wire" width={width} height="20">
            <path d={wire} fill="none" />
          </svg>
          {bulbs.map((b, i) => (
            <span key={i} className="xm-bulb" style={{ left: b.x - 2, top: b.y, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` }}>
              <span className="xm-bulb-glow" style={{ background: `radial-gradient(circle, ${GLOW[b.k]}88 0, ${GLOW[b.k]}00 70%)` }} />
              <img className="xm-bulb-dim" src={DIM[b.k]} alt="" width={5} height={8} draggable={false} />
              <img className="xm-bulb-on" src={ON[b.k]} alt="" width={5} height={8} draggable={false} />
            </span>
          ))}
        </>
      )}
    </div>
  );
}
