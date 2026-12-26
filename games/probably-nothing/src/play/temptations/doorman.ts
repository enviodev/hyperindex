import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { DoormanDesk } from "../machines/doorman-desk.ts";
import { Temptation } from "./temptation.ts";
import { TEMPTING_INTO } from "./where.ts";

const STANDS = { hall: FORKS.doorman.hall, into: TEMPTING_INTO.doorman, side: 1, x: 1.62 } as const;
/** A doorman who lets everybody on, and the stamp that he has never used. */
class Doorman extends Temptation {
  private readonly desk: DoormanDesk;
  constructor(ride: Ride, desk: DoormanDesk) {
    super({ ride, machine: desk, card: "doorman", lines: TEMPTED.doorman, stands: STANDS });
    this.desk = desk;
  }
  protected get lookAt(): THREE.Vector3 {
    const { desk, at } = this;
    return new THREE.Vector3(at.x - (desk.since === null ? 0.12 : 0.4), 1.15, at.z);
  }
  override update(dt: number): void {
    super.update(dt);
    this.light(0.35 + this.desk.lamplight * 0.65, dt);
  }
  /** Or nobody could read what is on his forehead. */
  override get torch(): number {
    return 1 - this.near * 0.5;
  }
  protected fall(): void {
    const { desk, ride } = this;
    desk.standBefore(ride.z);
    // The wagon was standing on it, too.
    ride.cart.group.position.y = -Math.min(desk.dropped, 1.5);
  }
}

export const loadDoorman = async (ride: Ride): Promise<Temptation> => new Doorman(ride, await DoormanDesk.load(ride.services.audio, ride.services.gfx.reducedMotion));
