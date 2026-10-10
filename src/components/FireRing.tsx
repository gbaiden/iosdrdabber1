import { memo, useState } from "react";

// Thin ring around the FIRE button that fills as the session runs down.
//
// The rig only reports seconds left (a9 countdown), so the session length is
// taken from the first countdown of the session and grows by however much
// the countdown jumps up (a +10 press). Progress is elapsed / length, so the
// ring never runs backwards when time is added. Ticks arrive about once a
// second; the stroke transition smooths them into one continuous sweep.

interface FireRingProps {
  heating: boolean;
  countdown: number;
}

const R = 48;
const CIRC = 2 * Math.PI * R;

function FireRing({ heating, countdown }: FireRingProps) {
  const [total, setTotal] = useState(0);
  // Last reading seen, to tell a +10 (countdown went up) from a tick.
  const [seen, setSeen] = useState({ heating: false, countdown: 0 });

  // Adjusting state while rendering (React's pattern for deriving from a
  // changed prop) keeps this to one render per tick, no effect needed.
  if (heating !== seen.heating || (heating && countdown > 0 && countdown !== seen.countdown)) {
    let t = total;
    if (!heating) t = 0;
    else if (countdown > 0) {
      if (t === 0) t = countdown;                                   // session start
      else if (countdown > seen.countdown) t += countdown - seen.countdown; // +10
    }
    // A 0 reading mid-session is ignored, so the next real tick isn't read as +10.
    setSeen({ heating, countdown: !heating ? 0 : countdown > 0 ? countdown : seen.countdown });
    if (t !== total) setTotal(t);
  }

  if (!heating || total <= 0) return null;
  const progress = Math.min(1, Math.max(0, (total - countdown) / total));

  return (
    <svg className="fire-ring" viewBox="0 0 100 100" aria-hidden="true">
      <circle className="fire-ring-track" cx="50" cy="50" r={R} />
      <circle
        className="fire-ring-bar"
        cx="50" cy="50" r={R}
        strokeDasharray={CIRC}
        strokeDashoffset={CIRC * (1 - progress)}
      />
    </svg>
  );
}

export default memo(FireRing);
