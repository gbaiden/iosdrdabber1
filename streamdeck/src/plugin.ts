import streamDeck, {
  SingletonAction,
  type DialAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type KeyAction,
  type KeyDownEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { rig, type View } from "./rig.js";
import { profileKey, rigDial, rigKey } from "./render.js";

type Settings = { profile?: string };
type Any = KeyAction<Settings> | DialAction<Settings>;

const FLASH_MS = 1800;

/**
 * One on-screen key or dial. Keeps its own flash message and pending state,
 * and redraws whenever the shared rig state changes.
 */
class Slot {
  flash?: string;
  pending = false;
  aim?: number;           // dial: profile being turned to, not sent yet
  private flashTimer?: NodeJS.Timeout;
  private unsub: () => void;
  private lastImage = "";

  constructor(readonly action: Any, public settings: Settings, private draw: (s: Slot, v: View) => string) {
    this.unsub = rig.subscribe(() => this.paint());
    rig.hold();
  }

  paint(): void {
    const img = this.draw(this, rig.current);
    if (img === this.lastImage) return; // unchanged: don't resend every second
    this.lastImage = img;
    if (this.action.isDial()) void this.action.setFeedback({ canvas: img });
    else void this.action.setImage(img);
  }

  say(msg: string): void {
    this.flash = msg;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.flash = undefined; this.paint(); }, FLASH_MS);
    this.paint();
  }

  async run(action: string, args: Record<string, unknown> = {}): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    this.paint();
    const r = await rig.command(action, args);
    this.pending = false;
    if (r.ok) this.paint();
    else {
      this.say(r.short ?? "REFUSED");
      void this.action.showAlert();
    }
  }

  dispose(): void {
    clearTimeout(this.flashTimer);
    this.unsub();
    rig.release();
  }
}

const slots = new Map<string, Slot>();

/** Fire if ready, stop if firing; anything else says why it can't. */
async function fireOrStop(slot: Slot): Promise<void> {
  const v = rig.current;
  if (v.phase === "heating" || v.phase === "firing") return slot.run("stop");
  if (v.phase === "ready") return slot.run("start");
  slot.say({ asleep: "NO RIG", appoff: "APP OFF", nokey: "SET KEY", badkey: "BAD KEY", setup: "SETUP", neterr: "NO NET" }[v.phase] ?? "NOT READY");
  if (slot.action.isKey()) void slot.action.showAlert();
}

// ------------------------------------------------------------------- Rig

class RigAction extends SingletonAction<Settings> {
  override readonly manifestId = "com.skrunk.rigcontrol.rig";

  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    const slot = new Slot(ev.action, ev.payload.settings, (s, v) =>
      s.action.isDial() ? rigDial(v, s.flash, s.pending, s.aim) : rigKey(v, s.flash, s.pending));
    slots.set(ev.action.id, slot);
    if (ev.action.isDial()) void ev.action.setFeedbackLayout("layouts/rig-dial.json");
    slot.paint();
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    slots.get(ev.action.id)?.dispose();
    slots.delete(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    const slot = slots.get(ev.action.id);
    if (slot) await fireOrStop(slot);
  }

  override async onDialDown(ev: DialDownEvent<Settings>): Promise<void> {
    const slot = slots.get(ev.action.id);
    if (slot) await fireOrStop(slot);
  }

  /** Tapping the screen just re-reads the rig; it never fires. */
  override onTouchTap(_ev: TouchTapEvent<Settings>): void {
    void rig.poll();
  }

  /**
   * Turning picks a profile; it's sent once the dial stops for a moment, so
   * spinning past three profiles is one switch, not three.
   */
  override onDialRotate(ev: DialRotateEvent<Settings>): void {
    const slot = slots.get(ev.action.id);
    const v = rig.current;
    if (!slot) return;
    if (!v.state) { slot.say("NO RIG"); return; }
    if (v.phase === "heating" || v.phase === "firing") { slot.say("LOCKED"); return; }
    const from = slot.aim ?? v.state.profile ?? 1;
    slot.aim = ((((from - 1 + ev.payload.ticks) % 5) + 5) % 5) + 1;
    slot.paint();
    clearTimeout(aimTimers.get(ev.action.id));
    aimTimers.set(ev.action.id, setTimeout(async () => {
      const target = slot.aim;
      slot.aim = undefined;
      if (target && target !== rig.current.state?.profile) await slot.run("set_profile", { profile: target });
      else slot.paint();
    }, 500));
  }
}
const aimTimers = new Map<string, NodeJS.Timeout>();

// --------------------------------------------------------------- Profile

class ProfileAction extends SingletonAction<Settings> {
  override readonly manifestId = "com.skrunk.rigcontrol.profile";

  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    const slot = new Slot(ev.action, ev.payload.settings, (s, v) => profileKey(v, numberOf(s.settings), s.flash, s.pending));
    slots.set(ev.action.id, slot);
    slot.paint();
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    slots.get(ev.action.id)?.dispose();
    slots.delete(ev.action.id);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    const slot = slots.get(ev.action.id);
    if (!slot) return;
    slot.settings = ev.payload.settings;
    slot.paint();
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    const slot = slots.get(ev.action.id);
    if (!slot) return;
    const v = rig.current;
    const n = numberOf(slot.settings);
    if (!v.state) { slot.say(v.phase === "appoff" ? "APP OFF" : v.phase === "asleep" ? "NO RIG" : "NOT READY"); void ev.action.showAlert(); return; }
    if (v.state.profile === n) { void ev.action.showOk(); return; }
    if (v.phase === "heating" || v.phase === "firing") { slot.say("LOCKED"); void ev.action.showAlert(); return; }
    await slot.run("set_profile", { profile: n });
  }
}

const numberOf = (s: Settings) => Math.min(5, Math.max(1, Number(s.profile) || 1));

// ------------------------------------------------------------------ start

type Global = { apiKey?: string; local?: boolean; localPort?: number; localToken?: string };

streamDeck.settings.onDidReceiveGlobalSettings<Global>((ev) => {
  rig.setLocal(!!ev.settings.local, ev.settings.localPort, ev.settings.localToken);
  rig.setKey(ev.settings.apiKey);
});
streamDeck.actions.registerAction(new RigAction());
streamDeck.actions.registerAction(new ProfileAction());

await streamDeck.connect();
const g = await streamDeck.settings.getGlobalSettings<Global>();
rig.setLocal(!!g.local, g.localPort, g.localToken);
rig.setKey(g.apiKey);
