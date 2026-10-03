import { useState, useCallback, useEffect, useRef } from "react";

/**
 * Countdown lockout for manual buttons.
 *
 * Returns the seconds left so the button can show it, rather than just going
 * dead — a disabled button with no explanation reads as broken.
 */
export function useCooldown(seconds: number) {
  const [remaining, setRemaining] = useState(0);
  const timer = useRef<number | null>(null);

  const clear = () => {
    if (timer.current !== null) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  useEffect(() => clear, []);

  const start = useCallback(() => {
    clear();
    setRemaining(seconds);
    timer.current = window.setInterval(() => {
      setRemaining((r) => {
        if (r <= 1) {
          clear();
          return 0;
        }
        return r - 1;
      });
    }, 1000);
  }, [seconds]);

  return { remaining, cooling: remaining > 0, start };
}
