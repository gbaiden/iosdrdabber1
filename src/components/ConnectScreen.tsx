import { Box, Button, Typography, CircularProgress, Alert } from "@mui/material";
import BluetoothSearchingIcon from "@mui/icons-material/BluetoothSearching";
import BluetoothDisabledIcon from "@mui/icons-material/BluetoothDisabled";

interface Props {
  connecting: boolean;
  onConnect: () => void;
  isSupported: boolean;
  error: string | null;
  onClearError: () => void;
}

export function ConnectScreen({
  connecting,
  onConnect,
  isSupported,
  error,
  onClearError,
}: Props) {
  if (!isSupported) {
    return (
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "60vh",
          textAlign: "center",
          gap: 3,
        }}
      >
        <BluetoothDisabledIcon sx={{ fontSize: 80, color: "error.main" }} />

        <Typography variant="h5" fontWeight={600}>
          Bluetooth Not Supported
        </Typography>

        <Typography color="text.secondary" sx={{ maxWidth: 300 }}>
          Your browser doesn't support Web Bluetooth. Try using Chrome, Edge, or
          Opera on a desktop or Android device.
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "60vh",
        textAlign: "center",
        gap: 3,
      }}
    >
      <BluetoothSearchingIcon sx={{ fontSize: 80, color: "primary.main" }} />

      <Typography variant="h5" fontWeight={600}>
        Connect to Switch 2
      </Typography>

      <Typography color="text.secondary" sx={{ maxWidth: 300 }}>
        Make sure your device is powered on and not connected to another app.
      </Typography>

      {error && (
        <Alert severity="error" onClose={onClearError} sx={{ maxWidth: 350 }}>
          {error}
        </Alert>
      )}

      <Button
        variant="contained"
        size="large"
        onClick={onConnect}
        disabled={false}
        sx={{ px: 6, py: 1.5 }}
      >
        {connecting ? (
          <>
            <CircularProgress size={20} sx={{ mr: 1 }} color="inherit" />
            Connecting...
          </>
        ) : (
          "Connect"
        )}
      </Button>
    </Box>
  );
}
