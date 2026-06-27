import { Box, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";

interface Props {
  profile: number;
  profileTemps: Record<number, number>;
  onSelect: (profile: number) => void;
  disabled?: boolean;
}

export function ProfileSelector({ profile, profileTemps, onSelect, disabled }: Props) {
  return (
    <Box sx={{ my: 3 }}>
      <Typography variant="subtitle2" sx={{ mb: 1, color: "text.secondary" }}>
        Profiles
      </Typography>
      <ToggleButtonGroup
        value={profile}
        exclusive
        onChange={(_, value) => value && onSelect(value)}
        fullWidth
        disabled={disabled}
      >
        {[1, 2, 3, 4, 5].map((p) => (
          <ToggleButton
            key={p}
            value={p}
            sx={{
              flexDirection: "column",
              py: 1.5,
              "&.Mui-selected": {
                backgroundColor: "primary.main",
                color: "white",
                "&:hover": {
                  backgroundColor: "primary.dark",
                },
              },
            }}
          >
            <Typography variant="body2" fontWeight={600}>
              {p}
            </Typography>
            <Typography variant="caption">
              {profileTemps[p] ? `${profileTemps[p]}°F` : "—"}
            </Typography>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}
