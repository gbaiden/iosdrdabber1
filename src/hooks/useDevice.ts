import { useState, useEffect, useCallback } from "react";
import {
  bluetoothService,
  initialState,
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

  const setHeatMode = useCallback(async (mode: number) => {
    await bluetoothService.setHeatMode(mode);
  }, []);

  const setProfileMode = useCallback(async (profile: number, mode: number): Promise<boolean> => {
    return bluetoothService.setProfileMode(profile, mode);
  }, []);

  const setCustomCurve = useCallback(async (points: DeviceCurvePoint[]) => {
    await bluetoothService.setCustomCurve(points);
  }, []);

  const setProfileCustomCurve = useCallback(async (profile: number, points: DeviceCurvePoint[]): Promise<boolean> => {
    return bluetoothService.setProfileCustomCurve(profile, points);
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

  const setRigUnit = useCallback(async (unit: 'F' | 'C'): Promise<boolean> => {
    return bluetoothService.setRigUnit(unit);
  }, []);

  const nudgeTemp = useCallback(async (dir: 1 | -1): Promise<boolean> => {
    return bluetoothService.nudgeTemp(dir);
  }, []);

  const toggleHold = useCallback(async () => {
    await bluetoothService.toggleHold();
  }, []);

  const setHoldTime = useCallback(async (seconds: number, profile?: number): Promise<boolean> => {
    return bluetoothService.setHoldTime(seconds, profile);
  }, []);

  const stealthFire = useCallback(async () => {
    await bluetoothService.stealthFire();
  }, []);

  const setStealthMode = useCallback((enabled: boolean) => {
    bluetoothService.setStealthMode(enabled);
  }, []);

  const getDeviceName = useCallback(async (): Promise<string | null> => {
    return bluetoothService.getDeviceName();
  }, []);

  const setDeviceName = useCallback(async (name: string): Promise<boolean> => {
    return bluetoothService.setDeviceName(name);
  }, []);

  const getDeviceSerial = useCallback(async (): Promise<string | null> => {
    return bluetoothService.getDeviceSerial();
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const hasPermissionsBackend = bluetoothService.hasPermissionsBackend();

  return {
    state,
    connecting,
    error,
    isSupported,
    hasPermissionsBackend,
    connect,
    disconnect,
    setTemperature,
    setProfile,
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
    setHaptic,
    setBrightness,
    setLightMode,
    setAutoShutOff,
    setRigUnit,
    nudgeTemp,
    toggleHold,
    setHoldTime,
    stealthFire,
    setStealthMode,
    getDeviceName,
    setDeviceName,
    getDeviceSerial,
    LIGHT_MODES,
    clearError,
  };
}
