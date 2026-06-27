import { Chip, Stack } from "@mui/material";
import BluetoothConnectedIcon from "@mui/icons-material/BluetoothConnected";
import BluetoothDisabledIcon from "@mui/icons-material/BluetoothDisabled";
import BatteryFullIcon from "@mui/icons-material/BatteryFull";
import Battery20Icon from "@mui/icons-material/Battery20";

interface Props {
  connected: boolean;
  battery: number;
}

export function StatusBar({ connected, battery }: Props) {
  return (
    <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
      <Chip
        icon={connected ? <BluetoothConnectedIcon /> : <BluetoothDisabledIcon />}
        label={connected ? "Connected" : "Disconnected"}
        color={connected ? "success" : "default"}
        variant={connected ? "filled" : "outlined"}
        size="small"
      />
      {connected && (
        <Chip
          icon={battery > 20 ? <BatteryFullIcon /> : <Battery20Icon />}
          label={`${battery}%`}
          color={battery > 20 ? "default" : "error"}
          variant="outlined"
          size="small"
        />
      )}
    </Stack>
  );
}
