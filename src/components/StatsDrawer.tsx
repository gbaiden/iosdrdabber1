import type { DeviceStats } from "../services/bluetooth";
import { HEAT_MODE_NAMES } from "../services/bluetooth";

interface Props {
  stats: DeviceStats | null;
}

export default function StatsDrawer({ stats }: Props) {
  return (
    <div className="stats-drawer">
      <div className="drawer-row">
        <span className="stats-drawer-title">Device Statistics</span>
      </div>
      {stats ? (
        <div className="drawer-row">
          <div className="stats-grid">
            <div className="stat-item">
              <span className="stat-value">{stats.favoriteTempF}°F</span>
              <span className="stat-label">Favorite Temp</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{stats.totalHeatingCycles.toLocaleString()}</span>
              <span className="stat-label">Total Cycles</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{stats.mostCyclesInADay}</span>
              <span className="stat-label">Most in a Day</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{stats.totalChargeCycles}</span>
              <span className="stat-label">Charge Cycles</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{HEAT_MODE_NAMES[stats.favoriteHeatingProfile] ?? stats.favoriteHeatingProfile}</span>
              <span className="stat-label">Favorite Profile</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{stats.favoriteHoldTime}s</span>
              <span className="stat-label">Favorite Hold</span>
            </div>
            <div className="stat-item">
              <span className="stat-value">{Math.floor(stats.totalTimeSeconds / 3600)}h {Math.floor((stats.totalTimeSeconds % 3600) / 60)}m {stats.totalTimeSeconds % 60}s</span>
              <span className="stat-label">Total Time</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="drawer-row">
          <span className="stats-drawer-empty">No stats yet — complete a heating session to see data</span>
        </div>
      )}
    </div>
  );
}