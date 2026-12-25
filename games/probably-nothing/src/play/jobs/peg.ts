import * as THREE from "three";
import type { Actor } from "../../life/life.ts";
import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { KnobPuzzle } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const HALL = 24;
const ID = "peg-coin";
/** Seconds to look at what is there, before anybody says anything about it. */
const LOOKING = 1.1;
/** Out there, where the wall hides them. */
const OUTSIDE = 4.4;
/** Seconds between one and the next. The first is on his way before the tray is down, so that nobody thinks it was the coin. */
const NEXT_LEAVES = 4.5;
/** Metres before the stop. */
const COMING = 11;
/** Metres into the hall, a little past its door. */
const WAITING_AT = 11.8;
/** Between the tray and the note, where they are seen. */
const LANE = 1.85;

/** A big coin with a promise on it, and hardly anything under it. */
class BigCoin extends TrayJob<KnobPuzzle> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    { id: "lift", isDone: () => this.machine.isLifted, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.isSaid, act: () => ({ do: "wait" }) },
  ];
  private isSaying = false;
  private isSaid = false;
  /** Customers with a suitcase, in bright coats, who go out through the hall's own door one by one. */
  private leavers: { actor: Actor; way: THREE.Vector3[] }[] = [];
  private seconds = 0;

  constructor() {
    super({ id: ID, page: "peg", hall: HALL, trayWords: "you may look" });
  }
  protected build(ride: Ride): Promise<KnobPuzzle> {
    const start = -HALL * HALL_LENGTH;
    const way = ride.tunnel.openings.find(({ hall, side, height }) => hall === HALL && side !== 0 && height > 2.5);
    this.leavers = [0, 1, 2].map((i) => {
      const actor = ride.life.cast("queuer", ["case"]);
      actor.hold("case");
      const side = way?.side ?? 1;
      actor.put(new THREE.Vector3(side * LANE, 0, start - WAITING_AT - i * 0.9));
      // Without a door they walk on, the way the line goes.
      return { actor, way: way ? [new THREE.Vector3(side * LANE, 0, way.z), new THREE.Vector3(side * OUTSIDE, 0, way.z)] : [new THREE.Vector3(side * LANE, 0, start - HALL_LENGTH * 3)] };
    });
    return KnobPuzzle.load(ride.services.audio);
  }
  protected open(): void {
    if (!this.isSaid) this.machine.open();
    if (this.isSaying || this.machine.since < LOOKING) return;
    this.isSaying = true;
    void this.ride.services.talk.say([JOB_LINES[ID].said]).then(() => {
      this.isSaid = true;
      this.machine.close();
    });
  }
  protected get isDone(): boolean {
    return false;
  }
  override update(dt: number): void {
    super.update(dt);
    if (this.ride.z - this.stopAt < COMING) this.seconds += dt;
    for (const [i, { actor, way }] of this.leavers.entries()) {
      if (this.seconds < i * NEXT_LEAVES || !actor.isThere) continue;
      const next = way.shift();
      if (next) actor.go(next, "stroll");
      else actor.hide();
    }
  }
}

export const jobs: (() => Job)[] = [() => new BigCoin()];
