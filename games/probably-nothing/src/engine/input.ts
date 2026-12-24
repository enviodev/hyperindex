import { clamp } from "./math.ts";

export type Action = "press" | "fast" | "skip" | "pause";

const KEYS: Record<string, Action> = {
  Space: "fast",
  Enter: "skip",
  Escape: "pause",
  KeyP: "pause",
};

/** Mouse, keyboard and touch, as one pair of hands. */
export class Input {
  /** Where the player points, -1 to 1 on both axes, y up. */
  readonly aim = { x: 0, y: 0 };
  /** Takes every key while something is being typed on. */
  onKey: ((event: KeyboardEvent) => void) | null = null;
  readonly held = new Set<Action>();
  readonly keys = new Set<string>();
  readonly usesTouch = matchMedia("(pointer: coarse)").matches;
  private readonly pressed = new Set<Action>();
  private readonly released = new Set<Action>();
  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey) return;
      this.onKey?.(event);
      if (event.repeat) return;
      this.keys.add(event.code);
      const action = KEYS[event.code];
      if (action) this.press(action);
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.code)) event.preventDefault();
    });
    addEventListener("keyup", (event) => {
      this.keys.delete(event.code);
      const action = KEYS[event.code];
      if (action) this.release(action);
    });
    addEventListener("blur", () => this.releaseAll());
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("pointerdown", (event) => {
      canvas.setPointerCapture(event.pointerId);
      this.point(event);
      if (event.button === 0) this.press("press");
    });
    canvas.addEventListener("pointermove", (event) => {
      this.point(event);
    });
    const up = (event: PointerEvent) => {
      if (event.button === 0) this.release("press");
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  }

  private point(event: PointerEvent): void {
    const bounds = this.canvas.getBoundingClientRect();
    this.aim.x = clamp(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -1, 1);
    // A thumb covers what it points at, so touch aims a little above it.
    const lift = event.pointerType === "touch" ? 0.22 : 0;
    this.aim.y = clamp(1 - ((event.clientY - bounds.top) / bounds.height) * 2 + lift, -1, 1);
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
  justPressed(action: Action): boolean {
    return this.pressed.has(action);
  }
  justReleased(action: Action): boolean {
    return this.released.has(action);
  }

  /** Lets the arrow keys and WASD push the pointer around, for playing without a mouse. */
  steer(dt: number): void {
    const x = Number(this.keys.has("KeyD") || this.keys.has("ArrowRight")) - Number(this.keys.has("KeyA") || this.keys.has("ArrowLeft"));
    const y = Number(this.keys.has("KeyW") || this.keys.has("ArrowUp")) - Number(this.keys.has("KeyS") || this.keys.has("ArrowDown"));
    this.aim.x = clamp(this.aim.x + x * dt * 1.7, -1, 1);
    this.aim.y = clamp(this.aim.y + y * dt * 1.9, -1, 1);
  }
  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
  }
}
