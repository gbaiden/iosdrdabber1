import type { SocialIdentity } from "../services/socialAuth";

/**
 * The privacy switches, in one place.
 *
 * Rendered both on the screen right after sign up and in the Profile tab, so
 * someone meets them while they are still thinking about what they are turning
 * on, and can find them again later without hunting. One component because two
 * copies of the same toggles drift: the wording moves in one and not the
 * other, or a new switch gets added to whichever file was open.
 */

export interface PrivacyPatch {
  syncAppSettings?: boolean;
  showOnGlobal?: boolean;
  publishProfiles?: boolean;
  showDeviceNames?: boolean;
  showProfileNames?: boolean;
}

interface Props {
  identity: SocialIdentity;
  disabled?: boolean;
  onChange: (patch: PrivacyPatch) => void;
}

export default function SocialPrivacyToggles({
  identity,
  disabled = false,
  onChange,
}: Props) {
  return (
    <>
      {/* First, and on its own above the rest, because it is the odd one out:
          the other three decide what OTHER PEOPLE see. This one shows nobody
          anything — the row is owner-only, no RPC reads it, and no friend or
          leaderboard ever touches it. All it decides is whether this app's own
          settings survive clearing site data or moving to a new phone. */}
      <label className="social-toggle">
        <input
          type="checkbox"
          checked={identity.syncAppSettings}
          disabled={disabled}
          onChange={(e) => onChange({ syncAppSettings: e.target.checked })}
        />
        <span>Save app specific settings to cloud (eg. Advanced Stealth)</span>
      </label>

      <label className="social-toggle">
        <input
          type="checkbox"
          checked={identity.showOnGlobal}
          disabled={disabled}
          onChange={(e) => onChange({ showOnGlobal: e.target.checked })}
        />
        <span>Show me on the global leaderboard</span>
      </label>

      <label className="social-toggle">
        <input
          type="checkbox"
          checked={identity.publishProfiles}
          disabled={disabled}
          onChange={(e) => onChange({ publishProfiles: e.target.checked })}
        />
        <span>Let friends see my device profiles</span>
      </label>

      {/* The two name switches are moot with publishing off, so they read as
          available-but-moot rather than as switches that do nothing. Both are
          enforced by the server, which leaves the names out of what a friend
          receives rather than trusting their app to hide them.

          Profile names first: they are the ones people set most often, being
          on the controller rather than buried under Your rigs. */}
      <label className="social-toggle">
        <input
          type="checkbox"
          checked={identity.showProfileNames}
          disabled={disabled || !identity.publishProfiles}
          onChange={(e) => onChange({ showProfileNames: e.target.checked })}
        />
        <span>Let friends see what I named my profiles</span>
      </label>

      <label className="social-toggle">
        <input
          type="checkbox"
          checked={identity.showDeviceNames}
          disabled={disabled || !identity.publishProfiles}
          onChange={(e) => onChange({ showDeviceNames: e.target.checked })}
        />
        <span>Let friends see what I named my rigs</span>
      </label>
      <p className="social-gate-note">
        Off, a friend sees &ldquo;Switch 2&rdquo; or &ldquo;Switch Go&rdquo;
        instead of the name. This covers the name you set under Your rigs; the
        name stored on the rig itself never leaves this device.
      </p>
    </>
  );
}
