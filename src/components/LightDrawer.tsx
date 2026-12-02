import { LIGHT_MODES, firmwareDate, lightModeUsable } from "../services/bluetooth";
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

  // Themes tied to a firmware only show once the rig has reported a version
  // in their range. Unknown version: hidden, not guessed.
  //   SW2-261202+         Christmas themes; the Halloween ones are gone
  //   SW2-260929..261202  Halloween themes, Christmas shown locked + update note
  //   older               Christmas shown locked + update note (no Halloween)
  // "Locked" is only for themes that newer firmware adds and keeps, so a
  // theme a later firmware dropped (Halloween) is never dangled at anyone.
  const fw = firmwareDate(firmware);
  const themes = LIGHT_MODES.filter(m => m.category === 'theme');
  const usable = (m: typeof themes[number]) => lightModeUsable(m, fw);
  const locked = (m: typeof themes[number]) =>
    fw !== null && !!m.minFirmware && fw < m.minFirmware && !m.maxFirmware;
  // TEST BRANCH (all-lights-test): every mode the official app knows, with no
  // firmware rules, to see what the rig actually accepts. Not for release.
  void usable;
  const shownThemes = themes;
  const needsUpdate = false && shownThemes.some(locked);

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
        <p className="sheet-note">Update your rig's firmware in the Dr. Dabber app for the Christmas themes.</p>
      )}
      <div className="swatch-grid">
        {shownThemes.map(mode => false && locked(mode) ? (
          <button key={mode.value} className="swatch swatch-locked" disabled
            title="Needs a firmware update">
            <span className="swatch-dot" style={{ background: `linear-gradient(135deg, ${mode.colors!.join(', ')})` }} />
            <span className="swatch-name">{mode.name}</span>
          </button>
        ) : (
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
