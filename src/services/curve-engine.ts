import { bluetoothService } from "./index";

export interface CurvePoint {
  time: number; // hold time in seconds AFTER reaching this temperature
  temperature: number;
}

export interface TemperatureCurve {
  id: string;
  name: string;
  points: CurvePoint[];
}

export interface TempReading {
  time: number; // seconds from curve start
  temperature: number; // actual temperature reading
}

export interface CurveExecutionState {
  isRunning: boolean;
  curveId: string | null;
  currentPointIndex: number;
  totalPoints: number;
  currentTemp: number;
  timeRemaining: number; // seconds of hold time remaining (0 if waiting for temp)
  elapsedTime: number; // total seconds elapsed in the curve
  activePreset: 4 | 5;
  error: string | null;
  tempHistory: TempReading[]; // actual temperature readings over time
  waitingForTemp: boolean; // true if waiting for device to reach target temp
}

type StateCallback = (state: CurveExecutionState) => void;

// Temperature tolerance for "reached target" detection (±degrees F)
const TEMP_TOLERANCE = 10;

// Max time to wait for profile temp confirmation (ms)
const PROFILE_VERIFY_TIMEOUT = 5000;
const PROFILE_VERIFY_INTERVAL = 200;

class CurveEngine {
  private state: CurveExecutionState = {
    isRunning: false,
    curveId: null,
    currentPointIndex: 0,
    totalPoints: 0,
    currentTemp: 0,
    timeRemaining: 0,
    elapsedTime: 0,
    activePreset: 4,
    error: null,
    tempHistory: [],
    waitingForTemp: false,
  };

  private curveStartTime: number = 0;
  private activeCurve: TemperatureCurve | null = null;
  private holdStartTime: number = 0; // When hold countdown started (after reaching temp)
  private tickInterval: number | null = null;
  private stateCallback: StateCallback | null = null;
  private isAdvancing: boolean = false; // Guard against re-entrant advanceToNextPoint calls

  setStateCallback(callback: StateCallback) {
    this.stateCallback = callback;
  }

  private updateState(partial: Partial<CurveExecutionState>) {
    this.state = { ...this.state, ...partial };
    this.stateCallback?.(this.state);
  }

  getState(): CurveExecutionState {
    return this.state;
  }

  async startCurve(curve: TemperatureCurve): Promise<boolean> {
    if (this.state.isRunning) {
      this.updateState({ error: "A curve is already running" });
      return false;
    }

    if (curve.points.length < 2) {
      this.updateState({ error: "Curve needs at least 2 points" });
      return false;
    }

    this.activeCurve = curve;
    const firstPoint = curve.points[0];

    console.log("Starting curve execution...");

    // Use only profile 5 for curves - simpler and more reliable
    // Must stop any existing heat, set temp, then start

    // Set profile 5 temp and verify (heat must be off to set temp)
    const tempOk = await this.setAndVerifyProfileTemp(5, firstPoint.temperature);
    if (!tempOk) {
      this.updateState({ error: "Failed to set profile 5 temperature" });
      return false;
    }

    // Set hold time high - we'll manage timing ourselves
    await bluetoothService.setHoldTime(90);
    await this.delay(100);

    // Switch to profile 5 and verify it's active
    const profileOk = await this.setAndVerifyProfile(5);
    if (!profileOk) {
      this.updateState({ error: "Failed to activate profile 5" });
      return false;
    }

    // Now start heating
    await bluetoothService.startHeat();
    console.log(`Heat started on profile 5 at ${firstPoint.temperature}°F`);

    this.curveStartTime = Date.now();
    this.holdStartTime = 0; // Not holding yet - waiting for temp

    this.updateState({
      isRunning: true,
      curveId: curve.id,
      currentPointIndex: 0,
      totalPoints: curve.points.length,
      currentTemp: firstPoint.temperature,
      timeRemaining: firstPoint.time, // Hold time for this point
      elapsedTime: 0,
      activePreset: 5,
      error: null,
      tempHistory: [], // Reset history
      waitingForTemp: true, // Start by waiting for temp
    });

    // Start tick loop (check every 500ms)
    this.tickInterval = window.setInterval(() => {
      this.tick();
    }, 500);

    return true;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Set a profile temperature and wait for confirmation from device
  private async setAndVerifyProfileTemp(profile: number, temp: number): Promise<boolean> {
    console.log(`Setting profile ${profile} to ${temp}°F...`);
    await bluetoothService.setProfileTemperature(profile, temp);

    // Poll until we see the profile temp updated or timeout
    const startTime = Date.now();
    while (Date.now() - startTime < PROFILE_VERIFY_TIMEOUT) {
      await this.delay(PROFILE_VERIFY_INTERVAL);
      const deviceState = bluetoothService.getState();
      const reportedTemp = deviceState.profileTemps[profile];
      if (reportedTemp !== undefined && Math.abs(reportedTemp - temp) <= 5) {
        console.log(`Profile ${profile} verified at ${reportedTemp}°F (requested ${temp}°F)`);
        return true;
      }
    }

    // Continue anyway - temp might be set even if verification failed
    console.warn(`Profile ${profile} temp verification timed out (requested ${temp}°F) - continuing anyway`);
    return true; // Don't fail the curve just because verification timed out
  }

  // Ensure we're on the right profile before heating
  private async setAndVerifyProfile(profile: number): Promise<boolean> {
    console.log(`Switching to profile ${profile}...`);
    await bluetoothService.setProfile(profile);

    // Poll until device reports correct profile
    const startTime = Date.now();
    while (Date.now() - startTime < PROFILE_VERIFY_TIMEOUT) {
      await this.delay(PROFILE_VERIFY_INTERVAL);
      const deviceState = bluetoothService.getState();
      if (deviceState.profile === profile) {
        console.log(`Profile ${profile} active, target temp: ${deviceState.targetTemp}°F`);
        return true;
      }
    }

    console.warn(`Profile ${profile} activation timed out - continuing anyway`);
    return true; // Don't fail the curve just because verification timed out
  }

  private async tick() {
    if (!this.activeCurve || !this.state.isRunning) {
      await this.stopCurve();
      return;
    }

    const totalElapsed = (Date.now() - this.curveStartTime) / 1000;
    const currentPoint = this.activeCurve.points[this.state.currentPointIndex];
    const targetTemp = currentPoint.temperature;
    const holdTime = currentPoint.time;

    // Record actual temperature from device
    const deviceState = bluetoothService.getState();
    const actualTemp = deviceState.temperature;

    // Add to history (only if we have a reading and enough time passed)
    const history = [...this.state.tempHistory];
    const lastReading = history[history.length - 1];
    if (
      actualTemp > 0 &&
      (!lastReading || Math.abs(totalElapsed - lastReading.time) >= 1)
    ) {
      history.push({
        time: Math.round(totalElapsed),
        temperature: actualTemp,
      });
    }

    // Check if we're waiting for temp or holding
    if (this.state.waitingForTemp) {
      // Check if we've reached the target temperature
      if (Math.abs(actualTemp - targetTemp) <= TEMP_TOLERANCE) {
        // Reached target! Start hold countdown
        this.holdStartTime = Date.now();
        this.updateState({
          waitingForTemp: false,
          timeRemaining: holdTime,
          elapsedTime: Math.round(totalElapsed),
          tempHistory: history,
        });
      } else {
        // Still waiting for temp
        this.updateState({
          timeRemaining: holdTime, // Show full hold time while waiting
          elapsedTime: Math.round(totalElapsed),
          tempHistory: history,
        });
      }
    } else {
      // We're in hold mode - count down
      const holdElapsed = (Date.now() - this.holdStartTime) / 1000;
      const timeRemaining = Math.max(0, holdTime - holdElapsed);

      this.updateState({
        timeRemaining: Math.round(timeRemaining),
        elapsedTime: Math.round(totalElapsed),
        tempHistory: history,
      });

      // Check if hold time is complete
      if (holdElapsed >= holdTime) {
        await this.advanceToNextPoint();
      }
    }
  }

  private async advanceToNextPoint() {
    // Guard against re-entrant calls (tick keeps running during async operations)
    if (this.isAdvancing) {
      return;
    }
    this.isAdvancing = true;

    try {
      if (!this.activeCurve) return;

      const nextIndex = this.state.currentPointIndex + 1;

      // Check if we're done
      if (nextIndex >= this.activeCurve.points.length) {
        await this.stopCurve();
        return;
      }

      const nextPoint = this.activeCurve.points[nextIndex];

      console.log(`Advancing to point ${nextIndex + 1}: ${nextPoint.temperature}°F`);

      // MUST stop heating before changing profile temperature
      await bluetoothService.stopHeat();
      await this.delay(200);

      // Set profile 5 to the new target temperature
      const tempOk = await this.setAndVerifyProfileTemp(5, nextPoint.temperature);
      if (!tempOk) {
        this.updateState({ error: "Failed to set profile 5 temperature" });
        await this.stopCurve();
        return;
      }

      // Set hold time high - we manage timing ourselves
      await bluetoothService.setHoldTime(90);
      await this.delay(100);

      // Ensure we're on profile 5 (should already be, but verify)
      const deviceState = bluetoothService.getState();
      if (deviceState.profile !== 5) {
        const profileOk = await this.setAndVerifyProfile(5);
        if (!profileOk) {
          this.updateState({ error: "Failed to activate profile 5" });
          await this.stopCurve();
          return;
        }
      }

      // Now start heating again
      await bluetoothService.startHeat();

      this.holdStartTime = 0; // Reset - waiting for new temp

      this.updateState({
        currentPointIndex: nextIndex,
        currentTemp: nextPoint.temperature,
        timeRemaining: nextPoint.time, // Hold time for this point
        activePreset: 5,
        waitingForTemp: true, // Wait for new temperature
      });
    } finally {
      this.isAdvancing = false;
    }
  }

  async stopCurve(): Promise<void> {
    if (this.tickInterval !== null) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }

    // Reset guard flag
    this.isAdvancing = false;

    // Stop heating
    await bluetoothService.stopHeat();

    // Save temp history to localStorage for analysis
    if (this.state.tempHistory.length > 0) {
      try {
        localStorage.setItem("switch2_last_curve_data", JSON.stringify({
          timestamp: new Date().toISOString(),
          tempHistory: this.state.tempHistory,
          curveId: this.state.curveId,
        }));
        console.log("Curve data saved:", this.state.tempHistory);
      } catch (e) {
        console.error("Failed to save curve data:", e);
      }
    }

    this.activeCurve = null;
    this.updateState({
      isRunning: false,
      curveId: null,
      currentPointIndex: 0,
      totalPoints: 0,
      currentTemp: 0,
      timeRemaining: 0,
      elapsedTime: 0,
      error: null,
      waitingForTemp: false,
      // Keep tempHistory so user can see results after curve ends
    });
  }

  clearHistory(): void {
    this.updateState({ tempHistory: [] });
  }
}

export const curveEngine = new CurveEngine();

// Expose for debugging
(window as any).__curveEngine = curveEngine;
