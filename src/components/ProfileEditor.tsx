import { useState } from "react";
import {
  Typography,
  IconButton,
  Stack,
  Slider,
  Card,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  CircularProgress,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import EditIcon from "@mui/icons-material/Edit";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";

interface Props {
  profileTemps: Record<number, number>;
  currentProfile: number;
  onSaveProfile: (profile: number, temp: number) => Promise<boolean>;
  disabled?: boolean;
}

export function ProfileEditor({
  profileTemps,
  currentProfile,
  onSaveProfile,
  disabled,
}: Props) {
  const [editingProfile, setEditingProfile] = useState<number | null>(null);
  const [editTemp, setEditTemp] = useState(400);
  const [saving, setSaving] = useState(false);

  const handleEditStart = (profile: number) => {
    setEditingProfile(profile);
    setEditTemp(profileTemps[profile] || 400);
  };

  const handleCancel = () => {
    setEditingProfile(null);
  };

  const handleSave = async () => {
    if (editingProfile === null) return;

    setSaving(true);
    try {
      const success = await onSaveProfile(editingProfile, editTemp);
      if (success) {
        setEditingProfile(null);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Accordion defaultExpanded sx={{ my: 1 }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Typography>Edit Presets</Typography>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={1}>
          {[1, 2, 3, 4, 5].map((profile) => (
            <Card
              key={profile}
              variant={profile === currentProfile ? "elevation" : "outlined"}
              sx={{
                p: 1.5,
                bgcolor:
                  profile === currentProfile ? "primary.dark" : "background.paper",
              }}
            >
              {editingProfile === profile ? (
                // Edit mode
                <Stack spacing={1}>
                  <Stack direction="row" alignItems="center" justifyContent="space-between">
                    <Typography fontWeight={600}>Profile {profile}</Typography>
                    <Stack direction="row" spacing={1}>
                      <IconButton
                        onClick={handleSave}
                        disabled={saving}
                        color="success"
                        size="small"
                      >
                        {saving ? (
                          <CircularProgress size={20} />
                        ) : (
                          <CheckIcon />
                        )}
                      </IconButton>
                      <IconButton onClick={handleCancel} size="small">
                        <CloseIcon />
                      </IconButton>
                    </Stack>
                  </Stack>
                  <Stack direction="row" alignItems="center" spacing={2}>
                    <Slider
                      value={editTemp}
                      onChange={(_, v) => setEditTemp(v as number)}
                      min={250}
                      max={600}
                      step={5}
                      valueLabelDisplay="on"
                      sx={{ flex: 1 }}
                    />
                    <Typography sx={{ minWidth: 50, textAlign: "right" }}>
                      {editTemp}°F
                    </Typography>
                  </Stack>
                </Stack>
              ) : (
                // Display mode
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <Stack direction="row" alignItems="center" spacing={2}>
                    <Typography
                      fontWeight={profile === currentProfile ? 700 : 400}
                    >
                      Profile {profile}
                    </Typography>
                    <Typography variant="h6" color="secondary">
                      {profileTemps[profile] || "—"}°F
                    </Typography>
                  </Stack>
                  <IconButton
                    onClick={() => handleEditStart(profile)}
                    disabled={disabled}
                    size="small"
                  >
                    <EditIcon />
                  </IconButton>
                </Stack>
              )}
            </Card>
          ))}
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}
