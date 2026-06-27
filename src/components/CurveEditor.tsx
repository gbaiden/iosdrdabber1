import { useState, useEffect, useRef, useCallback } from "react";
import {
  Typography,
  Button,
  IconButton,
  Stack,
  Slider,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Paper,
  Box,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import AddIcon from "@mui/icons-material/Add";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import CloseIcon from "@mui/icons-material/Close";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import {
  curveEngine,
  type CurvePoint,
  type TemperatureCurve,
  type CurveExecutionState,
} from "../services/curve-engine";

const STORAGE_KEY = "switch2_custom_curve";
const MIN_TOTAL_HOLD = 10; // Device enforces minimum 10s total hold time
const INITIAL_HEAT_TIME = 20; // Estimated seconds to heat from cold to first temp
const TRANSITION_HEAT_TIME = 8; // Estimated seconds to transition between temps
const ESTIMATED_HEAT_TIME = 8; // Estimated heat time between curve points

// Each point's `time` is the HOLD TIME at that temperature (not absolute time)
const defaultPoints: CurvePoint[] = [
  { time: 2, temperature: 300 },
  { time: 2, temperature: 350 },
  { time: 2, temperature: 400 },
  { time: 3, temperature: 425 },
  { time: 3, temperature: 450 },
  { time: 2, temperature: 400 },
  { time: 2, temperature: 300 },
];

// Calculate total hold time (sum of all point hold times)
const getTotalHoldTime = (pts: CurvePoint[]): number => {
  return pts.reduce((sum, p) => sum + p.time, 0);
};

// Calculate total estimated time (heat times + hold times)
const getTotalEstimatedTime = (pts: CurvePoint[]): number => {
  if (pts.length === 0) return 0;
  // First point: initial heat + hold, subsequent points: transition heat + hold
  const heatTime = INITIAL_HEAT_TIME + (pts.length - 1) * TRANSITION_HEAT_TIME;
  return heatTime + getTotalHoldTime(pts);
};

// Ensure total hold time meets minimum by adjusting the last point
const ensureMinDuration = (pts: CurvePoint[]): CurvePoint[] => {
  if (pts.length === 0) return pts;
  const total = getTotalHoldTime(pts);
  if (total >= MIN_TOTAL_HOLD) return pts;

  // Increase last point's hold time to meet minimum
  const deficit = MIN_TOTAL_HOLD - total;
  return pts.map((p, i) =>
    i === pts.length - 1 ? { ...p, time: p.time + deficit } : p
  );
};

interface Props {
  disabled?: boolean;
}

export function CurveEditor({ disabled }: Props) {
  const [points, setPoints] = useState<CurvePoint[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return ensureMinDuration(parsed);
        }
      }
    } catch (e) {
      console.error("Failed to load curve from localStorage:", e);
    }
    return defaultPoints;
  });

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [curveState, setCurveState] = useState<CurveExecutionState>(
    curveEngine.getState()
  );
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Chart dimensions (must match renderCurve)
  const chartHeight = 140;
  const chartPadding = 12;

  // Save to localStorage when points change
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(points));
    } catch (e) {
      console.error("Failed to save curve to localStorage:", e);
    }
  }, [points]);

  useEffect(() => {
    curveEngine.setStateCallback(setCurveState);
  }, []);

  const totalDuration = getTotalHoldTime(points);
  const selectedPoint = points[selectedIndex] || points[0];

  const addPoint = () => {
    if (points.length === 0) {
      setPoints([{ time: 3, temperature: 400 }]);
      setSelectedIndex(0);
      return;
    }

    const lastPoint = points[points.length - 1];
    // New point copies the hold time and temperature from the last point
    const newPoint = {
      time: lastPoint.time,
      temperature: lastPoint.temperature,
    };
    setPoints([...points, newPoint]);
    setSelectedIndex(points.length); // Select the new point
  };

  const removePoint = (index: number) => {
    if (points.length > 1) {
      const newPoints = points.filter((_, i) => i !== index);
      setPoints(newPoints);
      // Adjust selection if needed
      if (selectedIndex >= newPoints.length) {
        setSelectedIndex(Math.max(0, newPoints.length - 1));
      } else if (selectedIndex > index) {
        setSelectedIndex(selectedIndex - 1);
      }
    }
  };

  const updateSelectedTime = (value: number) => {
    const newPoints = [...points];
    newPoints[selectedIndex] = { ...newPoints[selectedIndex], time: value };

    // Enforce minimum total hold time
    const newTotal = getTotalHoldTime(newPoints);
    if (newTotal < MIN_TOTAL_HOLD) {
      // Don't allow reducing below minimum
      const minForThisPoint = Math.max(0, value - (newTotal - MIN_TOTAL_HOLD));
      newPoints[selectedIndex].time = Math.max(minForThisPoint, value);
      // If still below minimum, just use what we have
      if (getTotalHoldTime(newPoints) < MIN_TOTAL_HOLD) {
        return; // Don't apply this change
      }
    }

    setPoints(newPoints);
  };

  const updateSelectedTemp = (value: number) => {
    const newPoints = [...points];
    const clamped = Math.max(250, Math.min(600, value));
    newPoints[selectedIndex] = { ...newPoints[selectedIndex], temperature: clamped };
    setPoints(newPoints);
  };

  const handleStart = async () => {
    if (points.length < 2) {
      return;
    }

    // Clamp temperatures to device limits (250-600) and hold times to valid range
    const clampedPoints = points.map((p) => ({
      time: Math.max(1, p.time), // At least 1s hold per point
      temperature: Math.max(250, Math.min(600, p.temperature)),
    }));

    // Device enforces minimum total hold time
    const duration = getTotalHoldTime(clampedPoints);
    if (duration < MIN_TOTAL_HOLD) {
      return;
    }

    const curve: TemperatureCurve = {
      id: crypto.randomUUID(),
      name: "Custom Curve",
      points: clampedPoints,
    };
    await curveEngine.startCurve(curve);
  };

  const handleStop = async () => {
    await curveEngine.stopCurve();
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(points, null, 2));
    } catch (e) {
      console.error("Failed to copy:", e);
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Validate and clamp values
        const validPoints = parsed.map((p: any) => ({
          time: typeof p.time === "number" ? Math.max(0, p.time) : 0,
          temperature: typeof p.temperature === "number"
            ? Math.max(250, Math.min(600, p.temperature))
            : 400,
        }));
        setPoints(ensureMinDuration(validPoints));
        setSelectedIndex(0);
      }
    } catch (e) {
      console.error("Failed to paste:", e);
    }
  };

  const handleReset = () => {
    setPoints([...defaultPoints]);
    setSelectedIndex(0);
  };

  // Custom Y scale: logarithmic below 300, linear above
  const scaleY = (temp: number, height: number, padding: number): number => {
    const minTemp = 60;
    const breakpoint = 300;
    const maxTemp = 600;
    const usableHeight = height - 2 * padding;
    const lowerRegionHeight = usableHeight * 0.2;
    const upperRegionHeight = usableHeight * 0.8;

    if (temp <= breakpoint) {
      const logMin = Math.log(minTemp);
      const logMax = Math.log(breakpoint);
      const logTemp = Math.log(Math.max(minTemp, temp));
      const normalized = (logTemp - logMin) / (logMax - logMin);
      return height - padding - normalized * lowerRegionHeight;
    } else {
      const normalized = (temp - breakpoint) / (maxTemp - breakpoint);
      return height - padding - lowerRegionHeight - normalized * upperRegionHeight;
    }
  };

  // Inverse Y scale: convert pixel position back to temperature
  const inverseScaleY = (y: number): number => {
    const minTemp = 60;
    const breakpoint = 300;
    const maxTemp = 600;
    const usableHeight = chartHeight - 2 * chartPadding;
    const lowerRegionHeight = usableHeight * 0.2;
    const upperRegionHeight = usableHeight * 0.8;

    const yFromBottom = chartHeight - chartPadding - y;

    if (yFromBottom <= lowerRegionHeight) {
      // In logarithmic region (below 300)
      const normalized = yFromBottom / lowerRegionHeight;
      const logMin = Math.log(minTemp);
      const logMax = Math.log(breakpoint);
      const logTemp = logMin + normalized * (logMax - logMin);
      return Math.exp(logTemp);
    } else {
      // In linear region (above 300)
      const normalized = (yFromBottom - lowerRegionHeight) / upperRegionHeight;
      return breakpoint + normalized * (maxTemp - breakpoint);
    }
  };

  // Handle drag start
  const handleMouseDown = (index: number) => (e: React.MouseEvent) => {
    if (curveState.isRunning) return;
    e.preventDefault();
    setDraggingIndex(index);
    setSelectedIndex(index);
  };

  // Handle drag move - change temperature (vertical) and hold time (horizontal)
  const handleMouseMove = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    if (draggingIndex === null || !svgRef.current) return;

    const rect = svgRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const width = 240;
    const padding = 12;

    // Calculate new temperature from Y position
    const newTemp = Math.max(250, Math.min(600,
      Math.round(inverseScaleY(y) / 5) * 5
    ));

    // Calculate hold time from horizontal drag
    // Dots are at the END of their hold period, so dragging directly sets hold end time
    const estimatedTotalTime = getTotalEstimatedTime(points);
    const historyMaxTime = curveState.tempHistory.length > 0
      ? Math.max(...curveState.tempHistory.map((r) => r.time))
      : 0;
    const maxTime = Math.max(estimatedTotalTime, historyMaxTime, 30);

    // Convert x position to time
    const xTime = ((x - padding) / (width - 2 * padding)) * maxTime;

    // Calculate the time at which this point's hold STARTS
    let holdStartTime = 0;
    for (let i = 0; i < draggingIndex; i++) {
      holdStartTime += ESTIMATED_HEAT_TIME + points[i].time;
    }
    // Add heat time for this point (first point also has heat time before hold starts)
    holdStartTime += ESTIMATED_HEAT_TIME;

    // Hold time = drag position - hold start time
    let newHoldTime = Math.max(1, Math.round(xTime - holdStartTime));
    newHoldTime = Math.min(30, newHoldTime); // Cap at 30s per point

    const newPoints = [...points];
    newPoints[draggingIndex] = { time: newHoldTime, temperature: newTemp };

    // Enforce minimum total hold time
    const newTotal = getTotalHoldTime(newPoints);
    if (newTotal < MIN_TOTAL_HOLD) {
      // Don't reduce hold time below what would violate minimum
      newPoints[draggingIndex].time = points[draggingIndex].time;
    }

    setPoints(newPoints);
  }, [draggingIndex, points, curveState.tempHistory]);

  // Handle drag end
  const handleMouseUp = useCallback(() => {
    setDraggingIndex(null);
  }, []);

  // Handle mouse leave
  const handleMouseLeave = useCallback(() => {
    if (draggingIndex !== null) {
      setDraggingIndex(null);
    }
  }, [draggingIndex]);

  const renderCurve = () => {
    if (points.length < 1) return null;

    const width = 240;
    const height = 140;
    const padding = 12;

    // Calculate total estimated time for the target curve
    const estimatedTotalTime = getTotalEstimatedTime(points);
    const historyMaxTime = curveState.tempHistory.length > 0
      ? Math.max(...curveState.tempHistory.map((r) => r.time))
      : 0;
    const maxTime = Math.max(estimatedTotalTime, historyMaxTime, 30);

    const scaleX = (t: number) =>
      padding + (t / maxTime) * (width - 2 * padding);

    // Build target curve path with estimated heat times
    // For each point: heat for ~3s, then hold for point.time seconds
    let targetPath = "";
    const pointPositions: { x: number; y: number }[] = [];
    let time = 0;

    points.forEach((p, i) => {
      const heatTime = i === 0 ? 20 : 8; // First point takes longer from cold
      const reachTime = time + heatTime;
      const holdEndTime = reachTime + p.time;
      const px = scaleX(reachTime);
      const py = scaleY(p.temperature, height, padding);
      const holdEndX = scaleX(holdEndTime);

      if (i === 0) {
        // Start from bottom-left, go up to first temp
        targetPath = `M ${scaleX(0)} ${scaleY(60, height, padding)} L ${px} ${py} L ${holdEndX} ${py}`;
      } else {
        // Connect to next temp point, then hold
        targetPath += ` L ${px} ${py} L ${holdEndX} ${py}`;
      }

      // Place dot exactly at the corner (where temp is reached)
      pointPositions.push({ x: px, y: py });
      time = holdEndTime;
    });

    // Actual temperature history
    const tempHistory = curveState.tempHistory;
    const actualPathData = tempHistory.length >= 2
      ? tempHistory
          .map((r, i) => `${i === 0 ? "M" : "L"} ${scaleX(r.time)} ${scaleY(r.temperature, height, padding)}`)
          .join(" ")
      : null;

    const progressX = curveState.isRunning
      ? scaleX(curveState.elapsedTime)
      : null;

    const breakpointY = scaleY(300, height, padding);

    return (
      <svg
        ref={svgRef}
        width={width}
        height={height}
        style={{ display: "block", cursor: draggingIndex !== null ? "grabbing" : "default" }}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
      >
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="#444" strokeWidth={1} />
        <line x1={padding} y1={padding} x2={padding} y2={height - padding} stroke="#444" strokeWidth={1} />
        <line x1={padding} y1={breakpointY} x2={width - padding} y2={breakpointY} stroke="#333" strokeWidth={1} strokeDasharray="2,2" />

        {targetPath && (
          <path d={targetPath} fill="none" stroke="#7c4dff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        )}

        {actualPathData && (
          <path d={actualPathData} fill="none" stroke="#ff9100" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" opacity={0.9} />
        )}

        {pointPositions.map((pos, i) => (
          <circle
            key={i}
            cx={pos.x}
            cy={pos.y}
            r={i === selectedIndex ? 7 : 5}
            fill={i === selectedIndex ? "#ff9100" : "#b388ff"}
            stroke="#fff"
            strokeWidth={1.5}
            style={{ cursor: curveState.isRunning ? "default" : "grab" }}
            onMouseDown={handleMouseDown(i)}
          />
        ))}

        {progressX !== null && (
          <line x1={progressX} y1={padding} x2={progressX} y2={height - padding} stroke="#4caf50" strokeWidth={2} strokeDasharray="4,2" />
        )}

        <text x={padding} y={height - 2} fontSize={9} fill="#888">0s</text>
        <text x={width - padding - 20} y={height - 2} fontSize={9} fill="#888">{Math.round(maxTime)}s</text>
        <text x={2} y={padding + 4} fontSize={9} fill="#888">600°</text>
        <text x={2} y={breakpointY + 3} fontSize={9} fill="#666">300°</text>
        <text x={2} y={height - padding} fontSize={9} fill="#888">60°</text>
      </svg>
    );
  };

  return (
    <Accordion defaultExpanded sx={{ my: 1 }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack direction="row" alignItems="center" spacing={2} sx={{ width: "100%" }}>
          <Typography>Custom Curve</Typography>
          {curveState.isRunning && (
            <Typography variant="caption" color={curveState.waitingForTemp ? "info.main" : "warning.main"}>
              {curveState.waitingForTemp
                ? `Heating to ${curveState.currentTemp}°F...`
                : `Holding ${curveState.timeRemaining}s @ ${curveState.currentTemp}°F`}
              {" "}({curveState.currentPointIndex + 1}/{curveState.totalPoints})
            </Typography>
          )}
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Stack direction="row" spacing={2}>
          {/* Chart and legend */}
          <Paper sx={{ p: 1, bgcolor: "background.default", flex: 1 }}>
            <Stack alignItems="center">
              {renderCurve()}
              <Stack direction="row" spacing={2} sx={{ mt: 1 }}>
                <Stack direction="row" alignItems="center" spacing={0.5}>
                  <Box sx={{ width: 12, height: 3, bgcolor: "#7c4dff", borderRadius: 1 }} />
                  <Typography variant="caption" color="text.secondary">Target</Typography>
                </Stack>
                <Stack direction="row" alignItems="center" spacing={0.5}>
                  <Box sx={{ width: 12, height: 3, bgcolor: "#ff9100", borderRadius: 1 }} />
                  <Typography variant="caption" color="text.secondary">Actual</Typography>
                </Stack>
                {curveState.tempHistory.length > 0 && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ cursor: "pointer", textDecoration: "underline" }}
                    onClick={() => curveEngine.clearHistory()}
                  >
                    Clear
                  </Typography>
                )}
              </Stack>
            </Stack>
          </Paper>

          {/* Vertical sliders for selected point */}
          <Paper sx={{ p: 1, bgcolor: "background.default", minWidth: 100 }}>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", textAlign: "center", mb: 1 }}>
              Point {selectedIndex + 1}
            </Typography>
            <Stack direction="row" spacing={2} sx={{ height: 120 }} justifyContent="center">
              <Stack alignItems="center">
                <Slider
                  orientation="vertical"
                  value={selectedPoint?.time || 0}
                  onChange={(_, v) => updateSelectedTime(v as number)}
                  min={0}
                  max={30}
                  step={1}
                  disabled={curveState.isRunning}
                  sx={{ height: 90 }}
                />
                <Typography variant="caption" color="text.secondary">
                  {selectedPoint?.time || 0}s
                </Typography>
              </Stack>
              <Stack alignItems="center">
                <Slider
                  orientation="vertical"
                  value={selectedPoint?.temperature || 400}
                  onChange={(_, v) => updateSelectedTemp(v as number)}
                  min={250}
                  max={600}
                  step={5}
                  disabled={curveState.isRunning}
                  sx={{ height: 90 }}
                />
                <Typography variant="caption" color="text.secondary">
                  {selectedPoint?.temperature || 400}°
                </Typography>
              </Stack>
            </Stack>
          </Paper>
        </Stack>

        {/* Controls */}
        <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
          <Button
            onClick={addPoint}
            disabled={curveState.isRunning}
            startIcon={<AddIcon />}
            variant="outlined"
            size="small"
          >
            Add
          </Button>

          <IconButton
            onClick={() => removePoint(selectedIndex)}
            disabled={curveState.isRunning || points.length <= 1}
            size="small"
            title="Delete selected point"
          >
            <CloseIcon fontSize="small" />
          </IconButton>
          <IconButton onClick={handleCopy} size="small" title="Copy as JSON">
            <ContentCopyIcon fontSize="small" />
          </IconButton>
          <IconButton onClick={handlePaste} disabled={curveState.isRunning} size="small" title="Paste JSON">
            <ContentPasteIcon fontSize="small" />
          </IconButton>
          <IconButton onClick={handleReset} disabled={curveState.isRunning} size="small" title="Reset to defaults">
            <RestartAltIcon fontSize="small" />
          </IconButton>

          <Box sx={{ flex: 1 }} />

          {curveState.isRunning ? (
            <Button onClick={handleStop} variant="contained" color="error" startIcon={<StopIcon />}>
              Stop
            </Button>
          ) : (
            <Button
              onClick={handleStart}
              disabled={disabled || points.length < 2 || totalDuration < MIN_TOTAL_HOLD}
              variant="contained"
              color="success"
              startIcon={<PlayArrowIcon />}
            >
              Run (~{getTotalEstimatedTime(points)}s)
            </Button>
          )}
        </Stack>

        {curveState.error && (
          <Typography color="error" variant="caption" sx={{ mt: 1 }}>
            {curveState.error}
          </Typography>
        )}
      </AccordionDetails>
    </Accordion>
  );
}
