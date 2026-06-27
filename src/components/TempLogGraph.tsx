import { useState, useEffect, useRef } from "react";
import {
  Typography,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Paper,
  Stack,
  Button,
  ToggleButton,
  ToggleButtonGroup,
  Box,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import DeleteIcon from "@mui/icons-material/Delete";
import { bluetoothService, type TempLogEntry } from "../services";

type TimeRange = "5m" | "15m" | "30m" | "1h" | "all";

const TIME_RANGES: Record<TimeRange, number> = {
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "all": Infinity,
};

export function TempLogGraph() {
  const [tempLog, setTempLog] = useState<TempLogEntry[]>([]);
  const [timeRange, setTimeRange] = useState<TimeRange>("5m");
  const svgRef = useRef<SVGSVGElement>(null);

  // Update temp log periodically
  useEffect(() => {
    const updateLog = () => {
      setTempLog([...bluetoothService.getTempLog()]);
    };

    updateLog();
    const interval = setInterval(updateLog, 1000);
    return () => clearInterval(interval);
  }, []);

  const handleClear = () => {
    bluetoothService.clearTempLog();
    setTempLog([]);
  };

  const handleTimeRangeChange = (
    _: React.MouseEvent<HTMLElement>,
    newRange: TimeRange | null
  ) => {
    if (newRange) {
      setTimeRange(newRange);
    }
  };

  // Filter data based on time range
  const now = Date.now();
  const rangeMs = TIME_RANGES[timeRange];
  const filteredLog = tempLog.filter(
    (entry) =>
      entry.temperature > 0 && // Skip session markers
      (rangeMs === Infinity || now - entry.timestamp < rangeMs)
  );

  const renderGraph = () => {
    if (filteredLog.length < 2) {
      return (
        <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
          No temperature data yet. Connect to device to start logging.
        </Typography>
      );
    }

    const width = 400;
    const height = 160;
    const padding = { top: 10, right: 10, bottom: 25, left: 35 };

    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    // Find data bounds
    const minTime = filteredLog[0].timestamp;
    const maxTime = filteredLog[filteredLog.length - 1].timestamp;
    const timeSpan = Math.max(maxTime - minTime, 1000); // At least 1s

    const temps = filteredLog.map((e) => e.temperature);
    const minTemp = Math.min(...temps, 60);
    const maxTemp = Math.max(...temps, 300);
    const tempRange = Math.max(maxTemp - minTemp, 50); // At least 50 degree range

    const scaleX = (t: number) =>
      padding.left + ((t - minTime) / timeSpan) * chartWidth;
    const scaleY = (temp: number) =>
      padding.top + chartHeight - ((temp - minTemp) / tempRange) * chartHeight;

    // Build path for temperature line
    let tempPath = "";
    filteredLog.forEach((entry, i) => {
      const x = scaleX(entry.timestamp);
      const y = scaleY(entry.temperature);
      tempPath += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
    });

    // Build path for target temp line
    let targetPath = "";
    filteredLog.forEach((entry) => {
      if (entry.targetTemp > 0) {
        const x = scaleX(entry.timestamp);
        const y = scaleY(entry.targetTemp);
        targetPath += targetPath === "" ? `M ${x} ${y}` : ` L ${x} ${y}`;
      }
    });

    // Find heating regions
    const heatingRegions: { start: number; end: number }[] = [];
    let heatingStart: number | null = null;
    filteredLog.forEach((entry) => {
      if (entry.heating && heatingStart === null) {
        heatingStart = entry.timestamp;
      } else if (!entry.heating && heatingStart !== null) {
        heatingRegions.push({ start: heatingStart, end: entry.timestamp });
        heatingStart = null;
      }
    });
    if (heatingStart !== null) {
      heatingRegions.push({ start: heatingStart, end: maxTime });
    }

    // Format time axis labels
    const formatTime = (ms: number) => {
      const elapsed = Math.floor((ms - minTime) / 1000);
      const mins = Math.floor(elapsed / 60);
      const secs = elapsed % 60;
      return mins > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : `${secs}s`;
    };

    // Y-axis labels
    const yLabels = [minTemp, minTemp + tempRange / 2, maxTemp].map((t) =>
      Math.round(t)
    );

    return (
      <svg ref={svgRef} width={width} height={height} style={{ display: "block" }}>
        {/* Heating regions (background) */}
        {heatingRegions.map((region, i) => (
          <rect
            key={i}
            x={scaleX(region.start)}
            y={padding.top}
            width={scaleX(region.end) - scaleX(region.start)}
            height={chartHeight}
            fill="#ff5722"
            opacity={0.15}
          />
        ))}

        {/* Grid lines */}
        {yLabels.map((temp) => (
          <line
            key={temp}
            x1={padding.left}
            y1={scaleY(temp)}
            x2={width - padding.right}
            y2={scaleY(temp)}
            stroke="#333"
            strokeWidth={1}
            strokeDasharray="2,2"
          />
        ))}

        {/* Axes */}
        <line
          x1={padding.left}
          y1={height - padding.bottom}
          x2={width - padding.right}
          y2={height - padding.bottom}
          stroke="#666"
          strokeWidth={1}
        />
        <line
          x1={padding.left}
          y1={padding.top}
          x2={padding.left}
          y2={height - padding.bottom}
          stroke="#666"
          strokeWidth={1}
        />

        {/* Target temp line */}
        {targetPath && (
          <path
            d={targetPath}
            fill="none"
            stroke="#7c4dff"
            strokeWidth={1.5}
            strokeDasharray="4,2"
            opacity={0.7}
          />
        )}

        {/* Actual temp line */}
        <path
          d={tempPath}
          fill="none"
          stroke="#ff9100"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Y-axis labels */}
        {yLabels.map((temp) => (
          <text
            key={temp}
            x={padding.left - 5}
            y={scaleY(temp) + 4}
            fontSize={10}
            fill="#888"
            textAnchor="end"
          >
            {temp}°
          </text>
        ))}

        {/* X-axis labels */}
        <text
          x={padding.left}
          y={height - 5}
          fontSize={10}
          fill="#888"
        >
          {formatTime(minTime)}
        </text>
        <text
          x={width - padding.right}
          y={height - 5}
          fontSize={10}
          fill="#888"
          textAnchor="end"
        >
          {formatTime(maxTime)}
        </text>
      </svg>
    );
  };

  const totalEntries = tempLog.filter((e) => e.temperature > 0).length;
  const duration = tempLog.length > 1
    ? Math.round((tempLog[tempLog.length - 1].timestamp - tempLog[0].timestamp) / 1000 / 60)
    : 0;

  return (
    <Accordion sx={{ my: 1 }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack direction="row" alignItems="center" spacing={2}>
          <Typography>Temperature Log</Typography>
          <Typography variant="caption" color="text.secondary">
            {totalEntries} readings
            {duration > 0 && ` over ${duration} min`}
          </Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={1}>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <ToggleButtonGroup
              value={timeRange}
              exclusive
              onChange={handleTimeRangeChange}
              size="small"
            >
              <ToggleButton value="5m">5m</ToggleButton>
              <ToggleButton value="15m">15m</ToggleButton>
              <ToggleButton value="30m">30m</ToggleButton>
              <ToggleButton value="1h">1h</ToggleButton>
              <ToggleButton value="all">All</ToggleButton>
            </ToggleButtonGroup>

            <Button
              size="small"
              startIcon={<DeleteIcon />}
              onClick={handleClear}
              color="error"
              disabled={tempLog.length === 0}
            >
              Clear
            </Button>
          </Stack>

          <Paper sx={{ p: 1, bgcolor: "background.default" }}>
            {renderGraph()}
          </Paper>

          <Stack direction="row" spacing={2} justifyContent="center">
            <Stack direction="row" alignItems="center" spacing={0.5}>
              <Box sx={{ width: 12, height: 3, bgcolor: "#ff9100", borderRadius: 1 }} />
              <Typography variant="caption" color="text.secondary">Actual</Typography>
            </Stack>
            <Stack direction="row" alignItems="center" spacing={0.5}>
              <Box sx={{ width: 12, height: 3, bgcolor: "#7c4dff", borderRadius: 1, opacity: 0.7 }} />
              <Typography variant="caption" color="text.secondary">Target</Typography>
            </Stack>
            <Stack direction="row" alignItems="center" spacing={0.5}>
              <Box sx={{ width: 12, height: 8, bgcolor: "#ff5722", borderRadius: 1, opacity: 0.3 }} />
              <Typography variant="caption" color="text.secondary">Heating</Typography>
            </Stack>
          </Stack>
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}
