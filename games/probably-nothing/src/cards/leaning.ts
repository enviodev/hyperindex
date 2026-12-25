/** Degrees. */
const MOST = 9;
const BY_KEY = 3;
/** How much of what is left it does in a second: at rest again in 0.4 s. */
const FOLLOWS = 11;
const TURNS_IN = 0.5;
const NEAR_ENOUGH = 0.02;

/** How a card is held: it leans to where somebody points, goes back to rest, and turns over. */
export class Leaning {
  private readonly isStill: boolean;
  /** Degrees round the upright and the level axis: now, and where it is going. */
  private now = { yaw: 0, pitch: 0 };
  private to = { yaw: 0, pitch: 0 };
  /** 0 is the front and 1 the back. */
  private side = 0;
  isTurned = false;

  constructor(isStill: boolean) {
    this.isStill = isStill;
  }
  /** Of a place on it, from -1 to 1 both ways. Beyond its edges it leans no further. */
  pointAt(x: number, y: number): void {
    if (this.isStill) return;
    this.to = { yaw: within(x) * MOST, pitch: within(-y) * MOST };
  }
  /** One press of an arrow key. */
  nudge(right: number, down: number): void {
    if (this.isStill) return;
    this.to = { yaw: within((this.to.yaw + right * BY_KEY) / MOST) * MOST, pitch: within((this.to.pitch - down * BY_KEY) / MOST) * MOST };
  }
  rest(): void {
    this.to = { yaw: 0, pitch: 0 };
  }
  turn(): void {
    this.isTurned = !this.isTurned;
    if (this.isStill) this.side = Number(this.isTurned);
  }
  /** Whether there is more to come. */
  step(dt: number): boolean {
    const { now, to } = this;
    const share = 1 - Math.exp(-FOLLOWS * dt);
    for (const axis of ["yaw", "pitch"] as const) now[axis] = Math.abs(to[axis] - now[axis]) < NEAR_ENOUGH ? to[axis] : now[axis] + (to[axis] - now[axis]) * share;
    const goal = Number(this.isTurned);
    this.side += Math.sign(goal - this.side) * Math.min(Math.abs(goal - this.side), dt / TURNS_IN);
    return this.side !== goal || now.yaw !== to.yaw || now.pitch !== to.pitch;
  }
  get yaw(): number {
    return this.now.yaw;
  }
  get pitch(): number {
    return this.now.pitch;
  }
  /** Degrees that it has been turned over by. */
  get over(): number {
    return 180 * this.side ** 2 * (3 - 2 * this.side);
  }
  /** 0 to 1 and back, on its way over. */
  get lifted(): number {
    return Math.sin(this.side * Math.PI);
  }
}
const within = (share: number): number => Math.min(1, Math.max(-1, share));
