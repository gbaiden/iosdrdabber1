import { Box, Button, Stack } from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import MoreTimeIcon from "@mui/icons-material/MoreTime";
import CleaningServicesIcon from "@mui/icons-material/CleaningServices";

interface Props {
  heating: boolean;
  onStartHeat: () => void;
  onStopHeat: () => void;
  onAddTime: () => void;
  onClean: () => void;
  disabled?: boolean;
}

export function ControlButtons({
  heating,
  onStartHeat,
  onStopHeat,
  onAddTime,
  onClean,
  disabled,
}: Props) {
  return (
    <Box sx={{ my: 3 }}>
      <Stack direction="row" spacing={2}>
        {!heating ? (
          <Button
            variant="contained"
            color="success"
            size="large"
            startIcon={<PlayArrowIcon />}
            onClick={onStartHeat}
            fullWidth
            disabled={disabled}
            sx={{ py: 2 }}
          >
            Start Heat
          </Button>
        ) : (
          <>
            <Button
              variant="contained"
              color="error"
              size="large"
              startIcon={<StopIcon />}
              onClick={onStopHeat}
              sx={{ py: 2, flex: 1 }}
            >
              Stop
            </Button>
            <Button
              variant="outlined"
              size="large"
              startIcon={<MoreTimeIcon />}
              onClick={onAddTime}
              sx={{ py: 2 }}
            >
              +10s
            </Button>
          </>
        )}
      </Stack>

      <Button
        variant="outlined"
        color="warning"
        startIcon={<CleaningServicesIcon />}
        onClick={onClean}
        fullWidth
        disabled={disabled}
        sx={{ mt: 2 }}
      >
        Cleaning Mode
      </Button>
    </Box>
  );
}
