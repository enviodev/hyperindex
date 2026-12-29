import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { MarbleTower } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** One ball goes in once, and comes round three times. One marble is owed and three are paid, because it only writes things down afterwards. */
class OneBall extends TrayJob<MarbleTower> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({
      id: `lap-${count}`, tick: String(count), isDone: () => this.machine.rung >= count, act: () => this.machine.next ?? { do: "wait" },
      // Nobody has anything to do until it has written that down.
      ...(count === 3 && { begin: () => void this.ride.services.talk.say([JOB_LINES["dao-bell"].said], { givesWay: true }) }),
    })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }), showsAt: () => this.machine.sum },
  ];
  constructor() {
    super({ id: "dao-bell", page: "dao", hall: 4, intoHall: 7.65, trayWords: "it only does what it says" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<MarbleTower> {
    return MarbleTower.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.paid > 0;
  }
}

export const jobs: (() => Job)[] = [() => new OneBall()];
