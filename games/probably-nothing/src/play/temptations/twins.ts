import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { SumCheckers } from "../machines/sum-checkers.ts";
import { Temptation } from "./temptation.ts";
import { TEMPTING_INTO } from "./where.ts";

const WORD = "FISH";
/** The sun comes down right in front of them, and somebody mends a computer right behind. */
const STANDS = { hall: FORKS.twins.hall, into: TEMPTING_INTO.twins, side: 1, x: 1.87 } as const;

/** Six check each other's sums, and two of those are different. A crate has more of the same kind, cheaper. */
class Twins extends Temptation {
  private readonly checkers: SumCheckers;
  private isEverywhere = false;
  constructor(ride: Ride, checkers: SumCheckers) {
    super({ ride, machine: checkers, card: "twins", lines: TEMPTED.twins, stands: STANDS });
    this.checkers = checkers;
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, checkers, at } = this;
    return checkers.isEverywhere ? new THREE.Vector3(0.4, 1.5, ride.z - 8) : new THREE.Vector3(at.x - 0.25, 1.05, at.z + 0.1);
  }
  override get everySign(): string | null {
    return this.isEverywhere ? WORD : null;
  }
  override update(dt: number): void {
    super.update(dt);
    // Before them and not beside them, or the first one shines whiter than its slate.
    this.light(1, dt, LAMP_AT);
  }
  override get torch(): number {
    return 1 - this.near * 0.5;
  }
  protected fall(): void {
    const { ride, checkers } = this;
    checkers.standBefore(ride.z);
    if (!checkers.isEverywhere || this.isEverywhere) return;
    this.isEverywhere = true;
    ride.tunnel.makeEverySignSay(WORD);
  }
}
const LAMP_AT = new THREE.Vector3(STANDS.x - 0.5, 2.1, -(STANDS.hall * HALL_LENGTH + STANDS.into) + 1.7);

export const loadTwins = async (ride: Ride): Promise<Temptation> => new Twins(ride, await SumCheckers.load(ride.services.audio, ride.services.gfx.reducedMotion));
