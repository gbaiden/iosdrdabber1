import { useState, useEffect, useRef } from "react";
import {
  Box,
  Slider,
  Typography,
  IconButton,
  Stack,
  Chip,
} from "@mui/material";
import RemoveIcon from "@mui/icons-material/Remove";
import AddIcon from "@mui/icons-material/Add";
import SyncIcon from "@mui/icons-material/Sync";

interface Props {
  value: number;
  onChange: (temp: number) => Promise<void>;
  disabled?: boolean;
}

export function TemperatureSlider({ value, onChange, disabled }: Props) {
  const [localValue, setLocalValue] = useState(value);
  const [isPending, setIsPending] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync local value with device when not actively changing
  useEffect(() => {
    if (!isDragging && !isPending) {
      setLocalValue(value);
    }
  }, [value, isDragging, isPending]);

  const sendTemperature = async (temp: number) => {
    setIsPending(true);
    try {
      await onChange(temp);
    } catch (error) {
      // Revert on failure
      setLocalValue(value);
    } finally {
      setIsPending(false);
    }
  };

  const handleChange = (_: Event, newValue: number | number[]) => {
    const temp = newValue as number;
    setLocalValue(temp);
    setIsDragging(true);

    // Clear previous debounce
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    // Debounce the actual command
    debounceRef.current = setTimeout(() => {
      setIsDragging(false);
      sendTemperature(temp);
    }, 300);
  };

  const handleChangeCommitted = () => {
    setIsDragging(false);
  };

  const handleButtonClick = (delta: number) => {
    const newTemp = Math.max(250, Math.min(600, localValue + delta));
    setLocalValue(newTemp);

    // Clear any pending debounce
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    sendTemperature(newTemp);
  };

  return (
    <Box sx={{ my: 3 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography variant="subtitle2" sx={{ color: "text.secondary" }}>
          Temperature
        </Typography>
        {isPending && (
          <Chip
            label="Syncing..."
            size="small"
            color="warning"
            icon={<SyncIcon sx={{ fontSize: 14, animation: "spin 1s linear infinite", "@keyframes spin": { "100%": { transform: "rotate(360deg)" } } }} />}
            sx={{ height: 24 }}
          />
        )}
      </Stack>

      <Stack direction="row" alignItems="center" spacing={2} sx={{ mt: 1 }}>
        <IconButton
          onClick={() => handleButtonClick(-10)}
          disabled={disabled || localValue <= 250 || isPending}
          size="small"
        >
          <RemoveIcon />
        </IconButton>

        <Slider
          value={localValue}
          onChange={handleChange}
          onChangeCommitted={handleChangeCommitted}
          min={250}
          max={600}
          step={5}
          disabled={disabled}
          valueLabelDisplay="auto"
          valueLabelFormat={(v) => `${v}°F`}
          sx={{
            flex: 1,
            "& .MuiSlider-thumb": {
              transition: "box-shadow 0.2s",
              boxShadow: isPending
                ? "0 0 8px 2px rgba(255, 152, 0, 0.5)"
                : undefined,
            },
          }}
        />

        <IconButton
          onClick={() => handleButtonClick(10)}
          disabled={disabled || localValue >= 600 || isPending}
          size="small"
        >
          <AddIcon />
        </IconButton>
      </Stack>

      <Stack direction="row" justifyContent="space-between" sx={{ mt: 0.5 }}>
        <Typography variant="caption" color="text.secondary">
          250°F
        </Typography>
        <Typography variant="caption" color="text.secondary">
          600°F
        </Typography>
      </Stack>
    </Box>
  );
}
