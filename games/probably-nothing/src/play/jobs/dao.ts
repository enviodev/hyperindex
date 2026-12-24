import type { Ride } from "../../ride/ride.ts";
import { MarbleMachine } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** One marble is owed, and three rings of the bell are paid, because it only writes things down afterwards. */
class Bell extends TrayJob<MarbleMachine> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `ring-${count}`, tick: String(count), isDone: () => this.machine.rung >= count, act: () => (this.bell.enabled ? { do: "press", grip: this.bell } : { do: "wait" }) })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: "dao-bell", page: "dao", hall: 12, intoHall: 7.65, trayWords: "it only does what it says" });
  }
  private get bell() {
    return this.machine.grips[0]!;
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<MarbleMachine> {
    return MarbleMachine.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.paid > 0;
  }
}

export const jobs: (() => Job)[] = [() => new Bell()];
