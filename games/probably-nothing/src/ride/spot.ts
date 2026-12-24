import type * as THREE from "three";
import type { Ride } from "./ride.ts";

/** Something that answers to the lamp being held on it, and isn't a record. */
export class Spot {
  readonly position: THREE.Vector3;
  /** How long the lamp has been on it, in seconds. */
  held = 0;
  /** Lit for long enough. Also stops the aim from leaning towards it. */
  read = false;
  private readonly seconds: number;
  private waiting: (() => void)[] = [];
  constructor(position: THREE.Vector3, seconds = 0.5) {
    this.position = position;
    this.seconds = seconds;
  }
  update(ride: Ride, dt: number): void {
    if (this.read) return;
    if (ride.cart.power > 0.15 && ride.cart.lights(this.position) > 0.12) this.held += dt;
    else this.held = Math.max(0, this.held - dt * 0.5);
    if (this.held < this.seconds) return;
    this.read = true;
    for (const done of this.waiting.splice(0)) done();
  }
  get share(): number {
    return Math.min(1, this.held / this.seconds);
  }
  lit(): Promise<void> {
    return this.read ? Promise.resolve() : new Promise((done) => this.waiting.push(done));
  }
}
