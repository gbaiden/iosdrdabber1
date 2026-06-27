// State machine for Dr. Dabber Switch 2
// Critical safety infrastructure to prevent UI/device state desynchronization

export const MachineState = {
  DISCONNECTED: "DISCONNECTED",
  CONNECTING: "CONNECTING",
  IDLE: "IDLE",
  HEATING: "HEATING",
  CLEANING: "CLEANING",
  ERROR: "ERROR",
} as const;

export type MachineState = (typeof MachineState)[keyof typeof MachineState];

export interface StateContext {
  temperature: number;
  targetTemp: number;
  countdown: number;
  battery: number;
  profile: number;
  heatMode: number;
  profileTemps: Record<number, number>;
  lastNotificationTime: number;
  pendingCommand: PendingCommand | null;
  lastError: SafetyError | null;
}

export interface PendingCommand {
  type: "startHeat" | "stopHeat" | "setTemp" | "setProfile" | "startClean" | "stopClean";
  timestamp: number;
  expectedState?: MachineState;
  data?: any;
}

export interface SafetyError {
  code: "UNEXPECTED_HEATING" | "PROFILE_MISMATCH" | "STALE_NOTIFICATIONS" | "INVALID_TRANSITION";
  message: string;
  timestamp: number;
  severity: "critical" | "warning";
  currentState: MachineState;
  context: Partial<StateContext>;
}

export const initialContext: StateContext = {
  temperature: 0,
  targetTemp: 0,
  countdown: 0,
  battery: 0,
  profile: 0,
  heatMode: 0,
  profileTemps: {},
  lastNotificationTime: 0,
  pendingCommand: null,
  lastError: null,
};

// Valid state transitions
const validTransitions: Record<MachineState, MachineState[]> = {
  [MachineState.DISCONNECTED]: [MachineState.CONNECTING],
  [MachineState.CONNECTING]: [MachineState.IDLE, MachineState.ERROR, MachineState.DISCONNECTED],
  [MachineState.IDLE]: [MachineState.HEATING, MachineState.CLEANING, MachineState.DISCONNECTED, MachineState.ERROR],
  [MachineState.HEATING]: [MachineState.IDLE, MachineState.DISCONNECTED, MachineState.ERROR],
  [MachineState.CLEANING]: [MachineState.IDLE, MachineState.DISCONNECTED, MachineState.ERROR],
  [MachineState.ERROR]: [MachineState.IDLE, MachineState.DISCONNECTED],
};

export class StateMachine {
  private currentState: MachineState = MachineState.DISCONNECTED;
  private context: StateContext = { ...initialContext };
  private listeners: Array<(state: MachineState, context: StateContext) => void> = [];

  constructor() {}

  getState(): MachineState {
    return this.currentState;
  }

  getContext(): StateContext {
    return { ...this.context };
  }

  subscribe(listener: (state: MachineState, context: StateContext) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach((listener) => listener(this.currentState, this.context));
  }

  // Transition to a new state with validation
  transition(newState: MachineState, contextUpdates?: Partial<StateContext>): SafetyError | null {
    const validNextStates = validTransitions[this.currentState] || [];

    if (!validNextStates.includes(newState)) {
      const error: SafetyError = {
        code: "INVALID_TRANSITION",
        message: `Invalid transition from ${this.currentState} to ${newState}`,
        timestamp: Date.now(),
        severity: "warning",
        currentState: this.currentState,
        context: { ...this.context },
      };

      // For invalid transitions, move to ERROR state
      this.currentState = MachineState.ERROR;
      this.context = {
        ...this.context,
        lastError: error,
        ...contextUpdates,
      };
      this.notify();
      return error;
    }

    this.currentState = newState;
    if (contextUpdates) {
      this.context = { ...this.context, ...contextUpdates };
    }
    this.notify();
    return null;
  }

  // Update context without changing state
  updateContext(updates: Partial<StateContext>) {
    this.context = { ...this.context, ...updates };
    this.notify();
  }

  // Set pending command (called when sending a command to device)
  setPendingCommand(command: PendingCommand) {
    this.context = {
      ...this.context,
      pendingCommand: command,
    };
    this.notify();
  }

  // Clear pending command (called when command is acknowledged or times out)
  clearPendingCommand() {
    this.context = {
      ...this.context,
      pendingCommand: null,
    };
    this.notify();
  }

  // Safety guard: Detect unexpected heating
  // Returns error if device reports heating but UI didn't initiate it
  detectUnexpectedHeating(deviceIsHeating: boolean): SafetyError | null {
    // If device is heating but we're not in HEATING state and no pending startHeat command
    if (deviceIsHeating && this.currentState !== MachineState.HEATING) {
      const hasPendingHeat = this.context.pendingCommand?.type === "startHeat";

      if (!hasPendingHeat) {
        return {
          code: "UNEXPECTED_HEATING",
          message: "CRITICAL: Device is heating but UI did not initiate it. Emergency stop recommended.",
          timestamp: Date.now(),
          severity: "critical",
          currentState: this.currentState,
          context: {
            temperature: this.context.temperature,
            targetTemp: this.context.targetTemp,
            profile: this.context.profile,
          },
        };
      }
    }

    // If device stopped heating but we're still in HEATING state
    if (!deviceIsHeating && this.currentState === MachineState.HEATING) {
      const hasPendingStop = this.context.pendingCommand?.type === "stopHeat";

      if (!hasPendingStop) {
        // This is less critical - device stopped on its own (countdown finished)
        // Auto-transition to IDLE
        this.transition(MachineState.IDLE);
      }
    }

    return null;
  }

  // Safety guard: Detect profile mismatch during heating
  // Returns error if profile changes during active heating session
  detectProfileMismatch(newProfile: number): SafetyError | null {
    if (this.currentState === MachineState.HEATING) {
      const oldProfile = this.context.profile;

      if (newProfile !== oldProfile && oldProfile !== 0) {
        const hasPendingProfileChange = this.context.pendingCommand?.type === "setProfile";

        if (!hasPendingProfileChange) {
          return {
            code: "PROFILE_MISMATCH",
            message: `WARNING: Profile changed from ${oldProfile} to ${newProfile} during heating. This may indicate a bug.`,
            timestamp: Date.now(),
            severity: "warning",
            currentState: this.currentState,
            context: {
              profile: newProfile,
              temperature: this.context.temperature,
              targetTemp: this.context.targetTemp,
            },
          };
        }
      }
    }

    return null;
  }

  // Safety guard: Detect stale notifications
  // Returns error if no notification received in 5+ seconds
  detectStaleNotifications(): SafetyError | null {
    const now = Date.now();
    const timeSinceLastNotification = now - this.context.lastNotificationTime;

    // Only check if we're connected (not DISCONNECTED or CONNECTING)
    if (
      this.currentState !== MachineState.DISCONNECTED &&
      this.currentState !== MachineState.CONNECTING &&
      this.context.lastNotificationTime > 0 &&
      timeSinceLastNotification > 5000
    ) {
      return {
        code: "STALE_NOTIFICATIONS",
        message: `WARNING: No device notification received in ${Math.floor(timeSinceLastNotification / 1000)}s. Connection may be lost.`,
        timestamp: now,
        severity: "warning",
        currentState: this.currentState,
        context: {
          lastNotificationTime: this.context.lastNotificationTime,
        },
      };
    }

    return null;
  }

  // Run all safety guards and return any errors
  runSafetyChecks(deviceIsHeating: boolean, newProfile: number): SafetyError[] {
    const errors: SafetyError[] = [];

    const unexpectedHeating = this.detectUnexpectedHeating(deviceIsHeating);
    if (unexpectedHeating) errors.push(unexpectedHeating);

    const profileMismatch = this.detectProfileMismatch(newProfile);
    if (profileMismatch) errors.push(profileMismatch);

    const staleNotifications = this.detectStaleNotifications();
    if (staleNotifications) errors.push(staleNotifications);

    return errors;
  }

  // Reset to initial state (for disconnect)
  reset() {
    this.currentState = MachineState.DISCONNECTED;
    this.context = { ...initialContext };
    this.notify();
  }
}

export const stateMachine = new StateMachine();
