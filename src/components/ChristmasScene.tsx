import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../halloween";
import snowman from "../assets/xmas/snowman.png";
import snowmanBlink from "../assets/xmas/snowman-blink.png";
import snowmanWave1 from "../assets/xmas/snowman-wave1.png";
import snowmanWave2 from "../assets/xmas/snowman-wave2.png";
import reindeer from "../assets/xmas/reindeer.png";
import reindeerBlink from "../assets/xmas/reindeer-blink.png";
import reindeerEar from "../assets/xmas/reindeer-ear.png";
import reindeerTail from "../assets/xmas/reindeer-tail.png";
import reindeerGraze from "../assets/xmas/reindeer-graze.png";

type Step = [string, number]; // [frame, ms]

// Idle loops: mostly still, with a blink, a wave, an ear or tail flick.
const SNOWMAN: Step[] = [
  [snowman, 2600], [snowmanBlink, 140], [snowman, 1800],
  [snowmanWave1, 180], [snowmanWave2, 180], [snowmanWave1, 180], [snowmanWave2, 180], [snowmanWave1, 180],
  [snowman, 3000], [snowmanBlink, 140],
];
const REINDEER: Step[] = [
  [reindeer, 1900], [reindeerBlink, 140], [reindeer, 1200], [reindeerEar, 160], [reindeer, 900],
  [reindeerTail, 160], [reindeer, 160], [reindeerTail, 160], [reindeer, 1200], [reindeerGraze, 2200],
];

/** Plays a frame loop; just the first frame for reduced motion. */
function useLoop(steps: Step[]): string {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const t = window.setTimeout(() => setI((i + 1) % steps.length), steps[i][1]);
    return () => window.clearTimeout(t);
  }, [i, steps]);
  return steps[i][0];
}

/**
 * The snowbank along the bottom of the screen, behind the nav bar, with a
 * snowman standing in it on the left and a reindeer on the right facing in.
 * Pixel art at 2x. Decorative: aria-hidden, takes no taps. The snowman and
 * reindeer drop out on narrow screens, where they'd sit on the nav bar.
 */
export default function ChristmasScene() {
  const sm = useLoop(SNOWMAN);
  const rd = useLoop(REINDEER);
  return (
    <div className="xm-scene" aria-hidden="true">
      <div className="xm-bank" />
      <img className="xm-snowman" src={sm} alt="" width={30} height={40} draggable={false} />
      <img className="xm-reindeer" src={rd} alt="" width={40} height={34} draggable={false} />
    </div>
  );
}
