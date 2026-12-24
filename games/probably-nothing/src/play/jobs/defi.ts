import * as THREE from "three";
import type { Actor } from "../../life/life.ts";
import type { Ride } from "../../ride/ride.ts";
import { TRAY } from "../machines/tray.ts";
import { LemonPool } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** Where the lamp and the slip don't hide them. */
const BESIDE = { x: 1.98, ahead: TRAY.ahead + 0.5 };

/** The same yam three times, for fewer lemons every time. */
class ThreeYams extends TrayJob<LemonPool> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `yam-${count}`, tick: String(count), isDone: () => this.machine.goes >= count, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isSettled, act: () => ({ do: "wait" }) },
  ];
  /** One got here early. The other is next. */
  private early!: Actor;
  private late!: Actor;

  constructor() {
    super({ id: "defi-yams", page: "defi", hall: 13, trayWords: "help yourself" });
  }
  protected build(ride: Ride): Promise<LemonPool> {
    const { audio, gfx } = ride.services;
    const place = (side: -1 | 1) => new THREE.Vector3(side * BESIDE.x, 0, this.stopAt - BESIDE.ahead);
    [this.early, this.late] = [ride.life.cast("queuer", ["lemon"]), ride.life.cast("queuer", ["yam"])];
    this.early.put(place(1));
    this.early.hold("lemon");
    this.early.do("show");
    this.late.put(place(-1));
    this.late.hold("yam");
    return LemonPool.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.goes === 3;
  }
  override update(dt: number): void {
    super.update(dt);
    // One yam buys next to nothing by now.
    if (this.machine.isSettled) this.late.do("sit");
  }
}

export const jobs: (() => Job)[] = [() => new ThreeYams()];
