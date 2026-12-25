import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";

/** Seconds a paint takes to cover a hall, and to leave it again. Slower than anything that could be taken for a flash. */
export const PAINT_SECONDS = { covers: 2.2, leaves: 1.1 } as const;

/** One colour for all there is in a hall, when that is the joke. It is only ever told what is wanted: how fast it gets there is decided here. */
export class HallPaint {
  readonly color = new THREE.Color();
  /** What it is on its way to. Null: everything keeps the colours it has. */
  wanted: THREE.Color | null = null;
  /** How bright the lamp of the hall gets for it, whatever has been read there, from 0 to 1. It stays on when the paint leaves, so that all ends in warm light. */
  lamp = 0;
  private lampOn = 0;
  private share = 0;

  /** 0 to 1, how much of it there is. */
  get amount(): number {
    return smoothstep(0, 1, this.share);
  }
  get lampLevel(): number {
    return this.lamp * this.lampOn;
  }
  update(dt: number): void {
    // One colour never turns into another: that would be mud. The first one leaves.
    if (this.share === 0 && this.wanted) this.color.copy(this.wanted);
    const isRight = this.wanted?.equals(this.color) ?? false;
    this.share = clamp(this.share + (isRight ? dt / PAINT_SECONDS.covers : -dt / PAINT_SECONDS.leaves), 0, 1);
    this.lampOn = Math.max(this.lampOn, this.amount);
  }
}
