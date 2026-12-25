import * as THREE from "three";
import { HEAD_TALL, NECK } from "../../life/bodies.ts";
import type { Actor } from "../../life/life.ts";
import type { Ride } from "../../ride/ride.ts";
import { scrap } from "../../world/workshop.ts";
import { HammerBench } from "../machines.ts";
import { TRAY } from "../machines/tray.ts";
import { yamShape } from "../machines/yam-button.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** Between the slip and the shelves. */
const NEXT_IN_LINE = { x: -2, ahead: TRAY.ahead - 0.2 };
/** How high a yam lies on his head. */
const ON_HEAD = NECK + HEAD_TALL + 0.065;
/** How far off he goes. */
const OFF = 9;

/** Three yams, three blows, and fewer lemons for every one. */
class HitTheYam extends TrayJob<HammerBench> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `yam-${count}`, tick: String(count), isDone: () => this.machine.goes >= count, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  /** He has one yam as well, and he can count. */
  private customer!: { actor: Actor; yam: THREE.Object3D; hasSeenEnough: boolean };
  private time = 0;

  constructor() {
    super({ id: "defi-yams", page: "defi", hall: 13, trayWords: "mind your thumb" });
  }
  protected async build(ride: Ride): Promise<HammerBench> {
    const { audio, gfx } = ride.services;
    const actor = ride.life.cast("queuer");
    actor.put(new THREE.Vector3(NEXT_IN_LINE.x, 0, this.stopAt - NEXT_IN_LINE.ahead));
    const yam = await yamShape();
    ride.scene.add(yam);
    this.customer = { actor, yam, hasSeenEnough: false };
    return HammerBench.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.goes === 3;
  }
  override update(dt: number): void {
    super.update(dt);
    const { customer } = this;
    const { x, z } = customer.actor.at;
    // One yam buys next to nothing by now, so he keeps his.
    if (this.machine.isOver && !customer.hasSeenEnough) {
      customer.hasSeenEnough = true;
      customer.actor.go(new THREE.Vector3(NEXT_IN_LINE.x, 0, z - OFF), "trot");
    }
    this.time += dt;
    customer.yam.position.set(x, ON_HEAD + (customer.actor.isThere ? 0 : Math.abs(Math.sin(this.time * 8)) * 0.05), z);
  }
  override dispose(): void {
    super.dispose();
    scrap(this.customer.yam);
  }
}

export const jobs: (() => Job)[] = [() => new HitTheYam()];
