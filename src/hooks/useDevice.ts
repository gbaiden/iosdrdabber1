import { useState, useEffect, useCallback } from "react";
import {
  bluetoothService,
  initialState,
  HEAT_MODES,
  LIGHT_MODES,
} from "../services";
import type { DeviceState, DeviceCurvePoint } from "../services";

export function useDevice() {
  const [state, setState] = useState<DeviceState>(initialState);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSupported] = useState(() => bluetoothService.isSupported());

  useEffect(() => {
    bluetoothService.setStateCallback((partial) => {
      setState((prev) => ({ ...prev, ...partial }));
    });
  }, []);

  // Start persistent background scan on mount — runs forever, restarts on disconnect
  useEffect(() => {
    if (!isSupported) return;
    bluetoothService.startBackgroundScan();
    return () => bluetoothService.stopBackgroundScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSupported]);

  const connect = useCallback(async (deviceType?: 'switch2' | 'switchgo') => {
    if (!deviceType) return;
    setConnecting(true);
    setError(null);
    try {
      const success = await bluetoothService.connect(deviceType);
      if (!success) {
        setError("Failed to connect. Make sure the device is on and nearby.");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Connection failed";
      setError(msg);
    }
    setConnecting(false);
  }, []);

  const tryAutoConnect = useCallback(async () => {
    return bluetoothService.tryAutoConnect();
  }, []);

  const disconnect = useCallback(async () => {
    await bluetoothService.disconnect();
  }, []);

  const setTemperature = useCallback(async (temp: number) => {
    const clamped = Math.max(300, Math.min(650, temp));
    await bluetoothService.setTemperature(clamped);
  }, []);

  const setProfile = useCallback(async (profile: number) => {
    await bluetoothService.setProfile(profile);
  }, []);

  const cycleHeatMode = useCallback(async () => {
    const currentIndex = HEAT_MODES.indexOf(state.heatMode as typeof HEAT_MODES[number]);
    const nextIndex = (currentIndex + 1) % HEAT_MODES.length;
    await bluetoothService.setHeatMode(HEAT_MODES[nextIndex]);
  }, [state.heatMode]);

  const setHeatMode = useCallback(async (mode: number) => {
    await bluetoothService.setHeatMode(mode);
  }, []);

  const setProfileMode = useCallback(async (profile: number, mode: number) => {
    await bluetoothService.setProfileMode(profile, mode);
  }, []);

  const setCustomCurve = useCallback(async (points: DeviceCurvePoint[]) => {
    await bluetoothService.setCustomCurve(points);
  }, []);

  const setProfileCustomCurve = useCallback(async (profile: number, points: DeviceCurvePoint[]) => {
    await bluetoothService.setProfileCustomCurve(profile, points);
  }, []);

  const startHeat = useCallback(async () => {
    await bluetoothService.startHeat();
  }, []);

  const stopHeat = useCallback(async () => {
    await bluetoothService.stopHeat();
  }, []);

  const addTime = useCallback(async () => {
    await bluetoothService.addTime();
  }, []);

  const startClean = useCallback(async () => {
    await bluetoothService.startClean();
  }, []);

  const stopClean = useCallback(async () => {
    await bluetoothService.stopClean();
  }, []);

  const setProfileTemperature = useCallback(async (profile: number, temp: number): Promise<boolean> => {
    return bluetoothService.setProfileTemperature(profile, temp);
  }, []);

  const fire = useCallback(async () => {
    await bluetoothService.fire();
  }, []);

  const setHaptic = useCallback(async (enabled: boolean) => {
    await bluetoothService.setHaptic(enabled);
  }, []);

  const setBrightness = useCallback(async (val: number) => {
    await bluetoothService.setBrightness(val);
  }, []);

  const setLightMode = useCallback(async (val: number) => {
    await bluetoothService.setLightMode(val);
  }, []);

  const setAutoShutOff = useCallback(async (mins: number) => {
    await bluetoothService.setAutoShutOff(mins);
  }, []);

  const toggleHold = useCallback(async () => {
    await bluetoothService.toggleHold();
  }, []);

  const setHoldTime = useCallback(async (seconds: number, profile?: number) => {
    await bluetoothService.setHoldTime(seconds, profile);
  }, []);

  const stealthFire = useCallback(async () => {
    await bluetoothService.stealthFire();
  }, []);

  const setStealthMode = useCallback((enabled: boolean) => {
    bluetoothService.setStealthMode(enabled);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    state,
    connecting,
    error,
    isSupported,
    connect,
    tryAutoConnect,
    disconnect,
    setTemperature,
    setProfile,
    cycleHeatMode,
    setHeatMode,
    setProfileMode,
    setCustomCurve,
    setProfileCustomCurve,
    startHeat,
    stopHeat,
    addTime,
    startClean,
    stopClean,
    setProfileTemperature,
    fire,
    setHaptic,
    setBrightness,
    setLightMode,
    setAutoShutOff,
    toggleHold,
    setHoldTime,
    stealthFire,
    setStealthMode,
    LIGHT_MODES,
    clearError,
  };
}
