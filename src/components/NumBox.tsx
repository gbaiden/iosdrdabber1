import { useEffect, useState } from "react";
import { selectOnFocus, selectAllProps } from "../inputHelpers";

interface Props {
  value: number;
  min: number;
  max: number;
  /** Shown after the number, e.g. "%" or "m". */
  unit: string;
  ariaLabel: string;
  disabled?: boolean;
  /** Shown instead of the number (and the unit) when value is 0, e.g. "Off". */
  zeroLabel?: string;
  /** Called with the clamped value on Enter or when the box loses focus. */
  onCommit: (value: number) => void;
}

/**
 * A small typeable number box that sits next to a slider.
 *
 * type="text" + inputMode="numeric" opens the phone's number pad and still
 * allows select-all on iOS (see inputHelpers). Edits stay local until Enter or
 * blur, then get clamped and committed, so half-typed values never reach the rig.
 */
export default function NumBox({ value, min, max, unit, ariaLabel, disabled, zeroLabel, onCommit }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { if (!editing) setDraft(String(value)); }, [value, editing]);

  const showZeroLabel = !editing && value === 0 && zeroLabel;

  const commit = () => {
    setEditing(false);
    const v = parseInt(draft, 10);
    if (isNaN(v)) { setDraft(String(value)); return; }
    const clamped = Math.max(min, Math.min(max, v));
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <span className="num-box">
      <input type="text" inputMode="numeric" pattern="[0-9]*" enterKeyHint="done"
        className="num-box-input" aria-label={ariaLabel}
        value={showZeroLabel ? zeroLabel : draft}
        disabled={disabled}
        {...selectAllProps}
        onFocus={(e) => { setEditing(true); setDraft(String(value)); selectOnFocus(e); }}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, "").slice(0, String(max).length))}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      />
      {!showZeroLabel && <span className="num-box-unit">{unit}</span>}
    </span>
  );
}
