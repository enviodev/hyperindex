import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import type { Actor } from "../../life/life.ts";
import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { PromiseCupboard } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const HALL = 24;
const ID = "peg-cupboard";
/** Seconds to look inside, before anybody says anything about it. */
const LOOKING = 1.1;
/** Outside, where the wall hides them. */
const OUTSIDE = 4.4;
/** Seconds between one and the next. The first is on his way before the tray is down, so that nobody thinks it was the door. */
const NEXT_LEAVES = 4.5;
/** Metres before the stop. */
const COMING = 11;
/** Metres into the hall, a little past its door. */
const WAITING_AT = 11.8;
/** Between the tray and the note, where they are seen. */
const LANE = 1.85;

/** A promise on the door of a cupboard, and hardly anything behind it. */
class Cupboard extends TrayJob<PromiseCupboard> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    { id: "door", isDone: () => this.machine.isOpen, act: () => (this.door.enabled ? { do: "pull", grip: this.door } : { do: "wait" }) },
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
  private get door() {
    return this.machine.grips[0]!;
  }
  protected build(ride: Ride): Promise<PromiseCupboard> {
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
    return PromiseCupboard.load(ride.services.audio);
  }
  protected open(): void {
    this.machine.open();
    if (this.isSaying || this.machine.since < LOOKING) return;
    this.isSaying = true;
    void this.ride.services.talk.say([JOB_LINES[ID].said]).then(() => (this.isSaid = true));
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
    this.lookInside(dt);
  }
  /** A small light in the cupboard, for whatever there is to see. */
  private lookInside(dt: number): void {
    const { machine, ride } = this;
    const [, inside] = ride.borrowedLights;
    const isHere = ride.quests.current?.job === this;
    inside.color.set("#ffd9a0");
    machine.group.localToWorld(inside.position.set(0.1, 0.5, 0.34));
    inside.intensity = !isHere && inside.intensity < 0.01 ? 0 : approach(inside.intensity, isHere ? machine.shown * 0.5 : 0, 2.2, dt);
  }
}

export const jobs: (() => Job)[] = [() => new Cupboard()];
