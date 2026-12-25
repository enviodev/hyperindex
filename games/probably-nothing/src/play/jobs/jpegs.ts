import type { Ride } from "../../ride/ride.ts";
import { PictureStamp } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** The same picture on everything, three times over, and only one gold label. */
class StampTheDuck extends TrayJob<PictureStamp> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `stamp-${count}`, tick: String(count), isDone: () => this.machine.goes >= count, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: "jpegs-stamp", page: "jpegs", hall: 14, trayWords: "please do touch" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<PictureStamp> {
    return PictureStamp.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.goes === 3;
  }
}

export const jobs: (() => Job)[] = [() => new StampTheDuck()];
