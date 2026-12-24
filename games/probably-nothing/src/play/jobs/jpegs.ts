import * as THREE from "three";
import type { Actor } from "../../life/life.ts";
import type { Ride } from "../../ride/ride.ts";
import { scrap } from "../../world/workshop.ts";
import { PictureCopier } from "../machines.ts";
import { TRAY } from "../machines/tray.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** Where the lamp and the slip don't hide them. */
const BESIDE = { x: 1.98, ahead: TRAY.ahead + 0.5, apart: 0.8 };
/** How high the middle of a picture is that somebody carries over their head. */
const OVERHEAD = 1.27;
/** How far off with it they go. */
const OFF = 9;
const HANDOVER_SECONDS = 0.5;

/** Somebody who has got a picture for nothing. */
interface Collector {
  actor: Actor;
  /** Which copy they take. */
  copy: number;
  /** Where that was, and for how long they have had it. Null before that. */
  taken: { picture: THREE.Object3D; from: THREE.Vector3; seconds: number } | null;
}

/** Three copies of a picture, and one row of people who had it. */
class Copies extends TrayJob<PictureCopier> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `copy-${count}`, tick: String(count), isDone: () => this.machine.goes >= count, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isSettled, act: () => ({ do: "wait" }) },
  ];
  private collectors: Collector[] = [];

  constructor() {
    super({ id: "jpegs-copies", page: "jpegs", hall: 41, trayWords: "please do touch" });
  }
  protected build(ride: Ride): Promise<PictureCopier> {
    const { audio, gfx } = ride.services;
    this.collectors = [2, 1].map((copy, i) => {
      const actor = ride.life.cast("queuer");
      actor.put(new THREE.Vector3(BESIDE.x, 0, this.stopAt - BESIDE.ahead - i * BESIDE.apart));
      return { actor, copy, taken: null };
    });
    return PictureCopier.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.goes === 3;
  }
  override update(dt: number): void {
    super.update(dt);
    if (!this.machine.isSettled) return;
    for (const [i, collector] of this.collectors.entries()) this.carryOff(collector, i, dt);
  }
  private carryOff(collector: Collector, i: number, dt: number): void {
    const { actor, copy } = collector;
    if (!collector.taken) {
      const picture = this.machine.give(copy);
      this.ride.scene.attach(picture);
      collector.taken = { picture, from: picture.position.clone(), seconds: -i * 0.35 };
    }
    const { taken } = collector;
    const { x, z } = actor.at;
    taken.seconds += dt;
    const t = Math.min(1, Math.max(0, taken.seconds) / HANDOVER_SECONDS);
    if (t === 1 && taken.seconds - dt < HANDOVER_SECONDS) actor.go(new THREE.Vector3(BESIDE.x, 0, z - OFF), "trot");
    taken.picture.position.lerpVectors(taken.from, new THREE.Vector3(x, OVERHEAD, z), t).y += Math.sin(t * Math.PI) * 0.3 + (t === 1 && !actor.isThere ? Math.abs(Math.sin(taken.seconds * 8)) * 0.05 : 0);
  }
  override dispose(): void {
    super.dispose();
    // What somebody has walked off with isn't on the machine any more.
    for (const { taken } of this.collectors) if (taken) scrap(taken.picture);
  }
}

export const jobs: (() => Job)[] = [() => new Copies()];
