import { useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
import type { CSSProperties } from "react";
import type { CurvePoint } from "./services/profileCodec";
import { useDevice } from "./hooks/useDevice";
import { profileColor, profileNeedsOutline } from "./profileColors";
import { DeviceCurvePanel } from "./components/DeviceCurvePanel";
import { selectOnFocus, selectAllProps } from "./inputHelpers";
import LightDrawer from "./components/LightDrawer";
import StatsDrawer from "./components/StatsDrawer";
import { bluetoothService } from "./services";
import { checkForUpdate } from "./services/update";
import UpdateDialog from "./components/UpdateDialog";
import FireRing from "./components/FireRing";
import { askNotificationPermission, appInBackground, notifyLowBattery } from "./services/notify";
import BottomNav from "./components/BottomNav";
import HalloweenBats from "./components/HalloweenBats";
import HalloweenSpider from "./components/HalloweenSpider";
import SpookySkeleton from "./components/SpookySkeleton";
import { isHalloweenSeason } from "./halloween";
import ChristmasLights from "./components/ChristmasLights";
import ChristmasSnow from "./components/ChristmasSnow";
import ChristmasScene from "./components/ChristmasScene";
import { isChristmasSeason } from "./christmas";
import xmasTreeUrl from "./assets/xmas/tree.png";
import xmasGiftUrl from "./assets/xmas/gift.svg";
import { openSupport } from "./services/bmc";
import NumBox from "./components/NumBox";
import { IconSettings, IconLight, IconStats, IconShare, IconDonate, IconBluetooth, IconPower, IconBroom, IconCheck, IconClose, IconInfo } from "./components/Icons";
import Dialog from "./components/Dialog";
import Sheet from "./components/Sheet";
import type { NavView } from "./components/BottomNav";
import ProfileNameField from "./components/ProfileNameField";
import type { ProfileNameStatus } from "./components/ProfileNameField";
import { emptyProfileNames, normalizeProfileName, profileNameOf } from "./profileNames";
import type { ProfileNames } from "./profileNames";
import {
  readAppSettings,
  writeAppSetting,
  applyRemoteSettings,
  subscribeAppSettings,
} from "./appSettings";
import type { AppSettings } from "./appSettings";
import { useRemoteControl } from "./remote/useRemoteControl";
import { firmwareDate } from "./services/bluetooth";
import { halfC, isDec2026, NUDGE_MAX_F } from "./services/rigUnits";
import "./App.css";

// °C is shown to the nearest 0.5, the same as the official app. °F stays the
// source of truth (the rig stores whole °F), so this is display only and
// works the same for every rig.
function fToC(f: number): number {
  return halfC(f);
}

/** Finished sessions before the one-time support popup is allowed to show. */
const SUPPORT_AFTER_SESSIONS = 3;
function readSessionsDone(): number {
  try { return parseInt(localStorage.getItem('switch2_sessions_done') ?? '', 10) || 0; } catch { return 0; }
}

/** The two Chrome flags auto connect needs on desktop. */
const AUTO_CONNECT_FLAGS = [
  'chrome://flags/#enable-web-bluetooth-new-permissions-backend',
  'chrome://flags/#enable-experimental-web-platform-features',
];

/** Set by the Social overlay on opt in or sign in, removed on sign out. */
// Social counts as on when the flag is set OR there's a saved Social login.
// The flag only gets set on opt-in and recovery-code restore, so someone who
// was already signed in could have the login without it, and their stats then
// never synced in the background. Sign-out clears both, so a login without the
// flag is never a deliberate "off".
function readSocialEnabled(): boolean {
  try {
    return localStorage.getItem('switch2_social_enabled') === '1'
      || localStorage.getItem('switch2_social_auth') !== null;
  } catch { return false; }
}

/**
 * The "save app specific settings to cloud" switch, cached locally by
 * socialAuth every time the identity loads.
 *
 * Cached rather than asked for, because the answer is needed in the main
 * bundle and on the first render — asking would mean pulling supabase-js in
 * to find out whether to pull supabase-js in. Same trick as the flag above.
 * Worst case it is one load stale, which costs one skipped push.
 */
function readSettingsSyncEnabled(): boolean {
  try {
    return localStorage.getItem('switch2_social_settings_sync') === '1';
  } catch { return false; }
}

/** The connected rig's profile names, tagged with the connection they came from. */
interface RigNames {
  connection: number;
  /** The account's slot for this rig. null until the account has answered. */
  deviceId: string | null;
  cacheKey: string | null;
  names: ProfileNames;
  status: ProfileNameStatus;
}

const ProfileShare = lazy(() => import("./components/ProfileShare"));
const LowBatteryDialog = lazy(() => import("./components/LowBatteryDialog"));
// Social pulls in the whole backend client, so it must not be in the main
// chunk — someone who never opts in should download none of it.
const SocialView = lazy(() => import("./components/SocialView"));
const DealsView = lazy(() => import("./components/DealsView"));

export default function App() {
  const {
    state,
    connecting,
    error,
    isSupported,
    connect,
    disconnect,
    setTemperature,
    setProfile,
    setHeatMode,
    setCustomCurve,
    setProfileCustomCurve,
    startHeat,
    stopHeat,
    addTime,
    hasPermissionsBackend,
    setHaptic,
    setBrightness,
    setLightMode,
    setAutoShutOff,
    setRigUnit,
    nudgeTemp,
    toggleHold,
    setHoldTime,
    setProfileTemperature,
    setProfileMode,
    stealthFire,
    setStealthMode,
    startClean,
    stopClean,
    getDeviceName,
    setDeviceName,
    clearError,
  } = useDevice();

  const handleDonateClick = useCallback(() => { void openSupport(); }, []);

  // Errors show as a toast and clear themselves.
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(clearError, 7000);
    return () => window.clearTimeout(t);
  }, [error, clearError]);

  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);
  const copyFlag = useCallback(async (flag: string) => {
    try {
      await navigator.clipboard.writeText(flag);
      setCopiedFlag(flag);
      window.setTimeout(() => setCopiedFlag((f) => (f === flag ? null : f)), 1500);
    } catch { /* the text is selectable, so it can still be copied by hand */ }
  }, []);

  // Settings drawer
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Stats drawer
  const [statsOpen, setStatsOpen] = useState(false);

  // Light settings panel
  const [lightOpen, setLightOpen] = useState(false);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const closeStats = useCallback(() => setStatsOpen(false), []);
  const closeLight = useCallback(() => setLightOpen(false), []);

  // Profile share modal
  const [shareOpen, setShareOpen] = useState(false);

  // Cleaning Assist modal state
  const [showCleanModal, setShowCleanModal] = useState(false);
  const [cleaningActive, setCleaningActive] = useState(false);
  const [cleanCountdown, setCleanCountdown] = useState<number | null>(null);

  // Trigger 30s countdown when device reaches 100°F during cleaning
  useEffect(() => {
    if (!cleaningActive || cleanCountdown !== null) return;
    if (state.temperature >= 200) setCleanCountdown(30);
  }, [cleaningActive, state.temperature, cleanCountdown]);

  // Tick the countdown every second
  useEffect(() => {
    if (cleanCountdown === null || cleanCountdown <= 0) return;
    const t = window.setTimeout(() => setCleanCountdown(c => c !== null ? c - 1 : null), 1000);
    return () => clearTimeout(t);
  }, [cleanCountdown]);

  // Auto-stop cleaning when countdown reaches 0
  useEffect(() => {
    if (cleanCountdown === 0) {
      stopClean();
      setCleaningActive(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanCountdown]);

  // Native app promo for Android web visitors (not shown inside the native app itself)
  const isAndroid = /android/i.test(navigator.userAgent);
  // Phone apps (Capacitor) and the desktop app (Tauri).
  const isNativeApp = typeof window !== 'undefined'
    && (!!(window as any).Capacitor?.isNativePlatform() || '__TAURI_INTERNALS__' in window);
  const [showNativePromo, setShowNativePromo] = useState(() => {
    return !isNativeApp && isAndroid && !readAppSettings().nativePromoDismissed;
  });
  const dismissNativePromo = () => {
    writeAppSetting('nativePromoDismissed', true);
    setShowNativePromo(false);
  };

  // Which bottom-nav view is showing. Social renders as an overlay rather than
  // replacing the controller, so the controller never unmounts — it owns the
  // BLE connection and all the per-profile state, and remounting it would drop
  // the connection every time you looked at the leaderboard.
  const [navView, setNavView] = useState<NavView>("controller");

  // Social is turned on and off inside its overlay, so the flag is re-read as
  // the overlay closes. socialVisit bumps at the same moment, which re-reads
  // the rig's profile names too: removing a rig in there would otherwise leave
  // the name field pointing at a slot that no longer exists.
  const [socialOn, setSocialOn] = useState(readSocialEnabled);
  // Bumped when the user says a rig is theirs, so names and sync pick it up.
  const [rigClaimTick, setRigClaimTick] = useState(0);
  const [socialVisit, setSocialVisit] = useState(0);
  const changeView = useCallback((next: NavView) => {
    if (navView === "social" && next !== "social") {
      setSocialOn(readSocialEnabled());
      setSocialVisit((v) => v + 1);
    }
    setNavView(next);
  }, [navView]);

  // Hold duration (seconds, auto-releases hold after this long)
  // Per-profile hold durations (15–90s). Migrate from old single-value key if present.
  const [holdDurations, setHoldDurations] = useState<Record<number, number>>(() => {
    try {
      const s = localStorage.getItem('switch2_hold_durations');
      if (s) return JSON.parse(s);
    } catch (_) {}
    const oldVal = localStorage.getItem('switch2_hold_duration');
    const fallback = oldVal ? Math.max(15, parseInt(oldVal) || 30) : 30;
    return { 1: fallback, 2: fallback, 3: fallback, 4: fallback, 5: fallback };
  });
  const holdDurationsRef = useRef(holdDurations);
  useEffect(() => { holdDurationsRef.current = holdDurations; }, [holdDurations]);

  // Derived: hold time for the currently active profile
  const currentHoldDuration = holdDurations[state.profile] ?? 30;
  const holdDurationRef = useRef(currentHoldDuration);
  useEffect(() => { holdDurationRef.current = currentHoldDuration; }, [currentHoldDuration]);

  // Debounce ref for hold time BLE write — fires 400ms after user stops dragging
  const holdWriteDebounce = useRef<number | null>(null);

  // Helper: update hold time for a specific profile and persist
  // Also records a timestamp so the device-sync effect ignores echoes for 5s after a manual edit.
  const holdUserEditedAt = useRef<Record<number, number>>({});
  const updateHoldDuration = useCallback((profile: number, val: number) => {
    holdUserEditedAt.current[profile] = Date.now();
    setHoldDurations(prev => {
      const next = { ...prev, [profile]: val };
      try { localStorage.setItem('switch2_hold_durations', JSON.stringify(next)); } catch (_) {}
      return next;
    });
  }, []);

  // Sync from device — a7 packets populate profileHoldTimes for all 5 profiles on connect.
  // Prefer device values as the source of truth; update all profiles at once.
  // Skip any profile the user has manually edited in the last 5s (suppress echo flip-back).
  useEffect(() => {
    const pht = state.profileHoldTimes;
    if (!pht || Object.keys(pht).length === 0) return;
    const now = Date.now();
    setHoldDurations(prev => {
      const next = { ...prev };
      let changed = false;
      for (const [k, v] of Object.entries(pht)) {
        const profile = Number(k);
        const val = Number(v);
        if (val >= 15 && val <= 90) {
          const editedAt = holdUserEditedAt.current[profile] ?? 0;
          if (now - editedAt >= 5000) {
            next[profile] = val;
            changed = true;
          }
        }
      }
      if (!changed) return prev;
      try { localStorage.setItem('switch2_hold_durations', JSON.stringify(next)); } catch (_) {}
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.profileHoldTimes]);

  // When profile switches (or on connect), push that profile's stored hold time to the device.
  // Only write if we have actual stored data — skip on first connect before a7 packets arrive.
  useEffect(() => {
    if (!state.connected) return;
    const stored = holdDurationsRef.current[state.profile];
    if (stored != null) {
      setHoldTime(stored, state.profile);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.profile, state.connected]);

  // Auto-release hold after the stored hold time elapses
  useEffect(() => {
    if (!state.holdActive) return;
    const timer = window.setTimeout(() => { toggleHold(); }, holdDurationRef.current * 1000);
    return () => clearTimeout(timer);
  }, [state.holdActive, toggleHold]);

  const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  const handleImportProfile = useCallback(async (profile: number, temp: number, mode: number, holdTime: number, customCurve?: CurvePoint[], onStatus?: (msg: string) => void) => {
    const clampedTemp = Math.max(250, Math.min(650, temp));
    const clampedHold = Math.max(0, Math.min(90, holdTime));
    onStatus?.(`Writing profile ${profile} temp...`);
    if (!await setProfileTemperature(profile, clampedTemp)) return false;
    await delay(300);
    onStatus?.(`Writing profile ${profile} mode...`);
    if (!await setProfileMode(profile, mode)) return false;
    await delay(300);
    onStatus?.(`Writing profile ${profile} hold time...`);
    if (!await setHoldTime(clampedHold, profile)) return false;
    updateHoldDuration(profile, clampedHold);
    await delay(300);
    if (customCurve && mode === 0xf1) {
      onStatus?.(`Writing profile ${profile} curve...`);
      if (!await setProfileCustomCurve(profile, customCurve)) return false;
      await delay(500);
    }
    onStatus?.(`Verifying profile ${profile}...`);
    for (let i = 0; i < 10; i++) {
      await delay(300);
      const s = stateRef.current;
      if (
        s.profileTemps[profile] === clampedTemp &&
        s.profileModes[profile] === mode &&
        s.profileHoldTimes[profile] === clampedHold
      ) return true;
    }
    return false;
  }, [setProfileTemperature, setProfileMode, setHoldTime, setProfileCustomCurve, updateHoldDuration]);

  // Auto-connect (Experimental) — on by default, persists user choice
  const [autoConnect, setAutoConnect] = useState(() => readAppSettings().autoConnect);
  const [showAutoConnectInfo, setShowAutoConnectInfo] = useState(false);

  // Low battery warning (persists across restarts). Default enabled @ 20%.
  const [lowBatteryEnabled, setLowBatteryEnabled] = useState(() => readAppSettings().lowBatteryEnabled);
  const [lowBatteryThreshold, setLowBatteryThreshold] = useState(() => readAppSettings().lowBatteryThreshold);
  const [lowBatteryDismissed, setLowBatteryDismissed] = useState(() => readAppSettings().lowBatteryDismissed);
  const [showLowBatteryDialog, setShowLowBatteryDialog] = useState(false);
  const lowBatteryAlertedRef = useRef(false); // prevents repeat fires while below threshold
  const lowBatteryPrevRef = useRef<number | null>(null); // previous valid battery %

  const handleLowBatteryToggle = useCallback((checked: boolean) => {
    setLowBatteryEnabled(checked);
    writeAppSetting('lowBatteryEnabled', checked);
    if (checked) {
      // A tap, so the browser will show the notification permission prompt.
      void askNotificationPermission();
      // Re-arming: clear persistent dismissal + per-crossing guard.
      writeAppSetting('lowBatteryDismissed', false);
      setLowBatteryDismissed(false);
      lowBatteryAlertedRef.current = false;
      lowBatteryPrevRef.current = null;
    }
  }, []);

  const handleLowBatteryThresholdChange = useCallback((val: number) => {
    const clamped = Math.max(5, Math.min(50, val));
    setLowBatteryThreshold(clamped);
    writeAppSetting('lowBatteryThreshold', clamped);
    // Reset crossing state so the new threshold takes effect fresh.
    lowBatteryAlertedRef.current = false;
    lowBatteryPrevRef.current = null;
  }, []);

  // Fire once per downward threshold crossing.
  useEffect(() => {
    if (!state.connected) {
      lowBatteryPrevRef.current = null;
      lowBatteryAlertedRef.current = false;
      return;
    }
    // Ignore charging and known-bad FW readings (0% / >100%).
    if (state.charging) {
      lowBatteryPrevRef.current = null;
      return;
    }
    const battery = state.battery;
    if (battery <= 0 || battery > 100) return;

    const prev = lowBatteryPrevRef.current;
    // First valid reading already below threshold counts as a crossing.
    const crossing = prev === null
      ? battery <= lowBatteryThreshold
      : (prev > lowBatteryThreshold && battery <= lowBatteryThreshold);

    if (battery > lowBatteryThreshold) {
      // Above threshold: re-arm for the next downward crossing.
      lowBatteryAlertedRef.current = false;
    } else if (crossing && !lowBatteryAlertedRef.current) {
      lowBatteryAlertedRef.current = true;
      if (lowBatteryEnabled && !lowBatteryDismissed) {
        setShowLowBatteryDialog(true);
      }
      // Off screen the popup can't be seen, so also send a system
      // notification. The popup is still waiting when they come back.
      if (lowBatteryEnabled && appInBackground()) {
        void notifyLowBattery(battery);
      }
    }
    lowBatteryPrevRef.current = battery;
  }, [state.connected, state.battery, state.charging, lowBatteryThreshold, lowBatteryEnabled, lowBatteryDismissed]);

  // Ask for notification permission once, the first time a rig connects with
  // low battery alerts on (they're on by default). Already answered: no-op.
  const notifyAskedRef = useRef(false);
  useEffect(() => {
    if (!state.connected || !lowBatteryEnabled || notifyAskedRef.current) return;
    notifyAskedRef.current = true;
    void askNotificationPermission();
  }, [state.connected, lowBatteryEnabled]);

  const dismissLowBattery = useCallback(() => setShowLowBatteryDialog(false), []);
  const dontShowLowBattery = useCallback(() => {
    writeAppSetting('lowBatteryDismissed', true);
    setLowBatteryDismissed(true);
    setShowLowBatteryDialog(false);
  }, []);

  // Sync autoConnect state to bluetooth service on app mount
  useEffect(() => {
    const enabled = readAppSettings().autoConnect;
    bluetoothService.setAutoConnectEnabled(enabled);
    if (enabled) {
      bluetoothService.startBackgroundScan();
    }
  }, []);

  const handleAutoConnectToggle = useCallback((checked: boolean) => {
    setAutoConnect(checked);
    writeAppSetting('autoConnect', checked);
    bluetoothService.setAutoConnectEnabled(checked);
    if (checked) {
      bluetoothService.startBackgroundScan();
      if (!hasPermissionsBackend) setShowAutoConnectInfo(true);
    } else {
      bluetoothService.stopBackgroundScan();
    }
  }, [hasPermissionsBackend]);

  // Check for updates on mount
  useEffect(() => {
    checkForUpdate().then(result => {
      if (result) setUpdateInfo(result);
    });
  }, []);

  // Local UI state
  const [useCelsius, setUseCelsius] = useState(false);
  const [stealthFireEnabled, setStealthFireEnabled] = useState(() => readAppSettings().advancedStealth);
  const stealthPrevBrightness = useRef(100);
  // The last brightness the rig reported that was not 0. Reconnecting while
  // stealth is on means the rig comes up dark, and reading 0 back as "what to
  // restore" would make turning stealth off do nothing visible.
  const lastLitBrightness = useRef(100);

  // Auto-update check
  const [updateInfo, setUpdateInfo] = useState<{ versionName: string; changelog: string; apkUrl: string; manual?: boolean } | null>(null);
  const [latestApkUrl, setLatestApkUrl] = useState("https://update.skrunk.org/apks/skrunkcontrollerv1.1.1.apk");

  // Fetch the latest APK URL on mount for the native app promo
  useEffect(() => {
    fetch("https://update.skrunk.org/latest.json")
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.apkUrl) setLatestApkUrl(data.apkUrl); })
      .catch(() => {});
  }, []);

  // Target temp local input state
  const [localTarget, setLocalTarget] = useState("");
  const isTargetFocused = useRef(false);
  const isHoldingTemp = useRef(false);
  const tempHoldCooldown = useRef(false);
  const tempHoldTimer = useRef<number | null>(null);
  const tempHoldCooldownTimer = useRef<number | null>(null);
  const tempHoldLastVal = useRef(0);
  const tempHoldCur = useRef(0);
  const tempHoldLastWrite = useRef(0);

  // Hold duration local input state
  const [localHoldDuration, setLocalHoldDuration] = useState("");
  const isHoldFocused = useRef(false);

  // Sync hold duration display from actual value when not editing
  useEffect(() => {
    if (!isHoldFocused.current) {
      setLocalHoldDuration(currentHoldDuration.toString());
    }
  }, [currentHoldDuration]);

  // Local slider state (display-only until release)
  const [localBrightness, setLocalBrightness] = useState(100);
  // Halloween decorations (cat on the nav bar, bats, pumpkin). Checked once
  // per launch; October and November 1st only.
  const [halloween] = useState(isHalloweenSeason);
  // html.hw turns on the CSS-only decorations (cobwebs and pumpkins on panels).
  useEffect(() => {
    document.documentElement.classList.toggle("hw", halloween);
  }, [halloween]);
  // Christmas decorations (Santa hat, lights, snow, snowbank scene).
  // Checked once per launch; December 1st to the 26th only.
  const [christmas] = useState(isChristmasSeason);
  // html.xm turns on the CSS the decorations need (lights under the header,
  // the gift that pops out from behind FIRE).
  useEffect(() => {
    document.documentElement.classList.toggle("xm", christmas);
  }, [christmas]);
  // A bat (Halloween) or a gift (Christmas) pops out from behind FIRE when a
  // session ends.
  const [fireBat, setFireBat] = useState(0);
  const wasHeating = useRef(false);
  useEffect(() => {
    if ((halloween || christmas) && wasHeating.current && !state.heating && state.connected) setFireBat(n => n + 1);
    wasHeating.current = state.heating;
  }, [halloween, christmas, state.heating, state.connected]);
  const [localShutoff, setLocalShutoff] = useState(0);

  // SW2-261202+ keeps the °F/°C setting on the rig itself (its own screen
  // follows it), so the toggle follows the rig and changing it changes the
  // rig. Older firmware: the toggle is app-only, as before.
  const rigHasUnit = state.connected && isDec2026(firmwareDate(state.linkFirmware));
  const rigUnitKnown = rigHasUnit && state.a9ReceivedCount > 0;
  useEffect(() => {
    if (rigUnitKnown) setUseCelsius(state.rigUnit === "C");
  }, [rigUnitKnown, state.rigUnit]);
  const chooseUnit = useCallback((celsius: boolean) => {
    setUseCelsius(celsius);
    if (rigHasUnit) setRigUnit(celsius ? "C" : "F");
  }, [rigHasUnit, setRigUnit]);

  // Keep local target in sync when not editing or holding +/-
  useEffect(() => {
    if (!isTargetFocused.current && !isHoldingTemp.current && !tempHoldCooldown.current) {
      const displayTarget = useCelsius ? fToC(state.targetTemp) : state.targetTemp;
      setLocalTarget(displayTarget > 0 ? displayTarget.toString() : "");
    }
  }, [state.targetTemp, useCelsius]);

  // Keep local brightness/shutoff in sync from device (when not active)
  useEffect(() => {
    if (!stealthFireEnabled) setLocalBrightness(state.brightness);
  }, [state.brightness, stealthFireEnabled]);
  useEffect(() => { setLocalShutoff(state.autoShutOff); }, [state.autoShutOff]);

  useEffect(() => {
    if (state.brightness > 0) lastLitBrightness.current = state.brightness;
  }, [state.brightness]);

  // Stealth brightness restore on heat-end is handled in bluetooth.ts service directly,
  // so it also works when firing from the physical device button.

  // Applying Advanced Stealth.
  //
  // The toggle used to do this itself, which stopped working the moment the
  // setting started persisting: a restored "on" has no toggle press behind
  // it, the service's stealth flag resets with the page, and the rig comes
  // back up at whatever brightness it was left at. So the toggle now only
  // records the choice and this is the single place that acts on it, on a
  // press and on a connect alike.
  //
  // The ref is null until this connection has been dealt with, so connecting
  // with stealth OFF doesn't push a brightness nobody asked for.
  const stealthAppliedRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!state.connected) { stealthAppliedRef.current = null; return; }

    setStealthMode(stealthFireEnabled);
    if (stealthAppliedRef.current === stealthFireEnabled) return;

    const firstTouch = stealthAppliedRef.current === null;
    stealthAppliedRef.current = stealthFireEnabled;

    if (stealthFireEnabled) {
      stealthPrevBrightness.current = lastLitBrightness.current;
      setBrightness(0);
    } else if (!firstTouch) {
      setBrightness(stealthPrevBrightness.current);
    }
  }, [state.connected, stealthFireEnabled, setStealthMode, setBrightness]);

  const formatTemp = useCallback(
    (tempF: number) => (useCelsius ? fToC(tempF) : tempF),
    [useCelsius]
  );
  const unitStr = useCelsius ? "C" : "F";
  const isConnected = state.connected;

  // Per-profile fire-button / active-pill color (single source: profileColors.ts).
  // Exposed as CSS custom properties on .container so fire button + profile pills
  // share one mapping and can't drift out of sync.
  const pc = profileColor(state.profile);
  const containerStyle = {
    "--profile-fill": pc.fill,
    "--profile-text": pc.text,
  } as CSSProperties;

  // ---- Actions ----
  const handleFire = useCallback(() => {
    if (bluetoothService.getState().heating) {
      stopHeat();
    } else if (stealthFireEnabled) {
      stealthFire();
    } else {
      startHeat();
    }
  }, [stealthFireEnabled, startHeat, stopHeat, stealthFire]);



  const handleSetTempDirect = useCallback(async (val: string) => {
    const v = useCelsius ? parseFloat(val.replace(",", ".")) : parseInt(val);
    if (isNaN(v)) return;
    const inF = useCelsius ? Math.round((v * 9) / 5 + 32) : v;
    await setTemperature(Math.max(250, Math.min(650, inF)));
  }, [useCelsius, setTemperature]);

  const cancelTempHold = useCallback(() => {
    if (tempHoldTimer.current !== null) {
      clearTimeout(tempHoldTimer.current);
      tempHoldTimer.current = null;
    }
    isHoldingTemp.current = false;
    // Final write so device matches display
    if (tempHoldLastVal.current > 0) {
      setTemperature(tempHoldLastVal.current);
      tempHoldLastVal.current = 0;
    }
    // Block sync for 400ms so stale a9 echoes settle before they can overwrite localTarget
    tempHoldCooldown.current = true;
    if (tempHoldCooldownTimer.current !== null) clearTimeout(tempHoldCooldownTimer.current);
    tempHoldCooldownTimer.current = window.setTimeout(() => {
      tempHoldCooldown.current = false;
      tempHoldCooldownTimer.current = null;
    }, 400);
  }, [setTemperature]);

  // A +/- press-and-hold still going when a session starts stops right there,
  // with no final write: the target must not change mid-session.
  useEffect(() => {
    if (!state.heating) return;
    if (tempHoldTimer.current !== null) {
      clearTimeout(tempHoldTimer.current);
      tempHoldTimer.current = null;
    }
    isHoldingTemp.current = false;
    tempHoldLastVal.current = 0;
  }, [state.heating]);

  // tempHoldCur is in the unit on screen, so in °C each step is exactly 1°C.
  // Stepping in °F and showing it rounded to °C left most single taps with
  // nothing visible to show for it, and since every press re-seeds from the
  // shown °C, "-" could get stuck on the same number for good.
  const tempHoldStep = useCallback((dir: number) => {
    // 300-650°F, the same range in °C kept inside it (149-343°C).
    const lo = useCelsius ? Math.ceil(((300 - 32) * 5) / 9) : 300;
    const hi = useCelsius ? Math.floor(((650 - 32) * 5) / 9) : 650;
    const display = Math.max(lo, Math.min(hi, tempHoldCur.current + dir));
    tempHoldCur.current = display;
    const clamped = useCelsius ? Math.round((display * 9) / 5 + 32) : display;
    tempHoldLastVal.current = clamped;
    setLocalTarget(display.toString());
    const now = Date.now();
    if (now - tempHoldLastWrite.current >= 80) {
      setTemperature(clamped);
      tempHoldLastWrite.current = now;
    }
  }, [useCelsius, setTemperature]);

  const startTempHold = useCallback((dir: number) => {
    cancelTempHold();
    isHoldingTemp.current = true;
    // Seed from the value on screen, in the unit on screen.
    const seed = useCelsius ? parseFloat(localTarget) : parseInt(localTarget);
    tempHoldCur.current = isNaN(seed)
      ? (useCelsius ? fToC(state.targetTemp) : state.targetTemp)
      : seed;
    tempHoldLastWrite.current = 0;
    tempHoldStep(dir);

    const startTime = Date.now();
    const HOLD_INITIAL_DELAY = 350;
    const HOLD_INTERVAL_START = 180;
    const HOLD_INTERVAL_MIN = 50;
    const HOLD_ACCEL_DURATION = 2000;

    const scheduleNext = () => {
      if (!isHoldingTemp.current) return;
      const elapsed = Date.now() - startTime;
      const t = Math.min(1, elapsed / HOLD_ACCEL_DURATION);
      const interval = HOLD_INTERVAL_START - (HOLD_INTERVAL_START - HOLD_INTERVAL_MIN) * t;
      tempHoldStep(dir);
      tempHoldTimer.current = window.setTimeout(scheduleNext, interval);
    };

    tempHoldTimer.current = window.setTimeout(scheduleNext, HOLD_INITIAL_DELAY);
  }, [cancelTempHold, tempHoldStep, localTarget, useCelsius, state.targetTemp]);

  /* --- device name (d1/d2 rename) --------------------------------------- */

  const [deviceNameInput, setDeviceNameInput] = useState("");
  const [deviceNameSaving, setDeviceNameSaving] = useState(false);
  const [deviceNameSaved, setDeviceNameSaved] = useState(false);

  // Prefill with whatever the rig currently calls itself. Runs on connect
  // rather than on every render so typing is never clobbered mid-edit.
  useEffect(() => {
    if (!isConnected) {
      setDeviceNameInput("");
      return;
    }
    let cancelled = false;
    getDeviceName().then((n) => {
      if (!cancelled && n) setDeviceNameInput(n);
    });
    return () => { cancelled = true; };
  }, [isConnected, getDeviceName]);

  const handleSaveDeviceName = useCallback(async () => {
    const next = deviceNameInput.trim().slice(0, 29);
    if (!next) return;
    setDeviceNameSaving(true);
    const ok = await setDeviceName(next);
    setDeviceNameSaving(false);
    if (ok) {
      setDeviceNameSaved(true);
      window.setTimeout(() => setDeviceNameSaved(false), 2000);
    }
  }, [deviceNameInput, setDeviceName]);

  /* --- social sync ------------------------------------------------------- */

  // Manual "update my stats" from the Social tab. Forces past the dirty check
  // and the five minute floor that the background loop respects.
  //
  // Everything the sync needs (stats, serial, name) comes from ONE getState()
  // snapshot of the current connection, and the connection id is checked again
  // before each write. Nothing is read from "whatever rig was here last".
  const handleSyncNow = useCallback(async () => {
    const { syncDevice } = await import('./services/socialSync');
    const snap = bluetoothService.getState();
    const conn = snap.connectionId;
    const res = await syncDevice(snap, {
      force: true,
      stillCurrent: () => bluetoothService.getState().connectionId === conn,
    });
    if (!res.synced && res.reason === 'not-yours') {
      setRigPrompt({ connection: conn, name: snap.linkName, type: snap.deviceType as 'switch2' | 'switchgo', serial: snap.linkSerial! });
      throw new Error("This rig isn't on your profile yet.");
    }
    if (!res.synced && (res.reason === 'not-ready' || res.reason === 'rig-changed')) {
      throw new Error("The rig is still sending its data. Give it a few seconds and try again.");
    }
  }, []);

  // "Fix stats" on one of your rigs: overwrites that slot's stored counters
  // with what the connected rig reports, keeping weekly and monthly history.
  const handleRepairStats = useCallback(async (slotId: string) => {
    const { repairStats } = await import('./services/socialSync');
    const snap = bluetoothService.getState();
    const conn = snap.connectionId;
    await repairStats(snap, slotId, () => bluetoothService.getState().connectionId === conn);
  }, []);

  // Publishes stats and profiles while Social is on. Dynamically imported so
  // a user who never opted in downloads none of it, and reads fresh state via
  // getState() rather than closing over `state` — otherwise the effect would
  // tear down and rebuild its interval on every temperature tick.
  useEffect(() => {
    if (!readSocialEnabled() || !isConnected) return;

    let cancelled = false;

    const push = async () => {
      try {
        const { syncDevice } = await import('./services/socialSync');
        if (cancelled) return;
        const snap = bluetoothService.getState();
        const conn = snap.connectionId;
        await syncDevice(snap, {
          stillCurrent: () => !cancelled && bluetoothService.getState().connectionId === conn,
        });
      } catch {
        // Offline, project asleep, or signed out. None of that is worth
        // interrupting the controller over — the next tick tries again.
      }
    };

    push();
    const timer = window.setInterval(push, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // profileCustomCurves is a dependency because curve echoes land after
    // the a3 burst. Without it the first push would go out curve-less and
    // nothing would ever re-run to correct it.
  }, [isConnected, state.connectionId, state.stats, state.linkA3, state.linkSerial,
      state.postConnectSyncing, state.profileCustomCurves, rigClaimTick]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (tempHoldTimer.current !== null) clearTimeout(tempHoldTimer.current);
      if (tempHoldCooldownTimer.current !== null) clearTimeout(tempHoldCooldownTimer.current);
    };
  }, []);

  // Records the choice only; the effect above is what talks to the rig.
  const handleToggleStealthFire = useCallback((checked: boolean) => {
    setStealthFireEnabled(checked);
    writeAppSetting('advancedStealth', checked);
  }, []);

  const handleBrightnessChange = useCallback(async (val: number) => {
    if (!stealthFireEnabled) await setBrightness(val);
  }, [stealthFireEnabled, setBrightness]);

  const handleCleanStart = useCallback(async () => {
    await startClean();
    setCleaningActive(true);
    setCleanCountdown(null);
  }, [startClean]);

  const handleCleanCancel = useCallback(async () => {
    await stopClean();
    setCleaningActive(false);
    setCleanCountdown(null);
    setShowCleanModal(false);
  }, [stopClean]);




  // The connect screen's Switch 2 / Switch Go buttons: straight to the
  // browser's pairing prompt. The background scan pauses while the prompt is
  // up, and restarts if nothing connected.
  const handleDirectConnect = useCallback(async (deviceType: 'switch2' | 'switchgo') => {
    bluetoothService.stopBackgroundScan();
    await connect(deviceType);
    if (!bluetoothService.getState().connected && autoConnect) {
      bluetoothService.startBackgroundScan();
    }
  }, [connect, autoConnect]);

  // ---- Profile loading overlay ----
  // True from connect until ALL fresh init packets have arrived:
  //   - a9ReceivedCount >= 1 : settings/profile/holdtime known
  //   - a3ReceivedCount >= 5 : all 5 profile temps received
  // OR 8s safety timeout.
  const [profilesLoading, setProfilesLoading] = useState(false);
  const profilesLoadingTimeoutRef = useRef<number | null>(null);

  // Increment every time we go from disconnected→connected; used to tell DeviceCurvePanel
  // to re-sync from device on each new connection.
  const connectionKeyRef = useRef(0);
  const [connectionKey, setConnectionKey] = useState(0);

  // Start loading state as soon as connecting begins, keep it until profiles arrive
  useEffect(() => {
    if (connecting) {
      // BLE handshake in progress — show overlay immediately
      setProfilesLoading(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connecting]);

  useEffect(() => {
    if (state.connected) {
      connectionKeyRef.current += 1;
      setConnectionKey(connectionKeyRef.current);
      setProfilesLoading(true);
      if (profilesLoadingTimeoutRef.current) clearTimeout(profilesLoadingTimeoutRef.current);
      profilesLoadingTimeoutRef.current = window.setTimeout(() => {
        setProfilesLoading(false);
      }, 8000);
    } else if (!connecting) {
      // Only clear when truly disconnected (not mid-connect)
      setProfilesLoading(false);
      if (profilesLoadingTimeoutRef.current) {
        clearTimeout(profilesLoadingTimeoutRef.current);
        profilesLoadingTimeoutRef.current = null;
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.connected, connecting]);

  // Clear loading once all 5 profile temps (a3) AND status packet (a9) have arrived
  useEffect(() => {
    if (profilesLoading && state.a9ReceivedCount >= 1 && state.a3ReceivedCount >= 5) {
      if (profilesLoadingTimeoutRef.current) {
        clearTimeout(profilesLoadingTimeoutRef.current);
        profilesLoadingTimeoutRef.current = null;
      }
      setProfilesLoading(false);
    }
  }, [state.a9ReceivedCount, state.a3ReceivedCount, profilesLoading]);

  /* --- app settings on the account -------------------------------------- */

  // Pushes a changed setting up, debounced.
  //
  // The debounce is for the low power slider, which fires on every step: a
  // drag from 20 to 45 is twenty-five changes and would be twenty-five
  // writes. Everything else here is a single checkbox and would be fine
  // without it.
  //
  // Failures are swallowed on purpose. This is a backup of settings that are
  // already saved on the phone, so a failed push costs nothing until the next
  // one — and the next change sends the whole set again, so it self-heals.
  const settingsPushTimer = useRef<number | null>(null);
  const settingsPushPending = useRef<AppSettings | null>(null);

  const scheduleSettingsPush = useCallback((settings: AppSettings) => {
    if (!readSocialEnabled() || !readSettingsSyncEnabled()) return;

    settingsPushPending.current = settings;
    if (settingsPushTimer.current !== null) clearTimeout(settingsPushTimer.current);
    settingsPushTimer.current = window.setTimeout(() => {
      settingsPushTimer.current = null;
      const payload = settingsPushPending.current;
      settingsPushPending.current = null;
      if (!payload) return;
      import('./services/socialSettings')
        .then((m) => m.pushAppSettings(payload))
        .catch(() => { /* offline or asleep; the next change re-sends */ });
    }, 1500);
  }, []);

  useEffect(() => () => {
    if (settingsPushTimer.current !== null) clearTimeout(settingsPushTimer.current);
  }, []);

  // One listener for both directions. A local change is a push; a pull being
  // applied is React state catching up, and must NOT push — otherwise
  // applying what the account just sent writes it straight back.
  useEffect(() => subscribeAppSettings((s, origin) => {
    if (origin === 'local') {
      scheduleSettingsPush(s);
      return;
    }

    setAutoConnect(s.autoConnect);
    bluetoothService.setAutoConnectEnabled(s.autoConnect);
    if (s.autoConnect) bluetoothService.startBackgroundScan();
    else bluetoothService.stopBackgroundScan();

    setLowBatteryEnabled(s.lowBatteryEnabled);
    setLowBatteryThreshold(s.lowBatteryThreshold);
    setLowBatteryDismissed(s.lowBatteryDismissed);
    setStealthFireEnabled(s.advancedStealth);
    setShowNativePromo(!isNativeApp && isAndroid && !s.nativePromoDismissed);
  }), [scheduleSettingsPush, isAndroid, isNativeApp]);

  // Pull on load, and again whenever the Social overlay closes, since that is
  // where signing in happens.
  //
  // The account wins. That is the point of the feature: what it holds is what
  // a phone gets back after clearing site data or reinstalling. It costs
  // nothing in the normal case because a local change has already pushed, so
  // a pull only ever hands back what this phone last set. The one case where
  // it really overwrites is a change made on a phone that was offline while
  // another phone changed the same setting.
  //
  // An account with no row yet returns null and nothing is applied — the
  // phone keeps what it has, and the first local change puts it up there.
  useEffect(() => {
    if (!socialOn || !readSettingsSyncEnabled()) return;
    let cancelled = false;

    (async () => {
      try {
        const { fetchAppSettings } = await import('./services/socialSettings');
        const remote = await fetchAppSettings();
        if (cancelled || !remote) return;
        applyRemoteSettings(remote);
      } catch {
        // Signed out, offline, or the free project is asleep. The phone keeps
        // its own settings, which is the right answer to all three.
      }
    })();

    return () => { cancelled = true; };
  }, [socialOn, socialVisit]);

  /* --- profile names (Social) ------------------------------------------ */

  // A name per profile per rig, kept on the Social account. Only exists for
  // someone with Social on; nothing below loads or fetches anything otherwise.
  const [rigNames, setRigNames] = useState<RigNames | null>(null);
  const rigNamesRef = useRef(rigNames);
  useEffect(() => { rigNamesRef.current = rigNames; }, [rigNames]);

  // Five a3 packets means the connect burst is in, including the c3 serial,
  // which arrives before them. Matching a slot any earlier would go by the
  // serial cached from the last rig of this type, or by the name alone, and
  // could hand a second rig of the same model the wrong slot.
  const namesWanted = socialOn && isConnected && state.deviceType !== null
    && state.linkA3 >= 5;

  useEffect(() => {
    const type = state.deviceType;
    if (!namesWanted || !type) return;
    const connection = connectionKey;
    let cancelled = false;

    (async () => {
      try {
        const svc = await import('./services/socialProfileNames');
        if (cancelled) return;
        if (!(await svc.profileNamesAvailable())) {
          if (!cancelled) setRigNames(null);
          return;
        }
        // This connection's identity only, never a saved copy from the last rig.
        const snap = bluetoothService.getState();
        const serial = snap.linkSerial;
        const deviceName = snap.linkName;
        if (!serial) return; // no serial yet: the effect re-runs when c3 lands

        // The local copy first, so the names are up before the account answers.
        const cacheKey = svc.profileNamesCacheKey(type, serial, deviceName);
        const cached = svc.readCachedProfileNames(cacheKey);
        setRigNames((prev) =>
          prev && prev.connection === connection
            ? { ...prev, status: 'loading' }
            : {
                connection,
                deviceId: cached?.deviceId ?? null,
                cacheKey,
                names: cached?.names ?? emptyProfileNames(),
                status: 'loading',
              });

        const loaded = await svc.loadProfileNames(type, serial, deviceName);
        if (cancelled) return;
        // Not on the account (yet): no names, and nothing gets created.
        if (!loaded) { setRigNames(null); return; }
        setRigNames({ connection, ...loaded, status: 'ready' });
      } catch {
        // Offline, the free project asleep, or the account at its rig limit.
        // Whatever is showing stays up, read-only.
        if (!cancelled) {
          setRigNames((prev) =>
            prev && prev.connection === connection ? { ...prev, status: 'offline' } : prev);
        }
      }
    })();

    return () => { cancelled = true; };
  }, [namesWanted, state.deviceType, connectionKey, socialVisit, state.linkSerial, rigClaimTick]);

  // Only names that belong to this connection. Anything older is a rig that
  // has since disconnected, or a different rig altogether.
  const shownNames = namesWanted && rigNames?.connection === connectionKey ? rigNames : null;

  // Remote control (Social > Profile > Advanced). Off unless switched on for
  // this device. Every command goes through runRemote, which allows exactly
  // what the buttons allow right now; these are the same calls they make.
  const remote = useRemoteControl({
    socialOn,
    stealth: stealthFireEnabled,
    cleaning: cleaningActive,
    holdDurations,
    profileNames: shownNames?.names ?? null,
    actions: {
      startHeat, stopHeat, stealthFire, addTime, setProfile, setTemperature,
      setProfileTemperature, setHeatMode, setProfileMode,
      setHoldTime: (s: number, p: number) => setHoldTime(s, p),
      updateHoldDuration,
      setCustomCurve, setProfileCustomCurve, setLightMode,
      setBrightness, setHaptic, setAutoShutOff, nudgeTemp,
      setStealth: handleToggleStealthFire,
    },
  });

  // Optimistic: the field shows the new name straight away and only goes back
  // if the account refuses it.
  const handleSaveProfileName = useCallback(async (profile: number, name: string) => {
    const rig = rigNamesRef.current;
    if (!rig || !rig.deviceId || rig.status !== 'ready') {
      throw new Error("Profile names can't be saved right now.");
    }
    const { connection, deviceId, cacheKey } = rig;
    const before = profileNameOf(rig.names, profile);
    const put = (value: string | null) => setRigNames((prev) => {
      if (!prev || prev.connection !== connection || prev.deviceId !== deviceId) return prev;
      const names = [...prev.names];
      names[profile - 1] = value;
      return { ...prev, names };
    });

    put(normalizeProfileName(name) || null);
    try {
      const svc = await import('./services/socialProfileNames');
      put(await svc.saveProfileName({ deviceId, cacheKey }, profile, name));
    } catch (e) {
      put(before);
      throw e;
    }
  }, []);

  // Skrunkle support modal: once ever, after the app has been useful a few
  // times (SUPPORT_AFTER_SESSIONS finished sessions) rather than on first
  // launch, before anyone has even connected. Waits for the update and
  // native-app popups so they never stack, and never opens mid-session.
  const [showSkrunkleModal, setShowSkrunkleModal] = useState(false);
  const [sessionsDone, setSessionsDone] = useState(readSessionsDone);
  const sessionWasHeating = useRef(false);
  useEffect(() => {
    if (sessionWasHeating.current && !state.heating && state.connected) {
      setSessionsDone((n) => {
        const next = n + 1;
        try { localStorage.setItem('switch2_sessions_done', String(next)); } catch { /* private mode */ }
        return next;
      });
    }
    sessionWasHeating.current = state.heating;
  }, [state.heating, state.connected]);
  useEffect(() => {
    if (sessionsDone < SUPPORT_AFTER_SESSIONS || state.heating || updateInfo || showNativePromo) return;
    if (readAppSettings().skrunkleShown !== null) return;
    const t = window.setTimeout(() => setShowSkrunkleModal(true), 1500);
    return () => window.clearTimeout(t);
  }, [sessionsDone, state.heating, updateInfo, showNativePromo]);
  const dismissSkrunkle = (support: boolean) => {
    writeAppSetting('skrunkleShown', support ? 'yes' : 'no');
    setShowSkrunkleModal(false);
  };

  // "Is this your rig?" With Social on, a rig that isn't on the profile is
  // asked about once per connection instead of being added on its own (which
  // is how friends' rigs used to end up in people's stats).
  const [rigPrompt, setRigPrompt] = useState<{
    connection: number; name: string | null; type: 'switch2' | 'switchgo'; serial: string;
  } | null>(null);
  const rigCheckedRef = useRef<number | null>(null);
  useEffect(() => {
    const snap = bluetoothService.getState();
    if (!socialOn || !isConnected || state.postConnectSyncing) return;
    if (state.linkA3 < 5 || !snap.linkSerial || !snap.deviceType) return;
    const conn = snap.connectionId;
    if (rigCheckedRef.current === conn) return;
    rigCheckedRef.current = conn;
    let cancelled = false;
    (async () => {
      try {
        const [{ getSupabase, isSocialConfigured }, devices] = await Promise.all([
          import('./services/supabase'),
          import('./services/socialDevices'),
        ]);
        if (!isSocialConfigured()) return;
        const sb = await getSupabase();
        if (!(await sb.auth.getSession()).data.session) return;
        const type = snap.deviceType as 'switch2' | 'switchgo';
        if (await devices.isRigIgnored(snap.linkSerial)) return;
        if (await devices.ownedDevice(snap.linkName, type, snap.linkSerial)) return;
        if (cancelled || bluetoothService.getState().connectionId !== conn) return;
        setRigPrompt({ connection: conn, name: snap.linkName, type, serial: snap.linkSerial! });
      } catch {
        // Offline or asleep: ask on the next connection instead.
        rigCheckedRef.current = null;
      }
    })();
    return () => { cancelled = true; };
  }, [socialOn, isConnected, state.connectionId, state.linkA3, state.linkSerial, state.postConnectSyncing]);

  // The popup belongs to the connection it was asked on.
  useEffect(() => {
    if (rigPrompt && (!isConnected || state.connectionId !== rigPrompt.connection)) setRigPrompt(null);
  }, [rigPrompt, isConnected, state.connectionId]);

  const [rigClaiming, setRigClaiming] = useState(false);
  const answerRigPrompt = useCallback(async (answer: 'yes' | 'no' | 'never') => {
    const rig = rigPrompt;
    if (!rig) return;
    const devices = await import('./services/socialDevices');
    if (answer !== 'yes') {
      await devices.ignoreRig(rig.serial, answer === 'never');
      setRigPrompt(null);
      return;
    }
    setRigClaiming(true);
    try {
      await devices.claimRig(rig.name, rig.type, rig.serial);
      setRigPrompt(null);
      setRigClaimTick((t) => t + 1);
      // First upload straight away, past the five minute floor.
      const { syncDevice } = await import('./services/socialSync');
      const snap = bluetoothService.getState();
      if (snap.connectionId === rig.connection) {
        await syncDevice(snap, {
          force: true,
          stillCurrent: () => bluetoothService.getState().connectionId === rig.connection,
        }).catch(() => {});
      }
    } catch {
      // Offline, or the account is at its rig limit. The popup stays so they can retry.
    } finally {
      setRigClaiming(false);
    }
  }, [rigPrompt]);

  const profileLoadCount = Math.min(state.a3ReceivedCount, 5);

  // ---- Derived display values ----
  const batteryColor = !isConnected ? '' : state.charging ? '#22c55e' : state.battery <= 15 ? '#ef4444' : state.battery <= 33 ? '#f97316' : '#22c55e';

  const countdownText = state.heating && state.countdown > 0 ? `${state.countdown}s remaining` : "";
  // Prefer profileModes[profile] (updated by a5 per profile) over heatMode to avoid
  // stale display when switching to a profile not yet confirmed by a5 this session.
  const activeMode = state.profileModes[state.profile] ?? state.heatMode;
  const isMode = (m: "steady" | "ascent" | "descent" | "hill" | "valley" | "custom") =>
    activeMode === ({ steady: 0xa1, ascent: 0xb1, descent: 0xc1, hill: 0xe1, valley: 0xd1, custom: 0xf1 }[m]);
  // Idle: +/- change the profile's target, hidden (space kept) in Custom,
  // where the curve sets the temp.
  // Firing: SW2-261202+ has quick adjust, so +/- shift the running session
  // 5 °F at a time (to ±50 °F, Custom included: the whole curve moves), the
  // same as the official app and the rig's own buttons. Older firmware has no
  // such thing, so they stay hidden while firing: changing the target
  // mid-session upsets it.
  const quickAdjust = state.heating && isDec2026(firmwareDate(state.linkFirmware));
  const hideTempAdjust = state.heating ? !quickAdjust : isMode("custom");
  const canNudgeDown = quickAdjust && !state.holdActive && state.tempOffset > -NUDGE_MAX_F;
  const canNudgeUp = quickAdjust && !state.holdActive && state.tempOffset < NUDGE_MAX_F;
  const offsetText = (() => {
    if (!quickAdjust || !state.tempOffset) return "";
    // In °C the official app shows each 5 °F step to the nearest 0.5 °C:
    // +3, +5.5, +8.5, +11, +14, +16.5 ... and the same going down.
    const v = useCelsius ? Math.round(state.tempOffset * 5 / 9 * 2) / 2 : state.tempOffset;
    return `${v > 0 ? "+" : "\u2212"}${Math.abs(v)}°${useCelsius ? "C" : "F"}`;
  })();

  return (
    <>
      {/* Profile loading + post-connect syncing overlay */}
      {(profilesLoading || state.postConnectSyncing) && (
        <div className="profiles-loading-overlay" aria-busy="true" aria-label="Loading profiles">
          <div className="profiles-loading-box">
            {connecting && !state.connected ? (
              <>
                <div className="profiles-loading-title">Connecting…</div>
                <div className="profiles-loading-bar-track">
                  <div className="profiles-loading-bar-fill profiles-loading-bar-indeterminate" />
                </div>
              </>
            ) : state.postConnectSyncing ? (
              <>
                <div className="profiles-loading-title">Syncing</div>
                <div className="profiles-loading-bar-track">
                  <div className="profiles-loading-bar-fill profiles-loading-bar-indeterminate" />
                </div>
                <div className="profiles-loading-count">Please wait…</div>
              </>
            ) : state.a3ReceivedCount >= 5 && state.a9ReceivedCount < 1 ? (
              <>
                <div className="profiles-loading-title">Waiting for device status…</div>
                <div className="profiles-loading-bar-track">
                  <div className="profiles-loading-bar-fill" style={{ width: '100%' }} />
                </div>
                <div className="profiles-loading-count">Syncing</div>
              </>
            ) : (
              <>
                <div className="profiles-loading-title">{halloween ? "Brewing\u2026" : "Loading profiles"}</div>
                <div className="profiles-loading-bar-track">
                  <div
                    className="profiles-loading-bar-fill"
                    style={{ width: `${(profileLoadCount / 5) * 100}%` }}
                  />
                </div>
                <div className="profiles-loading-count">{profileLoadCount} / 5</div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Device Bar */}
      <div className="device-bar">
        <div className="device-bar-left">
          <span className="device-name-label">{christmas && <img className="xm-tree" src={xmasTreeUrl} alt="" aria-hidden="true" width={13} height={16} draggable={false} />}Skrunks{halloween && <span className="hw-pumpkin" aria-hidden="true">🎃</span>} <span className="device-name-sub">Switch Controller</span></span>
        </div>
        <div className="device-bar-right">
          {/* One icon set, no labels: titles carry the names. Share and Buy Me
              a Dab moved in here from their own coloured pills. */}
          <div className="bar-icons">
            <button className={`bar-icon${drawerOpen ? ' open' : ''}`} onClick={() => { setDrawerOpen(o => !o); setStatsOpen(false); setLightOpen(false); }} title="Settings" aria-label="Settings" data-sheet-toggle="">
              <IconSettings />
            </button>
            <button className={`bar-icon${lightOpen ? ' open' : ''}`} onClick={() => { setLightOpen(o => !o); setDrawerOpen(false); setStatsOpen(false); }} title="Light settings" aria-label="Light settings" data-sheet-toggle="">
              <IconLight />
            </button>
            <button className={`bar-icon${statsOpen ? ' open' : ''}`} onClick={() => { setStatsOpen(o => !o); setDrawerOpen(false); setLightOpen(false); }} title="Stats" aria-label="Stats" data-sheet-toggle="">
              <IconStats />
            </button>
          </div>

          {/* Labelled, unlike the three icons above: these are the two people
              were missing. Labels drop on narrow screens; the tinted fill
              keeps them easy to spot. */}
          <button className={`bar-btn${shareOpen ? ' open' : ''}`} onClick={() => setShareOpen(true)} disabled={!isConnected} title="Share profiles" aria-label="Share profiles">
            <IconShare /><span className="bar-btn-label">Share profiles</span>
          </button>
          <button className="bar-btn bar-btn-donate" onClick={handleDonateClick} title="Buy me a dab" aria-label="Buy me a dab">
            <IconDonate /><span className="bar-btn-label">Buy me a dab</span>
          </button>

          {/* Names the rig and its battery once one is connected: green, orange
              at 33% and below, red at 15% and below, green while charging.
              Disconnected there is nothing here: the two big buttons on the
              connect screen are the way in. */}
          {isConnected && (
            <div className="conn-chip connected">
              <span className="conn-dot" />
              <span className="conn-name">{state.deviceType === 'switchgo' ? 'Switch Go' : 'Switch 2'}</span>
              <span className="conn-batt" style={{ color: batteryColor }}>
                {state.charging ? '\u26A1' : ''}{state.battery}%
              </span>
            </div>
          )}
          {isConnected && (
            <button className="bar-btn bar-btn-disconnect" onClick={disconnect} title="Disconnect" aria-label="Disconnect">
              <IconPower /><span className="bar-btn-label">Disconnect</span>
            </button>
          )}
        </div>
        {christmas && <ChristmasLights />}
      </div>

      {/* Settings */}
      {drawerOpen && (
        <Sheet title="Settings" onClose={closeDrawer}>
          <div className="set-group-label">This rig</div>
          {!isConnected ? (
            <p className="sheet-hint">Connect a rig to change its settings.</p>
          ) : (
            <>
              <label className="set-row">
                <span className="set-row-label">Haptics</span>
                <span className="toggle-switch">
                  <input type="checkbox" checked={state.haptic}
                    onChange={(e) => setHaptic(e.target.checked)} />
                  <span className="toggle-slider"></span>
                </span>
              </label>
              <div className="set-row set-row-slider">
                <div className="set-row-top">
                  <span className="set-row-label">Auto off</span>
                  <NumBox value={localShutoff} min={0} max={60} unit="m" zeroLabel="Off"
                    ariaLabel="Auto off in minutes"
                    onCommit={(v) => { setLocalShutoff(v); setAutoShutOff(v); }} />
                </div>
                <input type="range" className="set-slider" min={0} max={60} aria-label="Auto off in minutes"
                  value={localShutoff}
                  onChange={(e) => setLocalShutoff(parseInt(e.target.value))}
                  onMouseUp={() => setAutoShutOff(localShutoff)}
                  onTouchEnd={() => setAutoShutOff(localShutoff)}
                  onKeyUp={() => setAutoShutOff(localShutoff)}
                />
              </div>
              <div className="set-row set-row-slider">
                <div className="set-row-top">
                  <label className="set-row-label" htmlFor="device-name-input">Device name</label>
                  <span className="set-row-sub">Up to 29 characters</span>
                </div>
                <div className="set-name">
                  <input
                    id="device-name-input"
                    className="text-input"
                    type="text"
                    value={deviceNameInput}
                    onChange={(e) => setDeviceNameInput(e.target.value.slice(0, 29))}
                    placeholder="Name your device"
                    maxLength={29}
                    disabled={deviceNameSaving}
                    {...selectAllProps}
                  />
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={handleSaveDeviceName}
                    disabled={deviceNameSaving || !deviceNameInput.trim()}
                  >
                    {deviceNameSaved ? "Saved" : deviceNameSaving ? "\u2026" : "Save"}
                  </button>
                </div>
              </div>
              <div className="set-row">
                <span className="set-row-text">
                  <span className="set-row-label">Cleaning assist</span>
                  <span className="set-row-sub">Heats the chamber to 200°F for 30s</span>
                </span>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowCleanModal(true)}>
                  <IconBroom />Open
                </button>
              </div>
            </>
          )}

          <div className="set-group-label">This app</div>
          <div className="set-row">
            <span className="set-row-label">
              Auto connect (experimental)
              <button className="info-btn" onClick={() => setShowAutoConnectInfo(true)}
                title="Why is this experimental?" aria-label="Auto connect info"><IconInfo /></button>
            </span>
            <label className="toggle-switch">
              <input type="checkbox" checked={autoConnect} aria-label="Auto connect (experimental)"
                onChange={(e) => handleAutoConnectToggle(e.target.checked)} />
              <span className="toggle-slider"></span>
            </label>
          </div>
          <label className="set-row">
            <span className="set-row-label">Low battery warning</span>
            <span className="toggle-switch">
              <input type="checkbox" checked={lowBatteryEnabled}
                onChange={(e) => handleLowBatteryToggle(e.target.checked)} />
              <span className="toggle-slider"></span>
            </span>
          </label>
          {lowBatteryEnabled && (
            <div className="set-row set-row-slider">
              <div className="set-row-top">
                <span className="set-row-label">Warn at</span>
                <span className="set-row-value">{lowBatteryThreshold}%</span>
              </div>
              <input type="range" className="set-slider" min={5} max={50} step={5} aria-label="Low battery warning level"
                value={lowBatteryThreshold}
                onChange={(e) => handleLowBatteryThresholdChange(parseInt(e.target.value))}
              />
            </div>
          )}
          {/* Web only: the homepage (downloads, FAQ). */}
          {!isNativeApp && (
            <a className="sheet-link" href="/">Apps for your phone and computer, and FAQ</a>
          )}
        </Sheet>
      )}

      {statsOpen && (
        <Sheet title="Stats" onClose={closeStats}>
          <StatsDrawer stats={state.stats} />
        </Sheet>
      )}

      {lightOpen && (
        <Sheet title="Lights" onClose={closeLight}>
          <LightDrawer
            isConnected={isConnected}
            firmware={state.linkFirmware}
            lightMode={state.lightMode}
            stealthFireEnabled={stealthFireEnabled}
            localBrightness={localBrightness}
            onBrightnessSlide={(val) => setLocalBrightness(val)}
            onBrightnessChange={handleBrightnessChange}
            onToggleStealth={handleToggleStealthFire}
            onSetLightMode={setLightMode}
          />
        </Sheet>
      )}

      {/* An error is a toast: it sits over the page instead of pushing it
          down, and goes away on its own. */}
      {error && (
        <div className="toast toast-error" role="alert">
          <span className="toast-text">{error}</span>
          <button className="toast-close" onClick={clearError} aria-label="Dismiss"><IconClose /></button>
        </div>
      )}
      {!isSupported && (
        <div className="banner banner-error">Web Bluetooth not supported. Use Chrome, Edge, or Bluefy on iOS.</div>
      )}

      {/* Main layout */}
      <div className="main-wrapper">

        {/* Center: Main Controls */}
        <div className="container" style={containerStyle}>

          {!isConnected ? (
            <div className="connect-empty">
              <div className="connect-empty-ring"><IconBluetooth /></div>
              <h2>{halloween ? "Summon your Switch" : "Connect your Switch"}</h2>
              <p>
                {isSupported
                  ? "Turn your rig on and pick which one it is. Your profiles and temps load as soon as it connects."
                  : "This browser can't use Bluetooth. Use Chrome or Edge, or Bluefy on iOS."}
              </p>
              {isSupported && (
                <div className="connect-empty-choices">
                  <button className="connect-empty-btn" onClick={() => handleDirectConnect('switch2')} disabled={connecting}>
                    Switch 2
                  </button>
                  <button className="connect-empty-btn" onClick={() => handleDirectConnect('switchgo')} disabled={connecting}>
                    Switch Go
                  </button>
                </div>
              )}
              {connecting && <p className="connect-empty-status">Scanning{"\u2026"}</p>}
            </div>
          ) : (<>
          {/* LEFT COLUMN: info, temp, modes */}
          <div className="ls-left">
           {/* Split in two so landscape can line FIRE up against the top part
               only. The bottom part (curve panel, countdown, battery) changes
               height with the mode, and nothing above it should move when it
               does. Outside landscape both are plain centered columns. */}
           <div className="ls-top">
            {/* Profile 1-5 */}
            <div className="ctl-label">Profile</div>
            <div className="profile-toggle">
              {[1,2,3,4,5].map((p) => (
                <button key={p}
                  className={`profile-btn${state.profile === p ? " active" : ""}${(state.profile === p && profileNeedsOutline(p)) ? " profile-btn-outline" : ""}`}
                  title={profileNameOf(shownNames?.names, p) ?? undefined}
                  onClick={() => setProfile(p)} disabled={!isConnected}>
                  {p}
                </button>
              ))}
            </div>

            {/* Where the status line used to be. The fire button and the
                countdown already say whether a session is running, so the
                row is the profile's name for anyone on Social and nothing at
                all for everyone else. */}
            {shownNames && (
              <ProfileNameField
                profile={state.profile}
                name={profileNameOf(shownNames.names, state.profile)}
                status={shownNames.status}
                onSave={handleSaveProfileName}
              />
            )}
            {/* Current temperature and units on one row. */}
            <div className="temp-row">
              <div className="temp">{isConnected ? formatTemp(state.temperature) : "--"}<span className="temp-unit">°{unitStr}</span></div>
              <div className="unit-toggle">
                <button className={`unit-btn${!useCelsius ? " active" : ""}`} onClick={() => chooseUnit(false)}>°F</button>
                <button className={`unit-btn${useCelsius ? " active" : ""}`} onClick={() => chooseUnit(true)}>°C</button>
              </div>
            </div>

            {/* Target, with - and + beside it: they change the temperature,
                so they belong here rather than flanking FIRE. Custom mode
                hides them but keeps their space. */}
            <div className="target-temp">
              <button className={`temp-adjust-btn${hideTempAdjust ? " temp-adjust-placeholder" : ""}`}
                aria-hidden={hideTempAdjust || undefined}
                tabIndex={hideTempAdjust ? -1 : undefined}
                aria-label={quickAdjust ? "Lower this session 5°F" : "Lower target"}
                onPointerDown={() => { if (!state.heating) startTempHold(-1); else if (canNudgeDown) nudgeTemp(-1); }}
                onPointerUp={cancelTempHold}
                onPointerLeave={cancelTempHold}
                onPointerCancel={cancelTempHold}
                disabled={!isConnected || hideTempAdjust || (state.heating && !canNudgeDown)}>{"\u2212"}</button>
              <label className="target-mid">
              <span className="target-label">Target{offsetText && <span className="target-offset"> {offsetText}</span>}</span>
              <span className="target-val">
              {/* type=text, not number: WebKit won't select the contents of a
                  number input. Value is clamped in handleSetTempDirect. */}
              <input type="text" inputMode={useCelsius ? "decimal" : "numeric"} pattern={useCelsius ? "[0-9]*[.,]?[0-9]*" : "[0-9]*"} className={`target-input${localTarget.length > 3 ? " target-input-long" : ""}`}
                value={localTarget} disabled={!isConnected}
                {...selectAllProps}
                onFocus={(e) => { isTargetFocused.current = true; selectOnFocus(e); }}
                onBlur={() => { isTargetFocused.current = false; handleSetTempDirect(localTarget); }}
                onChange={(e) => setLocalTarget(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              />
              <span className="target-unit">°{unitStr}</span>
              </span>
              </label>
              <button className={`temp-adjust-btn${hideTempAdjust ? " temp-adjust-placeholder" : ""}`}
                aria-hidden={hideTempAdjust || undefined}
                tabIndex={hideTempAdjust ? -1 : undefined}
                aria-label={quickAdjust ? "Raise this session 5°F" : "Raise target"}
                onPointerDown={() => { if (!state.heating) startTempHold(1); else if (canNudgeUp) nudgeTemp(1); }}
                onPointerUp={cancelTempHold}
                onPointerLeave={cancelTempHold}
                onPointerCancel={cancelTempHold}
                disabled={!isConnected || hideTempAdjust || (state.heating && !canNudgeUp)}>+</button>
            </div>


            {/* Heat mode */}
            <div className="ctl-label">Heat mode</div>
            <div className="mode-toggle">
              <button className={`mode-btn steady${isMode("steady") ? " active" : ""}`}
                onClick={() => setHeatMode(0xa1)} disabled={!isConnected || state.holdActive}>
                <svg viewBox="0 0 14 10" className="mode-icon"><path d="M1 5h12" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                Steady
              </button>
              <button className={`mode-btn ascent${isMode("ascent") ? " active" : ""}`}
                onClick={() => setHeatMode(0xb1)} disabled={!isConnected || state.holdActive}>
                <svg viewBox="0 0 14 10" className="mode-icon"><path d="M1 8 L13 2" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                Ascent
              </button>
              <button className={`mode-btn descent${isMode("descent") ? " active" : ""}`}
                onClick={() => setHeatMode(0xc1)} disabled={!isConnected || state.holdActive}>
                <svg viewBox="0 0 14 10" className="mode-icon"><path d="M1 2 L13 8" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                Descent
              </button>
              <button className={`mode-btn valley${isMode("valley") ? " active" : ""}`}
                onClick={() => setHeatMode(0xd1)} disabled={!isConnected || state.holdActive}>
                <svg viewBox="0 0 14 10" className="mode-icon"><path d="M1 3 Q7 10 13 3" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                Valley
              </button>
              <button className={`mode-btn hill${isMode("hill") ? " active" : ""}`}
                onClick={() => setHeatMode(0xe1)} disabled={!isConnected || state.holdActive}>
                <svg viewBox="0 0 14 10" className="mode-icon"><path d="M1 7 Q7 0 13 7" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                Hill
              </button>
              <button className={`mode-btn custom${isMode("custom") ? " active" : ""}`}
                onClick={() => setHeatMode(0xf1)} disabled={!isConnected || state.holdActive}>Custom</button>
            </div>

           </div>

           <div className="ls-bottom">
            {/* Device custom curve editor — only shown when Custom mode is active */}
            {isMode("custom") && (
              <DeviceCurvePanel
                connectionKey={connectionKey}
                profile={state.profile}
                deviceCurve={state.customCurve ?? []}
                onApply={setCustomCurve}
                disabled={!isConnected || state.holdActive}
                useCelsius={useCelsius}
              />
            )}

            <div className="countdown">{countdownText}</div>
           </div>
          </div>

          {/* RIGHT COLUMN: fire, hold timer */}
          <div className="ls-right">
            <div className="controls">
              {fireBat > 0 && (christmas
                ? <span key={fireBat} className="fire-gift" aria-hidden="true"><img src={xmasGiftUrl} alt="" width={14} height={15} draggable={false} /></span>
                : <span key={fireBat} className="fire-bat" aria-hidden="true"><span>🦇</span></span>)}
              <div className="fire-ring-wrap">
              <FireRing heating={state.heating} countdown={state.countdown} />
              {state.heating ? (
                <div className="fire-btn-heating">
                  {state.countdown <= 80 && state.sessionExtend < state.maxExtensions && !state.sessionMaxReached && (
                    <button className="fire-btn-add-time"
                      onClick={addTime} disabled={!isConnected}>+10</button>
                  )}
                  <button className="fire-btn-stop"
                    onClick={stopHeat} disabled={!isConnected}>Stop</button>
                </div>
              ) : (
                <button className="fire-btn idle"
                  onClick={handleFire} disabled={!isConnected}>
                  Fire
                </button>
              )}
              </div>
            </div>

            {/* Both rows are always rendered, stacked in one grid cell, and
                only one is visible. The slot is then always as tall as the
                taller row, so FIRE doesn't move when switching to Custom. */}
            <div className="hold-slot">
              <div className={`hold-time-row hold-time-info${isMode("custom") ? "" : " hold-slot-hidden"}`}
                aria-hidden={!isMode("custom") || undefined}>
                <span className="hold-time-label">Hold time set by curve end point</span>
              </div>
              <div className={`hold-time-row${isMode("custom") ? " hold-slot-hidden" : ""}`}
                aria-hidden={isMode("custom") || undefined}>
                <div className="hold-time-input-row">
                  <span className="hold-time-label">Hold time</span>
                  <span className="hold-time-value num-box">
                  {/* type=text: see target-input above. Clamped in onBlur.
                      inputMode numeric opens the number pad on phones. */}
                  <input type="text" inputMode="numeric" pattern="[0-9]*" enterKeyHint="done" className="hold-time-input num-box-input" aria-label="Hold time in seconds"
                    value={localHoldDuration}
                    disabled={!isConnected || state.holdActive}
                    {...selectAllProps}
                    onFocus={(e) => { isHoldFocused.current = true; selectOnFocus(e); }}
                    onBlur={() => {
                      isHoldFocused.current = false;
                      const v = parseInt(localHoldDuration);
                      if (!isNaN(v)) {
                        const clamped = Math.max(15, Math.min(90, v));
                        updateHoldDuration(state.profile, clamped);
                        if (isConnected) setHoldTime(clamped, state.profile);
                      }
                    }}
                    onChange={(e) => setLocalHoldDuration(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                  <span className="hold-time-unit">s</span>
                  </span>
                </div>
                <input type="range" className="hold-time-slider" min={15} max={90}
                  value={currentHoldDuration}
                  disabled={!isConnected || state.holdActive}
                  onChange={(e) => {
                    const val = parseInt(e.target.value);
                    updateHoldDuration(state.profile, val);
                    if (holdWriteDebounce.current) clearTimeout(holdWriteDebounce.current);
                    holdWriteDebounce.current = window.setTimeout(() => {
                      if (isConnected) setHoldTime(val, state.profile);
                    }, 400);
                  }}
                />
              </div>
            </div>

          </div>
          </>)}

        </div>

      </div>



      {/* Is this your rig? */}
      {rigPrompt && !showSkrunkleModal && (
        <Dialog
          title="Is this your rig?"
          onClose={rigClaiming ? undefined : () => answerRigPrompt('no')}
          keepOnBackdrop
          stackActions
          actions={<>
            <button className="btn btn-primary" disabled={rigClaiming} onClick={() => answerRigPrompt('yes')}>
              {rigClaiming ? 'Adding\u2026' : 'Yes'}
            </button>
            <div className="dialog-actions">
              <button className="btn btn-secondary" disabled={rigClaiming} onClick={() => answerRigPrompt('no')}>
                No
              </button>
              <button className="btn btn-secondary" disabled={rigClaiming} onClick={() => answerRigPrompt('never')}>
                Don't ask for this rig
              </button>
            </div>
          </>}
        >
          <p className="dialog-body">
            <strong>{rigPrompt.name || (rigPrompt.type === 'switchgo' ? 'Switch Go' : 'Switch 2')}</strong>
            <br />
            Yes adds its sessions to your stats.
          </p>
        </Dialog>
      )}

      {/* Skrunkle support popup. Lowercase on purpose: it's skrunkle talking. */}
      {showSkrunkleModal && (
        <Dialog
          title="support skrunkle?"
          onClose={() => dismissSkrunkle(false)}
          keepOnBackdrop
          actions={<>
            <button
              className="btn btn-primary"
              onClick={() => {
                dismissSkrunkle(true);
                // Defer until overlay is removed from DOM, then click the real BMC button
                setTimeout(() => { void openSupport(); }, 0);
              }}
            >
              buy skrunkle a dab
            </button>
            <button className="btn btn-danger" onClick={() => dismissSkrunkle(false)}>
              no i hate skrunkle
              <img className="btn-img" src="./angry.webp" alt="" />
            </button>
          </>}
        >
          <p className="dialog-body">
            This app was made for free by skrunkle. Want to show some love?
          </p>
        </Dialog>
      )}

      {/* Native app promo for Android users */}
      {showNativePromo && (
        <Dialog
          title="Get the native app"
          onClose={dismissNativePromo}
          keepOnBackdrop
          actions={<>
            <a className="btn btn-primary" href={latestApkUrl} onClick={dismissNativePromo}>
              Download latest
            </a>
            <button className="btn btn-secondary" onClick={dismissNativePromo}>
              Not now
            </button>
          </>}
        >
          <p className="dialog-body">
            The web version works great, but the native Android app gives you:
          </p>
          <ul className="dialog-body dialog-list">
            <li>Works offline, no internet needed once installed</li>
            <li>Reliable BLE reconnection after disconnects</li>
            <li>Better performance and background operation</li>
          </ul>
        </Dialog>
      )}

      <Suspense fallback={null}>
        <ProfileShare isOpen={shareOpen} onClose={() => setShareOpen(false)}
          profileTemps={state.profileTemps}
          profileModes={state.profileModes}
          profileHoldTimes={state.profileHoldTimes}
          profileCustomCurves={state.profileCustomCurves}
          useCelsius={useCelsius}
          onImport={handleImportProfile} />
      </Suspense>

      {/* Low battery warning */}
      {showLowBatteryDialog && (
        <Suspense fallback={null}>
          <LowBatteryDialog
            battery={state.battery}
            onDontShowAgain={dontShowLowBattery}
            onDismiss={dismissLowBattery}
          />
        </Suspense>
      )}

      {/* Cleaning assist */}
      {showCleanModal && (
        <Dialog
          title="Cleaning assist"
          onClose={cleaningActive ? undefined : () => setShowCleanModal(false)}
          actions={!cleaningActive ? (<>
            <button className="btn btn-primary" onClick={handleCleanStart} disabled={!isConnected}>
              Start
            </button>
            <button className="btn btn-secondary" onClick={() => setShowCleanModal(false)}>
              Close
            </button>
          </>) : (
            <button className="btn btn-danger" onClick={handleCleanCancel}>
              Cancel
            </button>
          )}
        >
          <p className="dialog-body">
            Cleaning assist heats your chamber up to 200°F for 30s.
          </p>
          {cleaningActive && (
            <div className="clean-status" aria-live="polite">
              {cleanCountdown === null ? (
                <div className="clean-status-text">Heating up{"\u2026"} waiting for 200°F</div>
              ) : cleanCountdown > 0 ? (
                <>
                  <div className="clean-countdown">{cleanCountdown}</div>
                  <div className="clean-status-text">seconds remaining</div>
                </>
              ) : (
                <div className="clean-status-text clean-done"><IconCheck />Cleaning complete</div>
              )}
            </div>
          )}
        </Dialog>
      )}

      {/* Update Available dialog */}
      {updateInfo && (
        <UpdateDialog
          versionName={updateInfo.versionName}
          changelog={updateInfo.changelog}
          apkUrl={updateInfo.apkUrl}
          manual={updateInfo.manual}
          onDismiss={() => setUpdateInfo(null)} />
      )}

      {/* Auto connect info popup */}
      {showAutoConnectInfo && (
        <Dialog
          title="Auto connect (experimental)"
          onClose={() => setShowAutoConnectInfo(false)}
          className="dialog-left"
          actions={
            <button className="btn btn-primary" onClick={() => setShowAutoConnectInfo(false)}>
              Got it
            </button>
          }
        >
          <p className="dialog-body">
            Auto connect is experimental because Web Bluetooth persistent pairing is unreliable on
            desktop Chromium-based browsers (Chrome, Edge, Brave, etc.) even with the required
            flags enabled.
          </p>
          <p className="dialog-body">
            On desktop Chrome, Edge or Brave, enable both flags and restart. Even with both,
            auto-reconnection may be inconsistent.
          </p>
          <div className="copy-rows">
            {AUTO_CONNECT_FLAGS.map((flag) => (
              <div className="copy-row" key={flag}>
                <code className="copy-row-text">{flag}</code>
                <button className="btn btn-secondary btn-sm" onClick={() => copyFlag(flag)}>
                  {copiedFlag === flag ? "Copied" : "Copy"}
                </button>
              </div>
            ))}
          </div>
          <p className="dialog-body">
            On mobile, browser support varies. Some browsers (like Bluefy on iOS) support it,
            while others don't. Without proper browser support, auto connect will not be able
            to automatically re-pair with your device.
          </p>
        </Dialog>
      )}

      {navView === "social" && (
        <Suspense fallback={null}>
          <SocialView
            onClose={() => changeView("controller")}
            onImportProfile={handleImportProfile}
            onSyncNow={handleSyncNow}
            onRepairStats={handleRepairStats}
            deviceConnected={isConnected}
            deviceType={state.deviceType}
            myProfileNames={shownNames?.names ?? null}
          />
        </Suspense>
      )}

      {remote.notice && (
        <div className="remote-notice" role="status">{remote.notice}</div>
      )}

      {navView === "deals" && (
        <Suspense fallback={null}>
          <DealsView onClose={() => changeView("controller")} onDonate={handleDonateClick} />
        </Suspense>
      )}

      {/* Rendered in the native apps too. Deals is hidden there because an
          external link inside the app's webview would navigate away from the
          app and drop the BLE connection. The bar can be tucked away
          everywhere: its handle always stays on screen to bring it back. */}
      <BottomNav
        view={navView}
        onViewChange={changeView}
        showExternal={!isNativeApp}
        allowHide
        halloween={halloween}
        christmas={christmas}
      />
      {halloween && <HalloweenBats />}
      {halloween && <HalloweenSpider />}
      {halloween && <SpookySkeleton />}
      {christmas && <ChristmasSnow />}
      {christmas && <ChristmasScene />}
    </>
  );
}
