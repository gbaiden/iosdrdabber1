import { Box, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import TrendingUpIcon from "@mui/icons-material/TrendingUp";
import TrendingDownIcon from "@mui/icons-material/TrendingDown";
import HorizontalRuleIcon from "@mui/icons-material/HorizontalRule";
import { HEAT_MODE_NAMES } from "../services";

interface Props {
  mode: number;
  onSelect: (mode: number) => void;
  disabled?: boolean;
}

const modeIcons: Record<number, React.ReactNode> = {
  0xa1: <HorizontalRuleIcon />,
  0xb1: <TrendingUpIcon />,
  0xc1: <TrendingDownIcon />,
};

export function HeatModeSelector({ mode, onSelect, disabled }: Props) {
  return (
    <Box sx={{ my: 3 }}>
      <Typography variant="subtitle2" sx={{ mb: 1, color: "text.secondary" }}>
        Heat Mode
      </Typography>
      <ToggleButtonGroup
        value={mode}
        exclusive
        onChange={(_, value) => value && onSelect(value)}
        fullWidth
        disabled={disabled}
      >
        {Object.entries(HEAT_MODE_NAMES).map(([key, name]) => {
          const modeKey = parseInt(key);
          return (
            <ToggleButton
              key={key}
              value={modeKey}
              sx={{
                gap: 1,
                "&.Mui-selected": {
                  backgroundColor: "secondary.main",
                  color: "white",
                  "&:hover": {
                    backgroundColor: "secondary.dark",
                  },
                },
              }}
            >
              {modeIcons[modeKey]}
              {name}
            </ToggleButton>
          );
        })}
      </ToggleButtonGroup>
    </Box>
  );
}
