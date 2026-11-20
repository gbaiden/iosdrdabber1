import type { DeviceStats } from "../services/bluetooth";
import { HEAT_MODE_NAMES } from "../services/bluetooth";

interface Props {
  stats: DeviceStats | null;
}

export default function StatsDrawer({ stats }: Props) {
  // The inside of the Stats sheet (App.tsx wraps it in a Sheet).
  if (!stats) {
    return <p className="sheet-hint">No stats yet. Complete a heating session to see them.</p>;
  }
  const tiles: [string, string][] = [
    [`${stats.favoriteTempF}°F`, "Favorite temp"],
    [stats.totalHeatingCycles.toLocaleString(), "Total cycles"],
    [String(stats.mostCyclesInADay), "Most in a day"],
    [String(stats.totalChargeCycles), "Charge cycles"],
    [String(HEAT_MODE_NAMES[stats.favoriteHeatingProfile] ?? stats.favoriteHeatingProfile), "Favorite profile"],
    [`${stats.favoriteHoldTime}s`, "Favorite hold"],
    [`${Math.floor(stats.totalTimeSeconds / 3600)}h ${Math.floor((stats.totalTimeSeconds % 3600) / 60)}m ${stats.totalTimeSeconds % 60}s`, "Total time"],
  ];
  return (
    <div className="stats-grid">
      {tiles.map(([value, label]) => (
        <div className="stat-item" key={label}>
          <span className="stat-value">{value}</span>
          <span className="stat-label">{label}</span>
        </div>
      ))}
    </div>
  );
}
