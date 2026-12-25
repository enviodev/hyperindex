import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Piece } from "../../world/tunnel.ts";
import { PoliteDoors } from "../machines/polite-doors.ts";
import { SoonClock } from "../machines/soon-clock.ts";
import { Temptation } from "./temptation.ts";

const LOCKS = { hall: FORKS.snooze.hall, into: 3.2, side: 1, x: 1.42 } as const;
const ENGINE = { hall: 12, into: 6.4, side: 1, x: 1.62 } as const;
/** From the clock to the first pair of doors. */
const DOORS_AFTER = 2.1;
/** Metres that the light goes along the doors while they open. */
const DOORS_LIT = 4;
/** What is higher than this comes down with the cardboard, and what is this close stays over the head of whoever is driving: behind the cardboard, nobody sees that. */
const OVERHEAD = 2.5;
const CLOSE = HALL_LENGTH * 1.2;
/** On top of the wagon, where there is nothing in front of it. */
const PEERS_AT = 0.3;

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
    const { clock, at, ride } = this;
    if (clock.ringsAgain) return new THREE.Vector3(0, 1.72, ride.z - 2);
    // Once it is asleep, there is something else to look at.
    if (clock.since !== null && clock.since > 0.2) return new THREE.Vector3(0.15, 1.5, at.z - 5);
    return new THREE.Vector3(at.x - 0.25, 1.2, at.z);
  }
  override update(dt: number): void {
    super.update(dt);
    const { doors, clock, ride } = this;
    doors.group.visible = clock.group.visible || clock.since !== null;
    if (!doors.group.visible) return;
    doors.update(clock.since, ride.camera.position.z - doors.group.position.z);
    if (!clock.ringsAgain) this.light(doors.dropped > 0 ? 0 : 1, dt, clock.since === null ? undefined : new THREE.Vector3(0, 2, doors.group.position.z + 1.1 - doors.opened * DOORS_LIT));
  }
  /** It goes out before the roof comes down, or it would burn a hole in that. */
  override get torch(): number {
    return 1 - smoothstep(1.9, 2.6, this.clock.since ?? 0);
  }
  protected fall(_since: number, dt: number): void {
    const { doors, clock, ride } = this;
    const { dropped } = doors;
    if (dropped > 0) ride.tunnel.falls = comeDown(dropped, ride.z);
    if (!clock.ringsAgain) return;
    // Everything else is under the cardboard.
    const { position } = ride.camera;
    clock.group.rotation.y = 0;
    clock.group.position.set(0.02, PEERS_AT, position.z - 1.5);
    this.light(1, dt);
    const [lamp] = ride.borrowedLights;
    lamp.position.set(0.2, 1.75, position.z - 0.7);
  }
  override dispose(): void {
    super.dispose();
    this.doors.dispose();
  }
}
const lowered = new THREE.Matrix4();
/** The further away, the sooner. */
const comeDown = (dropped: number, eye: number) => (matrix: THREE.Matrix4, _piece: Piece): THREE.Matrix4 => {
  const { elements } = matrix;
  if (elements[13]! < OVERHEAD) return matrix;
  const far = 1 + ((-elements[14]! / HALL_LENGTH) % 1) * 0.6;
  lowered.copy(matrix).elements[13] = Math.max(Math.abs(elements[14]! - eye) < CLOSE ? OVERHEAD : 0.1, elements[13]! - dropped * far);
  return lowered;
};

/** One that has been put off for years. It does no harm, and that is the trouble with it. */
class NewEngine extends Temptation {
  constructor(ride: Ride, clock: SoonClock) {
    super({ ride, machine: clock, card: "snooze", lines: TEMPTED.engine, stands: ENGINE, brake: "new engine" });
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
export const loadNewEngine = async (ride: Ride): Promise<Temptation> => new NewEngine(ride, await loadClock(ride, "NEW ENGINE,", Infinity));
