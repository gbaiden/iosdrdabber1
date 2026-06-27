import { Box, Typography } from "@mui/material";
import LocalFireDepartmentIcon from "@mui/icons-material/LocalFireDepartment";

interface Props {
  temperature: number;
  targetTemp: number;
  heating: boolean;
  countdown: number;
}

export function TemperatureDisplay({
  temperature,
  targetTemp,
  heating,
  countdown,
}: Props) {
  return (
    <Box
      sx={{
        textAlign: "center",
        py: 4,
        background: heating
          ? "linear-gradient(135deg, #ff6b35 0%, #f7931e 100%)"
          : "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
        borderRadius: 3,
        color: "white",
        position: "relative",
        overflow: "hidden",
      }}
    >
      {heating && (
        <LocalFireDepartmentIcon
          sx={{
            position: "absolute",
            top: 10,
            right: 10,
            fontSize: 40,
            opacity: 0.8,
            animation: "pulse 1s infinite",
            "@keyframes pulse": {
              "0%, 100%": { transform: "scale(1)" },
              "50%": { transform: "scale(1.1)" },
            },
          }}
        />
      )}

      <Typography variant="h1" sx={{ fontWeight: 700, fontSize: "4rem" }}>
        {temperature > 0 ? `${temperature}°F` : "-"}
      </Typography>

      <Typography variant="h6" sx={{ opacity: 0.9, mt: 1 }}>
        Target: {targetTemp > 0 ? `${targetTemp}°F` : "-"}
      </Typography>

      {heating && (
        <Typography
          variant="h5"
          sx={{
            mt: 2,
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 1,
          }}
        >
          <LocalFireDepartmentIcon /> HEATING • {countdown}s
        </Typography>
      )}
    </Box>
  );
}
