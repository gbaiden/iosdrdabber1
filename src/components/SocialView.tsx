import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import { isSocialConfigured } from "../services/supabase";
import type { ImportFn } from "./SocialFriendProfiles";
import SocialPrivacyToggles, { type PrivacyPatch } from "./SocialPrivacyToggles";
import {
  optIn,
  setPrivacy,
  getIdentity,
  signInWithRecoveryCode,
  normalizeRecoveryCode,
  isValidRecoveryCode,
  type SocialIdentity,
} from "../services/socialAuth";
import { formatError } from "../services/socialError";
import SocialLoading from "./SocialLoading";
import type { ProfileNames } from "../profileNames";

const SocialProfile = lazy(() => import("./SocialProfile"));
const SocialLeaderboard = lazy(() => import("./SocialLeaderboard"));

const ENABLED_KEY = "switch2_social_enabled";

type Screen = "gate" | "restore" | "showCode" | "signedIn";
type Tab = "board" | "profile";

interface Props {
  onClose: () => void;
  /** App.tsx's profile writer, reused so the BLE timing lives in one place. */
  onImportProfile?: ImportFn;
  /** Pushes this device's stats up right now, ignoring the usual throttles. */
  onSyncNow?: () => Promise<void>;
  /** Rewrites stored stats from the connected rig, keeping history. */
  onRepairStats?: (slotId: string) => Promise<void>;
  deviceConnected: boolean;
  deviceType: "switch2" | "switchgo" | null;
  /** Your names for the connected rig's profiles, for the Copy into picker. */
  myProfileNames?: ProfileNames | null;
}

/**
 * The social section.
 *
 * Renders as a full-screen overlay on top of the controller rather than
 * replacing it, so the BLE connection and all per-profile state stay alive
 * underneath while you are in here.
 *
 * Nothing touches the network until someone passes the opt-in gate, and
 * supabase-js is imported lazily inside getSupabase(), so opening this screen
 * downloads none of it either.
 */
export default function SocialView({
  onClose,
  onImportProfile,
  onSyncNow,
  onRepairStats,
  deviceConnected,
  deviceType,
  myProfileNames = null,
}: Props) {
  const [screen, setScreen] = useState<Screen>("gate");
  const [tab, setTab] = useState<Tab>("board");
  const [identity, setIdentity] = useState<SocialIdentity | null>(null);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(true);

  const configured = isSocialConfigured();

  useEffect(() => {
    if (!configured) {
      setChecking(false);
      return;
    }
    let cancelled = false;

    (async () => {
      try {
        const id = await getIdentity();
        if (cancelled) return;
        if (id) {
          // Signed in already: make sure the flag says so too, so the
          // background sync runs for accounts that predate it.
          try { localStorage.setItem(ENABLED_KEY, "1"); } catch { /* private mode */ }
          setIdentity(id);
          setScreen("signedIn");
        }
      } catch {
        // No session, or the free project is asleep. The gate is the right
        // place to land either way.
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();

    return () => { cancelled = true; };
  }, [configured]);

  const run = useCallback((fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    fn()
      .catch((e: unknown) => setError(formatError(e)))
      .finally(() => setBusy(false));
  }, []);

  const handleOptIn = () =>
    run(async () => {
      const { identity: id, recoveryCode: code } = await optIn();
      try { localStorage.setItem(ENABLED_KEY, "1"); } catch { /* private mode */ }
      setIdentity(id);
      setRecoveryCode(code);
      setCopied(false);
      setScreen("showCode");
    });

  const handleRestore = () =>
    run(async () => {
      const id = await signInWithRecoveryCode(codeInput);
      try { localStorage.setItem(ENABLED_KEY, "1"); } catch { /* private mode */ }
      setIdentity(id);
      setCodeInput("");
      setScreen("signedIn");
    });

  const handlePrivacy = (patch: PrivacyPatch) =>
    run(async () => {
      setIdentity(await setPrivacy(patch));
    });

  const handleSignedOut = useCallback(() => {
    try { localStorage.removeItem(ENABLED_KEY); } catch { /* nothing to do */ }
    setIdentity(null);
    setScreen("gate");
    setTab("board");
  }, []);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Couldn't copy. Select the code and copy it by hand.");
    }
  };

  const signedIn = configured && screen === "signedIn" && identity;

  return (
    <div className="social-view">
      <header className="social-header">
        <span className="social-title">Social</span>
        <button className="social-close" onClick={onClose} aria-label="Back to controller">
          &#10005;
        </button>
      </header>

      {signedIn && (
        <nav className="social-tabs" aria-label="Social sections">
          <button
            className={"social-tab" + (tab === "board" ? " active" : "")}
            onClick={() => setTab("board")}
            aria-current={tab === "board" ? "page" : undefined}
          >
            Leaderboard
          </button>
          <button
            className={"social-tab" + (tab === "profile" ? " active" : "")}
            onClick={() => setTab("profile")}
            aria-current={tab === "profile" ? "page" : undefined}
          >
            Profile
          </button>
        </nav>
      )}

      {/* The only scroller. Header and tabs stay put; everything below moves,
          so a short screen can still reach the bottom of any section. */}
      <div className="social-scroll">
        {!configured && (
          <div className="social-pane">
            <h2 className="social-gate-title">Not configured</h2>
            <p className="social-gate-body">
              Social needs <code>VITE_SUPABASE_URL</code> and{" "}
              <code>VITE_SUPABASE_ANON_KEY</code> in <code>.env.local</code>. Add
              them and restart the dev server.
            </p>
          </div>
        )}

        {configured && checking && (
          <div className="social-pane">
            <SocialLoading label="Checking your account…" />
          </div>
        )}

        {configured && !checking && screen === "gate" && (
          <div className="social-pane">
            {error && <div className="social-error">{error}</div>}
            <h2 className="social-gate-title">Off by default</h2>

            <p className="social-gate-body">
              Friends, leaderboards and shared profiles are opt in. Until you turn
              this on, no account exists and the app makes no network requests at
              all.
            </p>

            <ul className="social-gate-list">
              <li>No email, no password, no sign in with anything</li>
              <li>You get a display name and a friend code, nothing else</li>
              <li>Friends are added by code only, never from the leaderboard</li>
              <li>You choose what gets shared, and can delete everything later</li>
            </ul>

            <button className="social-gate-btn" onClick={handleOptIn} disabled={busy}>
              {busy ? "Setting up…" : "Turn on Social"}
            </button>

            <button
              className="social-link-btn"
              onClick={() => { setError(null); setScreen("restore"); }}
              disabled={busy}
            >
              I already have a recovery code
            </button>
          </div>
        )}

        {configured && screen === "restore" && (
          <div className="social-pane">
            {error && <div className="social-error">{error}</div>}
            <h2 className="social-gate-title">Enter your recovery code</h2>
            <p className="social-gate-body">
              This signs this device in to an account you already made. You can be
              signed in on as many devices as you like at once.
            </p>

            <input
              className="social-code-input"
              value={codeInput}
              onChange={(e) => setCodeInput(normalizeRecoveryCode(e.target.value))}
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
            />

            <button
              className="social-gate-btn"
              onClick={handleRestore}
              disabled={busy || !isValidRecoveryCode(codeInput)}
            >
              {busy ? "Signing in…" : "Sign in"}
            </button>

            <button
              className="social-link-btn"
              onClick={() => { setError(null); setScreen("gate"); }}
              disabled={busy}
            >
              Back
            </button>
          </div>
        )}

        {configured && screen === "showCode" && (
          <div className="social-pane">
            {error && <div className="social-error">{error}</div>}
            <h2 className="social-gate-title">Save this code</h2>
            <p className="social-gate-body">
              This is the only way back into your account on another phone, or on
              this one if you clear your browser data. There is no email to reset
              it with, so if you lose it the account is gone.
            </p>

            <div className="social-code-display">{recoveryCode}</div>

            <button className="social-gate-btn" onClick={() => copy(recoveryCode)}>
              {copied ? "Copied" : "Copy code"}
            </button>

            {/* Set here rather than on the gate, because none of this can be
                written until the account exists. All of them together, so
                the first look at them is the full picture. */}
            {identity && (
              <section className="social-section">
                <h3 className="social-section-title">Privacy</h3>
                <p className="social-gate-note">
                  All of these are yours to change later, under Profile.
                </p>
                <SocialPrivacyToggles
                  identity={identity}
                  disabled={busy}
                  onChange={handlePrivacy}
                />
              </section>
            )}

            <button
              className="social-gate-btn social-gate-btn-quiet"
              onClick={() => setScreen("signedIn")}
            >
              I&#39;ve saved it
            </button>
          </div>
        )}

        {signedIn && (
          <Suspense fallback={<div className="social-pane"><SocialLoading /></div>}>
            {tab === "board" ? (
              <SocialLeaderboard />
            ) : (
              <SocialProfile
                identity={identity}
                onIdentityChange={setIdentity}
                onSignedOut={handleSignedOut}
                onImport={onImportProfile}
                onSyncNow={onSyncNow}
                onRepairStats={onRepairStats}
                deviceConnected={deviceConnected}
                deviceType={deviceType}
                myProfileNames={myProfileNames}
              />
            )}
          </Suspense>
        )}
      </div>
    </div>
  );
}
