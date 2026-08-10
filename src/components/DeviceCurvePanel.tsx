import { useState, useEffect, useRef, memo } from "react";
import type { DeviceCurvePoint } from "../services";
import { validateCurve } from "../services/profileCodec";

const STORAGE_KEY = "switch2_device_curve";

const DEFAULT_POINTS: DeviceCurvePoint[] = [
  { tempF: 400, timeSecs: 15 },
  { tempF: 450, timeSecs: 15 },
];

function clampTemp(v: number): number {
  return Math.max(250, Math.min(650, v));
}
function clampTime(v: number): number {
  return Math.max(0, Math.min(90, v));
}

const MAX_RISE_RATE = 10; // °F per second max rise
const MAX_FALL_RATE = 3;  // °F per second max fall

interface TransitionViolation {
  fromIdx: number;
  rate: number;
  dir: "rise" | "fall";
  maxRate: number;
}

interface Props {
  connectionKey: number;       // increments on each new BLE connection
  deviceCurve: DeviceCurvePoint[]; // curve read back from device via AA/AB
  onApply: (points: DeviceCurvePoint[]) => void;
  disabled?: boolean;
  useCelsius?: boolean;
}

function fToC(f: number): number { return Math.round((f - 32) * 5 / 9); }
function cToF(c: number): number { return Math.round(c * 9 / 5 + 32); }

export const DeviceCurvePanel = memo(function DeviceCurvePanel({ connectionKey, deviceCurve, onApply, disabled, useCelsius }: Props) {
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem('switch2_curve_collapsed') !== '0';
  });
  const toggleCollapsed = () => setCollapsed(c => {
    const next = !c;
    try { localStorage.setItem('switch2_curve_collapsed', next ? '1' : '0'); } catch (_) {}
    return next;
  });

  const [points, setPoints] = useState<DeviceCurvePoint[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: DeviceCurvePoint[] = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 1) return parsed;
      }
    } catch (_) {}
    return DEFAULT_POINTS;
  });

  // Track whether the user has manually edited the curve this connection.
  // While false, keep syncing from device so we pick up both the AA (pts 1-3)
  // and the AB (pts 4-6) packets that arrive separately on connect.
  // Once the user edits a field or removes/adds a point, userEdited flips true
  // and device echoes no longer overwrite their work.
  const userEdited = useRef(false);
  const prevConnectionKey = useRef(connectionKey);
  if (connectionKey !== prevConnectionKey.current) {
    prevConnectionKey.current = connectionKey;
    userEdited.current = false;
  }
  useEffect(() => {
    if (!userEdited.current && deviceCurve && deviceCurve.length >= 1) {
      setPoints(deviceCurve);
    }
  }, [deviceCurve]);

  // Persist to localStorage on change
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(points)); } catch (_) {}
  }, [points]);

  const [rawTemps, setRawTemps] = useState<Record<number, string>>({});
  const [rawTimes, setRawTimes] = useState<Record<number, string>>({});

  const commitTemp = (i: number, val: string) => {
    const v = parseInt(val);
    userEdited.current = true;
    const asF = isNaN(v) ? undefined : (useCelsius ? cToF(v) : v);
    setPoints(pts => pts.map((p, idx) => idx === i ? { ...p, tempF: clampTemp(asF ?? p.tempF) } : p));
    setRawTemps(r => { const n = { ...r }; delete n[i]; return n; });
  };

  const commitTime = (i: number, val: string) => {
    const v = parseInt(val);
    userEdited.current = true;
    setPoints(pts => pts.map((p, idx) => idx === i ? { ...p, timeSecs: clampTime(isNaN(v) ? p.timeSecs : v) } : p));
    setRawTimes(r => { const n = { ...r }; delete n[i]; return n; });
  };

  const addPoint = () => {
    if (points.length >= 6) return;
    userEdited.current = true;
    const last = points[points.length - 1] ?? { tempF: 400, timeSecs: 15 };
    setPoints([...points, { ...last }]);
  };

  const removePoint = (i: number) => {
    if (points.length <= 1) return;
    userEdited.current = true;
    setPoints(pts => pts.filter((_, idx) => idx !== i));
  };

  // Compute violations between adjacent points (time is cumulative from start)
  // Rates are always computed in °F internally.
  const displayTemp = (f: number) => useCelsius ? fToC(f) : f;
  const tempMin = useCelsius ? fToC(250) : 250;
  const tempMax = useCelsius ? fToC(650) : 650;
  const unitLabel = useCelsius ? '°C' : '°F';
  const violations: TransitionViolation[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const dt = points[i + 1].timeSecs - points[i].timeSecs;
    if (dt <= 0) continue;
    const delta = points[i + 1].tempF - points[i].tempF;
    const rate = Math.abs(delta) / dt;
    if (delta > 0 && rate > MAX_RISE_RATE) {
      violations.push({ fromIdx: i, rate, dir: "rise", maxRate: MAX_RISE_RATE });
    } else if (delta < 0 && rate > MAX_FALL_RATE) {
      violations.push({ fromIdx: i, rate, dir: "fall", maxRate: MAX_FALL_RATE });
    }
  }
  const violatedRows = new Set(violations.flatMap(v => [v.fromIdx, v.fromIdx + 1]));

  const handleApply = () => {
    if (points.length < 1 || disabled) return;
    if (violations.length > 0) return; // blocked when rates are exceeded
    onApply(validateCurve(points));
  };

  return (
    <div className={`device-curve-panel${collapsed ? " device-curve-collapsed" : ""}`}>
      <button className="device-curve-header device-curve-toggle" onClick={toggleCollapsed}>
        <span className="device-curve-title">Custom Curve</span>
        <span className="device-curve-chevron">{collapsed ? "›" : "⌄"}</span>
      </button>

      {!collapsed && <div className="device-curve-table">
        <div className="device-curve-row device-curve-col-headers">
          <span className="dcr-idx">#</span>
          <span className="dcr-temp">Temp ({unitLabel})</span>
          <span className="dcr-time">Time (s)</span>
          <span className="dcr-rm"></span>
        </div>
        {points.map((pt, i) => (
          <div key={i}>
            <div className={`device-curve-row${violatedRows.has(i) ? " dcr-row-warn" : ""}`}>
              <span className="dcr-idx">{i + 1}</span>
              <input
                className="dcr-input dcr-temp"
                type="number"
                min={tempMin}
                max={tempMax}
                value={rawTemps[i] ?? displayTemp(pt.tempF)}
                disabled={disabled}
                onChange={e => setRawTemps(r => ({ ...r, [i]: e.target.value }))}
                onBlur={e => commitTemp(i, e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
              <input
                className="dcr-input dcr-time"
                type="number"
                min={0}
                max={90}
                value={rawTimes[i] ?? pt.timeSecs}
                disabled={disabled}
                onChange={e => setRawTimes(r => ({ ...r, [i]: e.target.value }))}
                onBlur={e => commitTime(i, e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
              <button
                className="dcr-rm-btn"
                onClick={() => removePoint(i)}
                disabled={disabled || points.length <= 1}
                title="Remove point"
              >×</button>
            </div>
            {i < points.length - 1 && (() => {
              const v = violations.find(x => x.fromIdx === i);
              const next = points[i + 1];
              const dt = next.timeSecs - pt.timeSecs;
              if (dt <= 0) return null;
              const delta = next.tempF - pt.tempF;
              const rate = Math.abs(delta) / dt;
              const dir = delta >= 0 ? "↑" : "↓";
              const ok = v == null;
              return (
                <div className={`dcr-rate-row${ok ? "" : " dcr-rate-warn"}`}>
                  {dir} {rate.toFixed(1)}°F/s
                  {!ok && <span className="dcr-rate-limit"> (max {v!.maxRate}°F/s)</span>}
                </div>
              );
            })()}
          </div>
        ))}
      </div>}

      {!collapsed && violations.length > 0 && (
        <div className="dcr-violation-msg">
          Transition too fast — reduce temp change or increase time(s) for highlighted rows.
        </div>
      )}

      {!collapsed && <div className="device-curve-actions">
        <button
          className="dcr-add-btn"
          onClick={addPoint}
          disabled={disabled || points.length >= 6}
        >
          + Add Point
        </button>
        <button
          className="dcr-apply-btn"
          onClick={handleApply}
          disabled={disabled || points.length < 1 || violations.length > 0}
          title={violations.length > 0 ? "Fix rate violations before applying" : undefined}
        >
          Apply to Device
        </button>
      </div>}
    </div>
  );
});
