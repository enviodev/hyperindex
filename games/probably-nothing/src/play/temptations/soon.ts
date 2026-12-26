import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { STRIKE } from "../../collapse/smash/smashes.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { PoliteDoors } from "../machines/polite-doors.ts";
import { SoonClock } from "../machines/soon-clock.ts";
import { Temptation } from "./temptation.ts";
import { TEMPTING_INTO } from "./where.ts";

const LOCKS = { hall: FORKS.snooze.hall, into: TEMPTING_INTO.snooze, side: 1, x: 1.42 } as const;
const BIG_SWITCH = { hall: 12, into: 6.4, side: 1, x: 1.62 } as const;
/** From the clock to the first pair of doors. */
const DOORS_AFTER = 2.1;
/** Metres that the light goes along the doors while they open. */
const DOORS_LIT = 4;

/** An alarm that says it is time to change the locks. */
class Snooze extends Temptation {
  private readonly clock: SoonClock;
  private readonly doors: PoliteDoors;
  constructor(ride: Ride, clock: SoonClock, doors: PoliteDoors) {
    super({ ride, machine: clock, card: "snooze", lines: TEMPTED.snooze, stands: LOCKS });
    [this.clock, this.doors] = [clock, doors];
    doors.group.position.z = this.at.z - DOORS_AFTER;
    ride.scene.add(doors.group);
  }
  protected get lookAt(): THREE.Vector3 {
    const { clock, at } = this;
    // Once it is asleep, there is something else to look at.
    if (clock.since !== null && clock.since > 0.2) return new THREE.Vector3(0.15, 1.5, at.z - 5);
    return new THREE.Vector3(at.x - 0.25, 1.2, at.z);
  }
  override update(dt: number): void {
    super.update(dt);
    const { doors, clock, ride } = this;
    doors.group.visible = clock.group.visible || clock.since !== null;
    if (!doors.group.visible) return;
    doors.update(clock.since, clock.since !== null && clock.momentAt(clock.since) >= STRIKE.at ? ride.tunnel.falls : null);
    this.light(1, dt, clock.since === null ? undefined : new THREE.Vector3(0, 2, doors.group.position.z + 1.1 - doors.opened * DOORS_LIT));
  }
  /** It goes out before the ball comes down, or it would burn a hole in that. */
  override get torch(): number {
    return 1 - smoothstep(1.6, 2.6, this.clock.since ?? 0);
  }
  protected fall(): void {}
  override dispose(): void {
    super.dispose();
    this.doors.dispose();
  }
}

/** One that has been put off for years. It does no harm, and that is the trouble with it. */
class BigSwitch extends Temptation {
  constructor(ride: Ride, clock: SoonClock) {
    super({ ride, machine: clock, card: "snooze", lines: TEMPTED.engine, stands: BIG_SWITCH });
  }
  protected get lookAt(): THREE.Vector3 {
    return new THREE.Vector3(this.at.x - 0.25, 1.2, this.at.z);
  }
  override update(dt: number): void {
    super.update(dt);
    this.light(1, dt);
  }
  protected fall(): void {}
}

const loadClock = ({ services: { audio, gfx } }: Ride, what: string, most: number) => SoonClock.load(audio, gfx.reducedMotion, { what, most });
export async function loadSnooze(ride: Ride): Promise<Temptation> {
  const [clock, doors] = await Promise.all([loadClock(ride, "THE LOCKS,", 2), PoliteDoors.load(ride.services.audio)]);
  return new Snooze(ride, clock, doors);
}
export const loadBigSwitch = async (ride: Ride): Promise<Temptation> => new BigSwitch(ride, await loadClock(ride, "BIG SWITCH,", Infinity));
