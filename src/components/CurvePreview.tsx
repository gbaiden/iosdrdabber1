import { memo, useId } from "react";
import type { DeviceCurvePoint } from "../services";
import { modeToCurvePoints, shapeWasClamped, MODE_ASCENT, MODE_HILL } from "../services/curveShapes";
import {
  VB_W, VB_H, PAD, PLOT_W, BASE_Y, GRID_COLS, GRID_TEMPS,
  yFor, coordsFor, pathsFor,
} from "./curveGeometry";

/**
 * Read-only curve graph. Draws any profile — built-in mode or custom — using
 * the same geometry and the same CSS classes as the editor, so a friend's curve
 * looks identical to one of your own.
 *
 * No pointer handling and no state. The editor keeps its own interactive <svg>;
 * this is for anywhere a curve is shown rather than edited.
 */

interface Props {
  /** Heat mode byte (0xa1-0xf1). Built-ins are reconstructed from temp + hold. */
  mode: number;
  tempF: number;
  holdSecs: number;
  /** Real points, for Custom profiles. Ignored for built-in modes. */
  customCurve?: DeviceCurvePoint[];
  /** Pixel height. Width always fills the container. */
  height?: number;
  /** Hide grid lines and node dots — for small inline previews. */
  compact?: boolean;
  className?: string;
}

export const CurvePreview = memo(function CurvePreview({
  mode,
  tempF,
  holdSecs,
  customCurve,
  height = 90,
  compact = false,
  className = "",
}: Props) {
  // Gradient ids are document-global, so several previews on one screen would
  // otherwise all paint with whichever gradient mounted last.
  // useId() returns colons (":r0:"), which are legal in an id but awkward
  // inside a url(#...) reference, so strip to alphanumerics.
  const gradientId = `curvePreviewFill-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  const points = modeToCurvePoints(mode, tempF, holdSecs, customCurve);
  const clamped = shapeWasClamped(mode, tempF, holdSecs);

  // The widest point, not the last one. They are the same for a sorted curve,
  // but taking the last would let one stray point sit far outside the box.
  const lastClock = points.reduce((m, p) => Math.max(m, p.timeSecs), 0);

  // Scale to the curve exactly rather than snapping to the editor's axis
  // ladder (10/15/20/30/45/60/90). That ladder exists so the axis doesn't
  // slide around while you drag a point; a static preview never drags, and
  // snapping just leaves a 50s curve sitting in a 60s box, filling five
  // sixths of the width for no reason a viewer can see.
  const axisMax = Math.max(1, lastClock);

  // Fewer than two points can't draw a line, and an empty graph reads as a
  // rendering bug rather than as missing data.
  const hasShape = points.length >= 2;
  const coords = coordsFor(points, axisMax);
  const { line, area } = pathsFor(coords);

  if (!hasShape) {
    return (
      <div
        className={`curve-preview curve-preview-empty ${className}`.trim()}
        style={{ height }}
      >
        <span className="curve-preview-nodata">No curve saved yet</span>
      </div>
    );
  }

  return (
    <div className={`curve-preview ${className}`.trim()} style={{ height }}>
      <svg
        className="dcg-canvas"
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Heat curve, ${points.length} point${points.length === 1 ? "" : "s"}`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {!compact && (
          <>
            {Array.from({ length: GRID_COLS + 1 }, (_, k) => {
              const gx = PAD.l + (k / GRID_COLS) * PLOT_W;
              return (
                <line
                  key={`gx${k}`}
                  className="dcg-grid"
                  x1={gx} y1={PAD.t} x2={gx} y2={BASE_Y}
                />
              );
            })}
            {GRID_TEMPS.map(f => (
              <line
                key={`gy${f}`}
                className="dcg-grid"
                x1={PAD.l} y1={yFor(f)} x2={PAD.l + PLOT_W} y2={yFor(f)}
              />
            ))}
          </>
        )}

        {area && <path className="dcg-area" d={area} fill={`url(#${gradientId})`} />}
        {line && <path className="dcg-line" d={line} />}

        {!compact &&
          coords.map((c, i) => (
            <circle key={i} className="dcg-node" cx={c.x} cy={c.y} r={4} />
          ))}
      </svg>

      {/* Without this, a mode that ran past the device's 250-650°F range just
          looks like it flattens out, which reads as a different mode entirely. */}
      {/* Says which limit and why, so it can't be read as the TIME being cut:
          e.g. Ascent from 650°F can't climb past the rig's 650°F maximum. */}
      {clamped && (
        <span className="curve-preview-note">
          {mode === MODE_ASCENT || mode === MODE_HILL
            ? "Capped at 650°F (rig max)"
            : "Bottoms out at 250°F (rig min)"}
        </span>
      )}
    </div>
  );
});

export default CurvePreview;
