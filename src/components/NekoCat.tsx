import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { prefersReducedMotion } from "../halloween";
import witchSheetUrl from "../assets/neko-witch.png";
import santaSheetUrl from "../assets/neko-santa.png";
import plainSheetUrl from "../assets/neko.png";

/**
 * Neko, living on top of the nav bar all year (in a little pixel witch's hat
 * in October). Tap a
 * menu item and Neko wakes up, runs over to it, sits, yawns and curls up to
 * sleep there. Tap Neko and it jumps. Now and then it wakes on its own to
 * wash or scratch. Decorative: aria-hidden; only the cat itself takes taps.
 *
 * Sprites: Neko by Masayuki Koba, from Neko95/98 by David Harvey (free to use
 * with credit, per its license.txt; see src/assets/NEKO-CREDITS.md). The hat
 * was drawn on for this app. The behaviour below is written for this app,
 * not taken from any Neko port.
 */

const W = 32;   // frame width in the sheet
const H = 36;   // frame height (32 + 4px of headroom for the hat)
const FRAMES = { awake: 0, left1: 1, left2: 2, right1: 3, right2: 4, sleep1: 5, sleep2: 6, sit: 7, yawn: 8, wash: 9, scratch1: 10, scratch2: 11 } as const;
type Frame = keyof typeof FRAMES;

const RUN_SPEED = 90;      // px per second
const RUN_FRAME_MS = 140;  // leg cycle
const SLEEP_FRAME_MS = 900;

type Phase = "sleep" | "startle" | "run" | "settle" | "poke";
type Step = [Frame | "done", number];

/**
 * Sit, maybe fidget (wash its face or scratch), yawn, then back to sleep.
 * Returns [frame, at ms] steps.
 */
function settleSteps(fidget: boolean): Step[] {
  const t: Step[] = [];
  let at = 400;
  if (fidget) {
    if (Math.random() < 0.5) {
      for (let i = 0; i < 6; i++) { t.push([i % 2 ? "sit" : "wash", at]); at += 320; }
    } else {
      for (let i = 0; i < 8; i++) { t.push([i % 2 ? "scratch2" : "scratch1", at]); at += 180; }
    }
    t.push(["sit", at]); at += 350;
  }
  t.push(["yawn", at]); at += 600;
  t.push(["sit", at]); at += 450;
  t.push(["done", at]);
  return t;
}

interface Props {
  /** The element holding the nav buttons; buttons carry data-nav="<view>". */
  container: RefObject<HTMLDivElement | null>;
  /** The view whose button Neko should go and sleep on. */
  target: string;
  /** Seasonal hat: "witch" in October, "santa" in December. Same frames either way. */
  hat?: "witch" | "santa" | null;
}

export default function NekoCat({ container, target, hat = null }: Props) {
  const sheetUrl = hat === "witch" ? witchSheetUrl : hat === "santa" ? santaSheetUrl : plainSheetUrl;
  const [frame, setFrame] = useState<Frame>("sleep1");
  const [phase, setPhase] = useState<Phase>("sleep");
  const elRef = useRef<HTMLDivElement>(null);
  const posRef = useRef<number | null>(null);
  const goalRef = useRef<number | null>(null);
  const phaseRef = useRef<Phase>("sleep");
  const fidgetRef = useRef(false);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  const centreOf = (view: string): number | null => {
    const el = container.current?.querySelector<HTMLElement>(`[data-nav="${view}"]`);
    return el ? el.offsetLeft + el.offsetWidth / 2 : null;
  };
  const place = (x: number) => {
    posRef.current = x;
    if (elRef.current) elRef.current.style.left = `${x}px`;
  };

  // New target: first time (or reduced motion) just be there asleep;
  // otherwise wake up with a start, then run.
  useEffect(() => {
    const to = centreOf(target);
    if (to === null) return;
    goalRef.current = to;
    if (posRef.current === null || prefersReducedMotion()) {
      place(to); setPhase("sleep"); return;
    }
    if (Math.abs(to - posRef.current) < 2 && phaseRef.current === "sleep") return;
    if (phaseRef.current === "run") return; // already running: it just changes course
    // Set the ref now, not on the next render, so the resize watcher below
    // can't mistake this for a resting cat and snap it across.
    phaseRef.current = "startle";
    setPhase("startle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  // Each phase drives its own frames and timers.
  useEffect(() => {
    let timer = 0, raf = 0, tick = 0;
    if (phase === "sleep") {
      setFrame("sleep1");
      if (prefersReducedMotion()) return;
      timer = window.setInterval(() => setFrame(f => (f === "sleep1" ? "sleep2" : "sleep1")), SLEEP_FRAME_MS);
      // Every so often it wakes up by itself for a wash or a scratch.
      let wake = 0;
      const scheduleWake = () => {
        wake = window.setTimeout(() => {
          if (Math.random() < 0.5) { fidgetRef.current = true; setPhase("settle"); }
          else scheduleWake();
        }, 30000 + Math.random() * 40000);
      };
      scheduleWake();
      return () => { window.clearInterval(timer); window.clearTimeout(wake); };
    }
    if (phase === "startle") {
      setFrame("awake");
      timer = window.setTimeout(() => setPhase("run"), 450);
      return () => window.clearTimeout(timer);
    }
    if (phase === "poke") {
      setFrame("awake");
      timer = window.setTimeout(() => { fidgetRef.current = Math.random() < 0.5; setPhase("settle"); }, 650);
      return () => window.clearTimeout(timer);
    }
    if (phase === "settle") {
      setFrame("sit");
      const steps = settleSteps(fidgetRef.current);
      fidgetRef.current = false;
      const ids = steps.map(([f, at]) => window.setTimeout(() => (f === "done" ? setPhase("sleep") : setFrame(f)), at));
      return () => ids.forEach(id => window.clearTimeout(id));
    }
    // run
    let last = performance.now();
    let legTime = 0;
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const goal = goalRef.current ?? posRef.current ?? 0;
      const pos = posRef.current ?? goal;
      const dir = goal >= pos ? 1 : -1;
      const next = Math.abs(goal - pos) <= RUN_SPEED * dt ? goal : pos + dir * RUN_SPEED * dt;
      place(next);
      legTime += dt * 1000;
      if (legTime >= RUN_FRAME_MS) { legTime = 0; tick++; }
      setFrame(dir > 0 ? (tick % 2 ? "right2" : "right1") : (tick % 2 ? "left2" : "left1"));
      if (next === goal) { fidgetRef.current = Math.random() < 0.5; setPhase("settle"); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  // Buttons can change width (fonts loading, resizing): a sleeping Neko stays
  // on its button; one that is waking, running or settling just gets a new
  // goal, so it never jumps across.
  useEffect(() => {
    const el = container.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const to = centreOf(target);
      if (to === null) return;
      goalRef.current = to;
      if (phaseRef.current === "sleep") place(to);
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return (
    <div ref={elRef} className={"neko neko-" + phase} aria-hidden="true">
      <div
        className="neko-sprite"
        style={{ backgroundImage: `url(${sheetUrl})`, backgroundPosition: `${-FRAMES[frame] * W}px 0`, width: W, height: H }}
      />
      {/* Tap target: the cat's body, not the strip where it overlaps the bar,
          so it can never steal a tap meant for a menu item. */}
      <div
        className="neko-hit"
        onPointerDown={() => {
          if (phaseRef.current === "run" || phaseRef.current === "startle" || prefersReducedMotion()) return;
          phaseRef.current = "poke";
          setPhase("poke");
        }}
      />
      {phase === "sleep" && (
        <span className="neko-z">
          <span>z</span><span>z</span><span>z</span>
        </span>
      )}
    </div>
  );
}
