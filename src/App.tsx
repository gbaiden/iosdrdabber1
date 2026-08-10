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
import BottomNav from "./components/BottomNav";
import "./App.css";

function fToC(f: number): number {
  return Math.round((f - 32) * 5 / 9);
}

const ProfileShare = lazy(() => import("./components/ProfileShare"));
const LowBatteryDialog = lazy(() => import("./components/LowBatteryDialog"));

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
    toggleHold,
    setHoldTime,
    setProfileTemperature,
    setProfileMode,
    stealthFire,
    setStealthMode,
    startClean,
    stopClean,
    clearError,
  } = useDevice();

  const handleDonateClick = useCallback(() => {
    const btn = document.getElementById('bmc-wbtn') as HTMLElement | null;
    if (btn) {
      btn.style.pointerEvents = 'auto';
      btn.click();
      btn.style.pointerEvents = 'none';
    }
  }, []);

  // Settings drawer
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Stats drawer
  const [statsOpen, setStatsOpen] = useState(false);

  // Light settings panel
  const [lightOpen, setLightOpen] = useState(false);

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
  const isNativeApp = typeof window !== 'undefined' && (window as any).Capacitor?.isNativePlatform();
  const [showNativePromo, setShowNativePromo] = useState(() => {
    return !isNativeApp && isAndroid && !localStorage.getItem('switch2_native_promo_dismissed');
  });
  const dismissNativePromo = () => {
    localStorage.setItem('switch2_native_promo_dismissed', '1');
    setShowNativePromo(false);
  };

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
  const [autoConnect, setAutoConnect] = useState(() => {
    const stored = localStorage.getItem('switch2_autoconnect');
    return stored === null ? false : stored === '1';
  });
  const [showAutoConnectInfo, setShowAutoConnectInfo] = useState(false);

  // Low battery warning (persists across restarts). Default enabled @ 20%.
  const [lowBatteryEnabled, setLowBatteryEnabled] = useState(() => {
    const stored = localStorage.getItem('switch2_lowbat_enabled');
    return stored === null ? true : stored === '1';
  });
  const [lowBatteryThreshold, setLowBatteryThreshold] = useState(() => {
    const stored = localStorage.getItem('switch2_lowbat_threshold');
    const v = stored ? parseInt(stored) : 20;
    return isNaN(v) ? 20 : Math.max(5, Math.min(50, v));
  });
  const [lowBatteryDismissed, setLowBatteryDismissed] = useState(() => {
    return localStorage.getItem('switch2_lowbat_dismissed') === '1';
  });
  const [showLowBatteryDialog, setShowLowBatteryDialog] = useState(false);
  const lowBatteryAlertedRef = useRef(false); // prevents repeat fires while below threshold
  const lowBatteryPrevRef = useRef<number | null>(null); // previous valid battery %

  const handleLowBatteryToggle = useCallback((checked: boolean) => {
    setLowBatteryEnabled(checked);
    localStorage.setItem('switch2_lowbat_enabled', checked ? '1' : '0');
    if (checked) {
      // Re-arming: clear persistent dismissal + per-crossing guard.
      localStorage.removeItem('switch2_lowbat_dismissed');
      setLowBatteryDismissed(false);
      lowBatteryAlertedRef.current = false;
      lowBatteryPrevRef.current = null;
    }
  }, []);

  const handleLowBatteryThresholdChange = useCallback((val: number) => {
    const clamped = Math.max(5, Math.min(50, val));
    setLowBatteryThreshold(clamped);
    localStorage.setItem('switch2_lowbat_threshold', String(clamped));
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
    }
    lowBatteryPrevRef.current = battery;
  }, [state.connected, state.battery, state.charging, lowBatteryThreshold, lowBatteryEnabled, lowBatteryDismissed]);

  const dismissLowBattery = useCallback(() => setShowLowBatteryDialog(false), []);
  const dontShowLowBattery = useCallback(() => {
    localStorage.setItem('switch2_lowbat_dismissed', '1');
    setLowBatteryDismissed(true);
    setShowLowBatteryDialog(false);
  }, []);

  // Sync autoConnect state to bluetooth service on app mount
  useEffect(() => {
    const stored = localStorage.getItem('switch2_autoconnect');
    const enabled = stored === '1';
    bluetoothService.setAutoConnectEnabled(enabled);
    if (enabled) {
      bluetoothService.startBackgroundScan();
    }
  }, []);

  const handleAutoConnectToggle = useCallback((checked: boolean) => {
    setAutoConnect(checked);
    localStorage.setItem('switch2_autoconnect', checked ? '1' : '0');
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
  const [stealthFireEnabled, setStealthFireEnabled] = useState(false);
  const stealthPrevBrightness = useRef(100);

  // Auto-update check
  const [updateInfo, setUpdateInfo] = useState<{ versionName: string; changelog: string; apkUrl: string } | null>(null);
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
  const [localShutoff, setLocalShutoff] = useState(0);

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

  // Stealth brightness restore on heat-end is handled in bluetooth.ts service directly,
  // so it also works when firing from the physical device button.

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
    const v = parseInt(val);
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

  const tempHoldStep = useCallback((dir: number) => {
    tempHoldCur.current += dir;
    const clamped = Math.max(300, Math.min(650, tempHoldCur.current));
    const display = useCelsius ? fToC(clamped) : clamped;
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
    // Seed the ref from current display value
    const seed = parseInt(localTarget);
    tempHoldCur.current = isNaN(seed)
      ? (useCelsius ? fToC(state.targetTemp) : state.targetTemp)
      : (useCelsius ? Math.round((seed * 9) / 5 + 32) : seed);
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

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (tempHoldTimer.current !== null) clearTimeout(tempHoldTimer.current);
      if (tempHoldCooldownTimer.current !== null) clearTimeout(tempHoldCooldownTimer.current);
    };
  }, []);

  const handleToggleStealthFire = useCallback((checked: boolean) => {
    setStealthFireEnabled(checked);
    setStealthMode(checked);
    if (checked) {
      stealthPrevBrightness.current = state.brightness || 100;
      setBrightness(0);
    } else {
      setBrightness(stealthPrevBrightness.current);
    }
  }, [state.brightness, setBrightness, setStealthMode]);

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



  // ---- Device picker popup ----
  const [showDevicePicker, setShowDevicePicker] = useState(false);

  const handleConnectClick = useCallback(() => {
    setShowDevicePicker(true);
    bluetoothService.stopBackgroundScan();
  }, []);

  const handleDeviceSelect = useCallback(async (deviceType: 'switch2' | 'switchgo') => {
    setShowDevicePicker(false);
    await connect(deviceType);
  }, [connect]);

  // Restart background scan when picker closes without connecting (cancel)
  useEffect(() => {
    if (!showDevicePicker && autoConnect) {
      bluetoothService.startBackgroundScan();
    }
  }, [showDevicePicker, autoConnect]);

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

  // Skrunkle support modal — shown once after first successful profile load
  const [showSkrunkleModal, setShowSkrunkleModal] = useState(false);
  const skrunkleShownRef = useRef(false);
  useEffect(() => {
    if (!profilesLoading && state.connected && !skrunkleShownRef.current) {
      if (!localStorage.getItem('switch2_skrunkle_shown')) {
        skrunkleShownRef.current = true;
        setShowSkrunkleModal(true);
      }
    }
  }, [profilesLoading, state.connected]);
  const dismissSkrunkle = (support: boolean) => {
    localStorage.setItem('switch2_skrunkle_shown', support ? 'yes' : 'no');
    setShowSkrunkleModal(false);
  };

  const profileLoadCount = Math.min(state.a3ReceivedCount, 5);

  // ---- Derived display values ----
  const displayTemp = isConnected ? `${formatTemp(state.temperature)}°${unitStr}` : `--°${unitStr}`;
  const batteryColor = !isConnected ? '' : state.charging ? '#22c55e' : state.battery <= 15 ? '#ef4444' : state.battery <= 33 ? '#f97316' : '#22c55e';
  const batteryText = !isConnected ? "" : state.charging ? `Charging (${state.battery}%)` : `Battery: ${state.battery}%`;
  const statusText = !isConnected ? "Disconnected" : state.heating ? (state.holdActive ? "HOLDING" : "HEATING") : "Ready";
  const countdownText = state.heating && state.countdown > 0 ? `${state.countdown}s remaining` : "";
  // Prefer profileModes[profile] (updated by a5 per profile) over heatMode to avoid
  // stale display when switching to a profile not yet confirmed by a5 this session.
  const activeMode = state.profileModes[state.profile] ?? state.heatMode;
  const isMode = (m: "steady" | "ascent" | "descent" | "hill" | "valley" | "custom") =>
    activeMode === ({ steady: 0xa1, ascent: 0xb1, descent: 0xc1, hill: 0xe1, valley: 0xd1, custom: 0xf1 }[m]);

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
                <div className="profiles-loading-title">Loading Profiles</div>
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
          <span className="device-name-label">Skrunks Switch Controller</span>
        </div>
        <div className="device-bar-right">
          <div className="ble-section">
            <button className={`settings-btn${drawerOpen ? ' open' : ''}`} onClick={() => { setDrawerOpen(o => !o); setStatsOpen(false); setLightOpen(false); }} title="Settings">
              ⚙<span className="settings-btn-label">Settings</span>
            </button>
            <button className={`light-btn${lightOpen ? ' open' : ''}`} onClick={() => { setLightOpen(o => !o); setDrawerOpen(false); setStatsOpen(false); }} title="Light Settings">
              💡<span className="settings-btn-label">Light</span>
            </button>
            <button className={`stats-btn${statsOpen ? ' open' : ''}`} onClick={() => { setStatsOpen(o => !o); setDrawerOpen(false); setLightOpen(false); }} title="Stats">
              📊<span className="settings-btn-label">Stats</span>
            </button>
            {/* Dot and word are separate elements so narrow screens can drop the
                word and keep the indicator, rather than wrapping to a new row. */}
            <span className={`ble-status${isConnected ? " connected" : ""}`}>
              <span className="ble-dot">{isConnected ? "●" : "○"}</span>
              <span className="ble-status-word">{isConnected ? "Connected" : "Disconnected"}</span>
            </span>
            {isConnected ? (
              <button className="ble-btn connected" onClick={disconnect}>Disconnect</button>
            ) : (
              <button className="ble-btn" onClick={handleConnectClick} disabled={!isSupported}>
                {connecting ? "Scanning…" : <>+ Connect<span className="ble-btn-word"> Device</span></>}
              </button>
            )}
          </div>
          <div className="device-bar-actions">
            <button className={`share-btn${shareOpen ? ' open' : ''}`} onClick={() => setShareOpen(true)} disabled={!isConnected} title="Share Profiles">
              📤 Share Profiles
            </button>
            <button className="donate-btn" onClick={handleDonateClick}>🍯 Buy Me a Dab</button>
          </div>
        </div>
      </div>

      {/* Settings Drawer */}
      {drawerOpen && (
        <div className="settings-drawer">
          <div className="drawer-row drawer-toggles-row">
            <div className="toggle-container">
              <span className="toggle-label">Haptics</span>
              <label className="toggle-switch">
                <input type="checkbox" checked={state.haptic} disabled={!isConnected}
                  onChange={(e) => setHaptic(e.target.checked)} />
                <span className="toggle-slider"></span>
              </label>
            </div>
            <div className="toggle-container">
              <span className="toggle-label">Auto Connect (Experimental)</span>
              <label className="toggle-switch">
                <input type="checkbox" checked={autoConnect}
                  onChange={(e) => handleAutoConnectToggle(e.target.checked)} />
                <span className="toggle-slider"></span>
              </label>
              <button className="info-btn" onClick={() => setShowAutoConnectInfo(true)}
                title="Why is this experimental?" aria-label="Auto Connect info">i</button>
            </div>
            <div className="toggle-container">
              <span className="toggle-label">Low Power Warning</span>
              <label className="toggle-switch">
                <input type="checkbox" checked={lowBatteryEnabled}
                  onChange={(e) => handleLowBatteryToggle(e.target.checked)} />
                <span className="toggle-slider"></span>
              </label>
            </div>
          </div>
          <div className="drawer-row drawer-slider-row">
            <div className="drawer-slider-group">
              <div className="drawer-slider-label">Auto Off <span>{localShutoff === 0 ? 'Off' : `${localShutoff}m`}</span></div>
              <input type="range" className="drawer-slider" min={0} max={60}
                value={localShutoff} disabled={!isConnected}
                onChange={(e) => setLocalShutoff(parseInt(e.target.value))}
                onMouseUp={() => setAutoShutOff(localShutoff)}
                onTouchEnd={() => setAutoShutOff(localShutoff)}
              />
            </div>
          </div>
          <div className="drawer-row drawer-slider-row">
            <div className="drawer-slider-group">
              <div className="drawer-slider-label">Low Power / <span>{lowBatteryThreshold}% battery remaining</span></div>
              <input type="range" className="drawer-slider" min={5} max={50} step={5}
                value={lowBatteryThreshold} disabled={!lowBatteryEnabled}
                onChange={(e) => handleLowBatteryThresholdChange(parseInt(e.target.value))}
              />
            </div>
          </div>
          <div className="drawer-row">
            <button className="clean-assist-btn" onClick={() => setShowCleanModal(true)} disabled={!isConnected}>
              🧹 Cleaning Assist
            </button>
          </div>
        </div>
      )}

      {statsOpen && (
        <StatsDrawer stats={state.stats} />
      )}

      {lightOpen && (
        <LightDrawer
            isConnected={isConnected}
            lightMode={state.lightMode}
            stealthFireEnabled={stealthFireEnabled}
            localBrightness={localBrightness}
            onBrightnessSlide={(val) => setLocalBrightness(val)}
            onBrightnessChange={handleBrightnessChange}
            onToggleStealth={handleToggleStealthFire}
            onSetLightMode={setLightMode}
          />
      )}

      {/* Alerts */}
      {error && <div className="error-alert" onClick={clearError}>{error} (tap to dismiss)</div>}
      {!isSupported && (
        <div className="error-alert">Web Bluetooth not supported. Use Chrome, Edge, or Bluefy on iOS.</div>
      )}

      {/* Main layout */}
      <div className="main-wrapper">

        {/* Center: Main Controls */}
        <div className="container" style={containerStyle}>

          {/* LEFT COLUMN: info, temp, modes */}
          <div className="ls-left">
            {/* Current device type */}
            <div style={{ fontSize: '11px', opacity: 0.55, textAlign: 'center', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
              {state.deviceType ? `Current Device: ${state.deviceType === 'switchgo' ? 'Switch Go' : 'Switch 2'}` : ''}
            </div>
            {/* Profile 1-5 */}
            <div className="profile-toggle">
              {[1,2,3,4,5].map((p) => (
                <button key={p}
                  className={`profile-btn${state.profile === p ? " active" : ""}${(state.profile === p && profileNeedsOutline(p)) ? " profile-btn-outline" : ""}`}
                  onClick={() => setProfile(p)} disabled={!isConnected}>
                  {p}
                </button>
              ))}
            </div>

            <div className="status">{statusText}</div>
            <div className="temp">{displayTemp}</div>

            {/* Target input */}
            <div className="target-temp">
              <span className="target-label">Target:</span>
              {/* type=text, not number: WebKit won't select the contents of a
                  number input. Value is clamped in handleSetTempDirect. */}
              <input type="text" inputMode="numeric" pattern="[0-9]*" className="target-input"
                value={localTarget} disabled={!isConnected}
                {...selectAllProps}
                onFocus={(e) => { isTargetFocused.current = true; selectOnFocus(e); }}
                onBlur={() => { isTargetFocused.current = false; handleSetTempDirect(localTarget); }}
                onChange={(e) => setLocalTarget(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              />
              <span className="target-unit">°{unitStr}</span>
            </div>

            {/* °F / °C */}
            <div className="unit-toggle">
              <button className={`unit-btn${!useCelsius ? " active" : ""}`} onClick={() => setUseCelsius(false)}>°F</button>
              <button className={`unit-btn${useCelsius ? " active" : ""}`} onClick={() => setUseCelsius(true)}>°C</button>
            </div>

            {/* Heat mode */}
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

            {/* Device custom curve editor — only shown when Custom mode is active */}
            {isMode("custom") && (
              <DeviceCurvePanel
                connectionKey={connectionKey}
                deviceCurve={state.customCurve ?? []}
                onApply={setCustomCurve}
                disabled={!isConnected || state.holdActive}
                useCelsius={useCelsius}
              />
            )}

            <div className="countdown">{countdownText}</div>
            <div className="battery" style={{ color: batteryColor }}>{batteryText}</div>
          </div>

          {/* RIGHT COLUMN: fire, hold timer */}
          <div className="ls-right">
            <div className="controls">
              {!isMode("custom") && (
                <button className="temp-adjust-btn"
                  onPointerDown={() => startTempHold(-1)}
                  onPointerUp={cancelTempHold}
                  onPointerLeave={cancelTempHold}
                  onPointerCancel={cancelTempHold}
                  disabled={!isConnected}>−</button>
              )}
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
              {!isMode("custom") && (
                <button className="temp-adjust-btn"
                  onPointerDown={() => startTempHold(1)}
                  onPointerUp={cancelTempHold}
                  onPointerLeave={cancelTempHold}
                  onPointerCancel={cancelTempHold}
                  disabled={!isConnected}>+</button>
              )}
            </div>

            {isMode("custom") ? (
              <div className="hold-time-row hold-time-info">
                <span className="hold-time-label">Hold time set by curve end point</span>
              </div>
            ) : (
              <div className="hold-time-row">
                <div className="hold-time-input-row">
                  <span className="hold-time-label">Hold time:</span>
                  {/* type=text: see target-input above. Clamped in onBlur. */}
                  <input type="text" inputMode="numeric" pattern="[0-9]*" className="hold-time-input"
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
            )}

          </div>

        </div>

      </div>



      {/* Device picker popup */}
      {showDevicePicker && (
        <div className="disclaimer-overlay">
          <div className="disclaimer-box">
            <h2 className="disclaimer-title">Select Device</h2>
            <p className="disclaimer-body" style={{ textAlign: 'center' }}>
              Choose which device you want to connect to:
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '8px' }}>
              <button className="disclaimer-btn" onClick={() => handleDeviceSelect('switch2')}>
                Switch 2
              </button>
              <button className="disclaimer-btn" onClick={() => handleDeviceSelect('switchgo')}>
                Switch Go
              </button>
              <button className="disclaimer-btn clean-dismiss-btn" onClick={() => setShowDevicePicker(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Skrunkle support modal */}
      {showSkrunkleModal && (
        <div className="disclaimer-overlay">
          <div className="disclaimer-box">
            <h2 className="disclaimer-title">support skrunkle?</h2>
            <p className="disclaimer-body">
              This app was made for free by skrunkle. Want to show some love?
            </p>
            <div className="clean-btn-row">
              <button
                className="disclaimer-btn"
                style={{ flex: 1 }}
                onClick={() => {
                  dismissSkrunkle(true);
                  // Defer until overlay is removed from DOM, then click the real BMC button
                  setTimeout(() => {
                    const btn = document.getElementById('bmc-wbtn') as HTMLElement | null;
                    if (btn) {
                      btn.style.pointerEvents = 'auto';
                      btn.click();
                      btn.style.pointerEvents = 'none';
                    }
                  }, 0);
                }}
              >
                buy skrunkle a dab
              </button>
              <button
                className="disclaimer-btn clean-cancel-btn"
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', overflow: 'visible' }}
                onClick={() => dismissSkrunkle(false)}
              >
                no i hate skrunkle
                <img src="./angry.webp" alt="angry" style={{ width: '35px', height: 'auto', flexShrink: 0 }} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Native app promo for Android users */}
      {showNativePromo && (
        <div className="disclaimer-overlay">
          <div className="disclaimer-box">
            <h2 className="disclaimer-title">Get the Native App</h2>
            <p className="disclaimer-body">
              The web version works great, but the native Android app gives you:
            </p>
            <ul className="disclaimer-body" style={{ paddingLeft: 18, margin: 0 }}>
              <li>Works offline, no internet needed once installed</li>
              <li>Reliable BLE reconnection after disconnects</li>
              <li>Better performance and background operation</li>
            </ul>
            <div className="clean-btn-row">
              <a
                className="disclaimer-btn promo-download-btn"
                href={latestApkUrl}
                onClick={dismissNativePromo}
                style={{ textDecoration: "none", textAlign: "center" }}
              >
                Download Latest
              </a>
              <button className="disclaimer-btn promo-dismiss-btn" onClick={dismissNativePromo}>
                Dismiss
              </button>
            </div>
          </div>
        </div>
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

      {/* Cleaning Assist Modal */}
      {showCleanModal && (
        <div className="disclaimer-overlay">
          <div className="disclaimer-box">
            <h2 className="disclaimer-title">🧹 Cleaning Assist</h2>
            <p className="disclaimer-body">
              Cleaning assist heats your chamber up to 200°F for 30s.
            </p>
            {cleaningActive && (
              <div className="clean-status">
                {cleanCountdown === null ? (
                  <div className="clean-status-text">Heating up… waiting for 200°F</div>
                ) : cleanCountdown > 0 ? (
                  <>
                    <div className="clean-countdown">{cleanCountdown}</div>
                    <div className="clean-status-text">seconds remaining</div>
                  </>
                ) : (
                  <div className="clean-status-text clean-done">✓ Cleaning complete!</div>
                )}
              </div>
            )}
            <div className="clean-btn-row">
              {!cleaningActive ? (
                <>
                  <button className="disclaimer-btn" onClick={handleCleanStart} disabled={!isConnected}>
                    Start
                  </button>
                  <button className="disclaimer-btn clean-dismiss-btn" onClick={() => setShowCleanModal(false)}>
                    Dismiss
                  </button>
                </>
              ) : (
                <button className="disclaimer-btn clean-cancel-btn" onClick={handleCleanCancel}>
                  Cancel
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Update Available dialog */}
      {updateInfo && (
        <UpdateDialog
          versionName={updateInfo.versionName}
          changelog={updateInfo.changelog}
          apkUrl={updateInfo.apkUrl}
          onDismiss={() => setUpdateInfo(null)} />
      )}

      {/* Auto Connect info popup */}
      {showAutoConnectInfo && (
        <div className="disclaimer-overlay" onClick={() => setShowAutoConnectInfo(false)}>
          <div className="disclaimer-box" onClick={e => e.stopPropagation()}>
            <h2 className="disclaimer-title">Auto Connect (Experimental)</h2>
            <p className="disclaimer-body">
              Auto Connect is experimental because Web Bluetooth persistent pairing is unreliable on
              desktop Chromium-based browsers (Chrome, Edge, Brave, etc.) even with the required
              flags enabled.
            </p>
            <p className="disclaimer-body" style={{ marginTop: '10px' }}>
              On desktop Chrome/Edge/Brave, enable both flags and restart:
              <br/><code style={{ color: '#00aaff', userSelect: 'all' }}>chrome://flags/#enable-web-bluetooth-new-permissions-backend</code>
              <br/><code style={{ color: '#00aaff', userSelect: 'all' }}>chrome://flags/#enable-experimental-web-platform-features</code>
              <br/>Even with both flags, auto-reconnection may be inconsistent.
            </p>
            <p className="disclaimer-body" style={{ marginTop: '10px' }}>
              On mobile, browser support varies. Some browsers (like Bluefy on iOS) support it,
              while others don't. Without proper browser support, Auto Connect will not be able
              to automatically re-pair with your device.
            </p>
            <button className="disclaimer-btn" onClick={() => setShowAutoConnectInfo(false)}>
              Got it
            </button>
          </div>
        </div>
      )}

      {!isNativeApp && <BottomNav />}
    </>
  );
}
