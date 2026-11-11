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

/** The inside of the Lights sheet (App.tsx wraps it in a Sheet). */
export default function LightDrawer({ isConnected, firmware, lightMode, stealthFireEnabled, localBrightness, onBrightnessSlide, onBrightnessChange, onToggleStealth, onSetLightMode }: Props) {
  const shown = stealthFireEnabled ? 0 : localBrightness;

  // Themes that need newer firmware only show once the rig has reported a
  // version at least that new. Unknown version: hidden, not guessed.
  const fw = firmwareDate(firmware);
  const themes = LIGHT_MODES.filter(m => m.category === 'theme');
  const available = themes.filter(m => !m.minFirmware || (fw !== null && fw >= m.minFirmware));
  const needsUpdate = fw !== null && available.length < themes.length;

  // Everything in here lives on the rig, so with none connected there is
  // nothing to show but how to get one.
  if (!isConnected) {
    return <p className="sheet-hint">Connect a rig to change its lights.</p>;
  }

  return (
    <>
      <div className="set-row set-row-slider">
        <div className="set-row-top">
          <span className="set-row-label">Brightness</span>
          <NumBox value={shown} min={0} max={100} unit="%" ariaLabel="LED brightness percent"
            disabled={stealthFireEnabled}
            onCommit={(v) => { onBrightnessSlide(v); onBrightnessChange(v); }} />
        </div>
        <input type="range" className="set-slider" min={0} max={100} aria-label="LED brightness"
          value={shown}
          disabled={stealthFireEnabled}
          onChange={(e) => onBrightnessSlide(parseInt(e.target.value))}
          onMouseUp={() => onBrightnessChange(localBrightness)}
          onTouchEnd={() => onBrightnessChange(localBrightness)}
          onKeyUp={() => onBrightnessChange(localBrightness)}
        />
      </div>
      <label className="set-row">
        <span className="set-row-text">
          <span className="set-row-label">Advanced stealth</span>
          <span className="set-row-sub">Lights stay off, even while firing</span>
        </span>
        <span className="toggle-switch">
          <input type="checkbox" checked={stealthFireEnabled}
            onChange={(e) => onToggleStealth(e.target.checked)} />
          <span className="toggle-slider"></span>
        </span>
      </label>

      <div className="set-group-label">Solid colors</div>
      <div className="swatch-grid">
        {LIGHT_MODES.filter(m => m.category === 'solid').map(mode => (
          <button key={mode.value}
            className={`swatch${lightMode === mode.value ? ' active' : ''}`}
            aria-pressed={lightMode === mode.value}
            onClick={() => onSetLightMode(mode.value)}>
            <span className="swatch-dot" style={{ background: mode.color }} />
            <span className="swatch-name">{mode.name}</span>
          </button>
        ))}
      </div>

      <div className="set-group-label">Themes</div>
      {needsUpdate && (
        <p className="sheet-note">Update your rig's firmware in the Dr. Dabber app for the Halloween themes.</p>
      )}
      <div className="swatch-grid">
        {available.map(mode => (
          <button key={mode.value}
            className={`swatch${lightMode === mode.value ? ' active' : ''}`}
            aria-pressed={lightMode === mode.value}
            onClick={() => onSetLightMode(mode.value)}>
            <span className="swatch-dot" style={{ background: `linear-gradient(135deg, ${mode.colors!.join(', ')})` }} />
            <span className="swatch-name">{mode.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}
