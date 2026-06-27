import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
  Box,
  Alert,
  Chip,
} from "@mui/material";
import WarningIcon from "@mui/icons-material/Warning";
import LocalFireDepartmentIcon from "@mui/icons-material/LocalFireDepartment";
import type { SafetyError } from "../services/state-machine";

interface Props {
  alert: SafetyError | null;
  currentTemp: number;
  onEmergencyStop: () => void;
  onDismiss: () => void;
}

export function SafetyAlert({ alert, currentTemp, onEmergencyStop, onDismiss }: Props) {
  if (!alert) return null;

  const isCritical = alert.severity === "critical";
  const timestamp = new Date(alert.timestamp).toLocaleTimeString();

  return (
    <Dialog
      open={true}
      onClose={isCritical ? undefined : onDismiss}
      maxWidth="sm"
      fullWidth
      disableEscapeKeyDown={isCritical}
    >
      <DialogTitle
        sx={{
          bgcolor: isCritical ? "error.dark" : "warning.dark",
          color: "white",
          display: "flex",
          alignItems: "center",
          gap: 1,
        }}
      >
        <WarningIcon />
        {isCritical ? "CRITICAL SAFETY ALERT" : "Safety Warning"}
      </DialogTitle>

      <DialogContent sx={{ mt: 2 }}>
        {isCritical && (
          <Alert
            severity="error"
            icon={<LocalFireDepartmentIcon />}
            sx={{ mb: 2, fontSize: "1.1rem", fontWeight: 600 }}
          >
            DEVICE IS HEATING UNEXPECTEDLY
          </Alert>
        )}

        <Box sx={{ mb: 2 }}>
          <Typography variant="body1" sx={{ mb: 1 }}>
            {alert.message}
          </Typography>

          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mt: 2 }}>
            <Chip
              label={`Error: ${alert.code}`}
              color={isCritical ? "error" : "warning"}
              size="small"
            />
            <Chip label={`State: ${alert.currentState}`} size="small" />
            <Chip label={`Time: ${timestamp}`} size="small" />
          </Box>
        </Box>

        {isCritical && currentTemp > 0 && (
          <Box
            sx={{
              textAlign: "center",
              py: 3,
              bgcolor: "error.dark",
              borderRadius: 2,
              color: "white",
            }}
          >
            <Typography variant="h3" sx={{ fontWeight: 700 }}>
              {currentTemp}°F
            </Typography>
            <Typography variant="body2" sx={{ opacity: 0.9, mt: 1 }}>
              Current Device Temperature
            </Typography>
          </Box>
        )}

        {alert.context && (
          <Box sx={{ mt: 2, p: 2, bgcolor: "background.default", borderRadius: 1 }}>
            <Typography variant="caption" sx={{ fontFamily: "monospace" }}>
              {JSON.stringify(alert.context, null, 2)}
            </Typography>
          </Box>
        )}
      </DialogContent>

      <DialogActions sx={{ p: 2, gap: 1 }}>
        {isCritical ? (
          <>
            <Button
              onClick={onEmergencyStop}
              variant="contained"
              color="error"
              size="large"
              fullWidth
              sx={{
                py: 2,
                fontWeight: 700,
                fontSize: "1.2rem",
                animation: "pulse 1s infinite",
                "@keyframes pulse": {
                  "0%, 100%": { transform: "scale(1)" },
                  "50%": { transform: "scale(1.05)" },
                },
              }}
            >
              <LocalFireDepartmentIcon sx={{ mr: 1 }} />
              EMERGENCY STOP
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onDismiss} variant="outlined" fullWidth>
              Dismiss
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
