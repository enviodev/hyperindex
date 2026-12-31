import type * as THREE from "three";
import type { Hands, Task } from "../play/hands.ts";
import type { Act } from "../play/quest.ts";
import { line } from "../world/line.ts";
import { clamp } from "./math.ts";

export type Action = "press" | "go" | "back" | "skip" | "pause" | "whistle";

const KEYS: Record<string, Action> = {
  Space: "go",
  Enter: "skip",
  Escape: "pause",
  KeyP: "pause",
};
/** While there is a wagon to drive these are its keys. Otherwise they push the pointer up and down, as the last two always do. */
const DRIVING_KEYS: Record<string, Action> = { KeyW: "go", ArrowUp: "go", KeyS: "back", ArrowDown: "back" };
const AIMS = { up: ["KeyW", "ArrowUp", "KeyR"], down: ["KeyS", "ArrowDown", "KeyF"] };
/** Pixels in a line and in a page of a mouse wheel that counts in those. */
const WHEEL_UNITS = [1, 16, 400];
/** These also write, so not while something is being typed on. */
const PRESS_KEYS = ["KeyE", "ShiftLeft"];
/** Pulls the cord of the whistle for as long as it is down. It writes as well. */
const WHISTLE_KEY = "KeyT";

/** How far across the picture a pretend hand moves in a second. */
const HAND_SPEED = 2.6;

/** Mouse, keyboard and touch, as one pair of hands. */
export class Input {
  /** Where what is carried hangs, -1 to 1 on both axes, y up: on the pointer, but a little above a finger, which would cover it. */
  readonly aim = { x: 0, y: 0 };
  /** Where the finger or the mouse is. The light, the eye and a press are exactly there. */
  readonly finger = { x: 0, y: 0 };
  /** Whether that was a finger. It isn't anywhere between two touches. */
  byTouch = false;
  /** The mouse is on the picture, and not on its way to something else. */
  isHere = true;
  /** The press ended because something got in the way, not because anybody let go. */
  wasInterrupted = false;
  /** Takes every key while something is being typed on. */
  onKey: ((event: KeyboardEvent) => void) | null = null;
  /** Somebody sits in a wagon that goes where they say. */
  drives = false;
  /** Pixels that the mouse wheel has been turned since the last picture: away from whoever turns it is less than nothing. */
  wheel = 0;
  /** Told by the hands in every picture. While the light is on something to press, Enter presses it. Otherwise it skips a line. */
  isOnThing = false;
  readonly held = new Set<Action>();
  readonly keys = new Set<string>();
  readonly usesTouch = matchMedia("(pointer: coarse)").matches;
  private readonly pressed = new Set<Action>();
  private readonly released = new Set<Action>();
  private readonly canvas: HTMLCanvasElement;
  private performance: Performance | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey) return;
      const isTyping = this.onKey !== null;
      this.onKey?.(event);
      if (event.repeat) return;
      this.keys.add(event.code);
      const action = KEYS[event.code] ?? (this.drives && !isTyping ? DRIVING_KEYS[event.code] : undefined);
      const isPress = event.code === "Enter" && !isTyping && this.isOnThing;
      if (isPress) this.press("press");
      else if (action) this.press(action);
      if (!isTyping && PRESS_KEYS.includes(event.code)) this.press("press");
      if (!isTyping && event.code === WHISTLE_KEY) this.press("whistle");
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.code)) event.preventDefault();
    });
    addEventListener("keyup", (event) => {
      const wasDown = this.keys.delete(event.code);
      const action = KEYS[event.code] ?? DRIVING_KEYS[event.code];
      if (action) this.release(action);
      if (event.code === WHISTLE_KEY) this.release("whistle");
      if (wasDown && (event.code === "Enter" || PRESS_KEYS.includes(event.code))) this.release("press");
    });
    canvas.addEventListener("wheel", (event) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      this.wheel += event.deltaY * WHEEL_UNITS[event.deltaMode]!;
    }, { passive: false });
    addEventListener("blur", () => this.interrupt());
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary) return;
      canvas.setPointerCapture(event.pointerId);
      this.point(event);
      if (event.button === 0) this.press("press");
    });
    canvas.addEventListener("pointermove", (event) => {
      if (event.isPrimary) this.point(event);
    });
    canvas.addEventListener("pointerleave", (event) => (this.isHere = event.pointerType === "touch"));
    canvas.addEventListener("pointerup", (event) => {
      if (event.isPrimary && event.button === 0) this.release("press");
    });
    canvas.addEventListener("pointercancel", (event) => {
      if (event.isPrimary) this.interrupt();
    });
  }

  /** How big the picture is, in the pixels a finger is measured in. */
  get size(): { width: number; height: number } {
    return { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
  }

  private point(event: PointerEvent): void {
    const bounds = this.canvas.getBoundingClientRect();
    this.byTouch = event.pointerType === "touch";
    this.isHere = true;
    this.finger.x = clamp(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -1, 1);
    this.finger.y = clamp(1 - ((event.clientY - bounds.top) / bounds.height) * 2, -1, 1);
    this.aim.x = this.finger.x;
    // Less so at the bottom, or nothing there could be reached.
    const lift = this.byTouch ? 0.22 * clamp((this.finger.y + 1) / 0.4, 0, 1) : 0;
    this.aim.y = clamp(this.finger.y + lift, -1, 1);
  }
  private pointTo(x: number, y: number): void {
    this.isHere = true;
    this.finger.x = this.aim.x = clamp(x, -1, 1);
    this.finger.y = this.aim.y = clamp(y, -1, 1);
  }

  press(action: Action): void {
    if (this.held.has(action)) return;
    this.held.add(action);
    this.pressed.add(action);
  }
  release(action: Action): void {
    if (this.held.delete(action)) this.released.add(action);
  }
  releaseAll(): void {
    this.keys.clear();
    for (const action of [...this.held]) this.release(action);
  }
  private interrupt(): void {
    this.wasInterrupted ||= this.held.has("press");
    this.releaseAll();
  }
  justPressed(action: Action): boolean {
    return this.pressed.has(action);
  }
  justReleased(action: Action): boolean {
    return this.released.has(action);
  }

  /** Lets the arrow keys, WASD, R and F push the pointer around, for playing without a mouse. */
  steer(dt: number): void {
    this.isOnThing = false;
    const x = Number(this.keys.has("KeyD") || this.keys.has("ArrowRight")) - Number(this.keys.has("KeyA") || this.keys.has("ArrowLeft"));
    const isHeld = (keys: string[]) => Number(keys.some((key) => this.keys.has(key) && !(this.drives && key in DRIVING_KEYS)));
    const y = isHeld(AIMS.up) - isHeld(AIMS.down);
    if (x !== 0 || y !== 0) this.pointTo(this.finger.x + x * dt * 1.7, this.finger.y + y * dt * 1.9);
  }
  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.wasInterrupted = false;
    this.wheel = 0;
  }

  // ---- Playing by itself ----

  /** Does what a player would to get this done, a little each time. Call it before the place is updated. */
  perform(act: Act, dt: number, hands: Hands): void {
    if (act.do === "wait" || act.do === "choose" || act.do === "shine") {
      this.release("press");
      this.performance = null;
      if (act.do === "shine") this.moveTowards(act.at, dt, hands.camera);
      return;
    }
    if (this.performance?.task.grip !== act.grip) {
      this.release("press");
      this.performance = { task: act, phase: "reach", since: 0, along: 0 };
    }
    const play = this.performance;
    play.task = act;
    play.since += dt;
    const next = (phase: Performance["phase"]) => {
      play.phase = phase;
      play.since = 0;
    };
    if (play.phase === "rest") {
      if (play.since > 0.6) next("reach");
    } else if (play.phase === "reach") {
      if (this.moveTowards(hands.pointOf(act.grip), dt, hands.camera) > 0.02) return;
      this.press("press");
      play.along = hands.pulled(act.grip);
      next("move");
    } else if (this.moveOn(play, dt, hands) || play.since > 6) {
      this.release("press");
      next("rest");
    }
  }
  /** With the button down. Returns true once it can be let go. */
  private moveOn(play: Performance, dt: number, hands: Hands): boolean {
    const { task } = play;
    const { grip } = task;
    if (task.do === "press") return play.since > 0.1;
    // Still too far away: hold on, and it comes nearer.
    if (hands.held !== grip) {
      this.moveTowards(hands.pointOf(grip), dt, hands.camera);
      return grip.verb === "pull" && hands.pulled(grip) > 0.7;
    }
    if (task.do === "carry") {
      const end = task.to.on.localToWorld(task.to.at.clone());
      const origin = grip.object.getWorldPosition(end.clone());
      this.moveTowards(hands.pointOf(grip).sub(origin).add(end), dt, hands.camera);
      return origin.distanceTo(end) < 0.2 && play.since > 0.25;
    }
    if (grip.verb !== "pull") return true;
    play.along = Math.min(1, play.along + dt * 1.1);
    const { x, y } = hands.pointerAt(play.along);
    this.pointTo(x, y);
    return false;
  }
  /** Returns how far it still is, in widths of half the picture. */
  private moveTowards(point: THREE.Vector3, dt: number, camera: THREE.Camera): number {
    const { x, y, z } = line.toWorld(point).project(camera);
    // Behind the eye everything is upside down.
    if (z > 1) return 1;
    const [dx, dy] = [clamp(x, -0.95, 0.95) - this.finger.x, clamp(y, -0.95, 0.95) - this.finger.y];
    const distance = Math.hypot(dx, dy);
    const share = Math.min(1, (HAND_SPEED * dt) / Math.max(distance, 1e-6));
    this.pointTo(this.finger.x + dx * share, this.finger.y + dy * share);
    return distance * (1 - share);
  }
}

interface Performance {
  task: Task;
  phase: "reach" | "move" | "rest";
  since: number;
  /** How far along the path of a handle. */
  along: number;
}
