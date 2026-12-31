/**
 * Something that hangs on a spring. Each step is worked out from the formula of its swing and not from the step before, so it is in the same place at 30
 * pictures a second as at 144.
 */
export class Spring {
  value = 0;
  /** In its own unit a second. */
  speed = 0;
  private readonly rate: number;
  private readonly damping: number;

  /** `damping` is a share of what makes it come back without swinging: 0 never comes to rest, and 1 never goes past its goal. */
  constructor(swingsASecond: number, damping: number) {
    this.rate = swingsASecond * Math.PI * 2;
    // At exactly 1 the formula divides by nothing.
    this.damping = Math.min(damping, 0.9999);
  }
  /** Goes on towards `goal` for a moment, and returns where it is then. */
  to(goal: number, dt: number): number {
    const { rate, damping } = this;
    const swings = rate * Math.sqrt(1 - damping * damping);
    const away = this.value - goal;
    const pushed = (this.speed + damping * rate * away) / swings;
    const [left, cos, sin] = [Math.exp(-damping * rate * dt), Math.cos(swings * dt), Math.sin(swings * dt)];
    const now = left * (away * cos + pushed * sin);
    this.speed = left * swings * (pushed * cos - away * sin) - damping * rate * now;
    return (this.value = goal + now);
  }
  /** Pushes it so that it goes `far` before it comes back, from rest. */
  push(far: number): void {
    const { rate, damping } = this;
    const swings = rate * Math.sqrt(1 - damping * damping);
    const top = Math.atan2(swings, damping * rate);
    this.speed += (far * swings) / (Math.exp((-damping * rate * top) / swings) * Math.sin(top));
  }
}
