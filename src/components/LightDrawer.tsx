import { LIGHT_MODES, firmwareDate } from "../services/bluetooth";
import NumBox from "./NumBox";

interface Props {
  isConnected: boolean;
  /** The connected rig's firmware version ("SW2-260929"), null until read. */
  firmware: string | null;
  lightMode: number;
  stealthFireEnabled: boolean;
  localBrightness: number;
  onBrightnessSlide: (val: number) => void;
  onBrightnessChange: (val: number) => void;
  onToggleStealth: (checked: boolean) => void;
  onSetLightMode: (val: number) => void;
}

export default function LightDrawer({ isConnected, firmware, lightMode, stealthFireEnabled, localBrightness, onBrightnessSlide, onBrightnessChange, onToggleStealth, onSetLightMode }: Props) {
  const shown = stealthFireEnabled ? 0 : localBrightness;

  // Themes that need newer firmware only show once the rig has reported a
  // version at least that new. Unknown version: hidden, not guessed.
  const fw = firmwareDate(firmware);
  const themes = LIGHT_MODES.filter(m => m.category === 'theme');
  const available = themes.filter(m => !m.minFirmware || (fw !== null && fw >= m.minFirmware));
  const needsUpdate = fw !== null && available.length < themes.length;

  return (
    <div className="light-drawer">
      <div className="drawer-row">
        <span className="light-drawer-title">Light Settings</span>
      </div>
      <div className="drawer-row light-controls-row">
        <div className="drawer-slider-group light-slider-group">
          <div className="drawer-slider-label">
            LED Brightness
            <NumBox value={shown} min={0} max={100} unit="%" ariaLabel="LED brightness percent"
              disabled={!isConnected || stealthFireEnabled}
              onCommit={(v) => { onBrightnessSlide(v); onBrightnessChange(v); }} />
          </div>
          <input type="range" className="drawer-slider" min={0} max={100}
            value={stealthFireEnabled ? 0 : localBrightness}
            disabled={!isConnected || stealthFireEnabled}
            onChange={(e) => onBrightnessSlide(parseInt(e.target.value))}
            onMouseUp={() => onBrightnessChange(localBrightness)}
            onTouchEnd={() => onBrightnessChange(localBrightness)}
          />
        </div>
        <div className="toggle-container">
          <span className="toggle-label">Advanced Stealth</span>
          <label className="toggle-switch">
            <input type="checkbox" checked={stealthFireEnabled} disabled={!isConnected}
              onChange={(e) => onToggleStealth(e.target.checked)} />
            <span className="toggle-slider"></span>
          </label>
        </div>
      </div>
      <div className="light-modes-section">
        <div className="light-modes-category-label">Solid Colors</div>
        <div className="light-modes-grid">
          {LIGHT_MODES.filter(m => m.category === 'solid').map(mode => (
            <button key={mode.value}
              className={`light-mode-btn solid${lightMode === mode.value ? ' active' : ''}`}
              onClick={() => onSetLightMode(mode.value)}
              disabled={!isConnected}
              style={{ background: mode.color }}>
              <span className="light-mode-name">{mode.name}</span>
            </button>
          ))}
        </div>
        <div className="light-modes-category-label">Themes</div>
        {needsUpdate && (
          <p className="light-modes-fw-note">Update your rig's firmware in the Dr. Dabber app for the Halloween themes.</p>
        )}
        <div className="light-modes-grid">
          {available.map(mode => (
            <button key={mode.value}
              className={`light-mode-btn theme${lightMode === mode.value ? ' active' : ''}`}
              onClick={() => onSetLightMode(mode.value)}
              disabled={!isConnected}
              style={{ background: `linear-gradient(to right, ${mode.colors!.join(', ')})` }}>
              <span className="light-mode-name">{mode.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}