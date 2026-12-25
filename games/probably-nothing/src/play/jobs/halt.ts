import type { Ride } from "../../ride/ride.ts";
import { PullAlongDuck } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** The lamp over the tray, before all of the string is out and after. */
const LAMP = { asking: 2.6, over: 1.3 };

/** A string that goes under a shutter, and everybody knows what is on the other end. */
class DucksString extends TrayJob<PullAlongDuck> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    { id: "string", isDone: () => this.machine.isPulled, act: () => (this.machine.grips[0]!.enabled ? { do: "pull", grip: this.machine.grips[0]! } : { do: "wait" }) },
    // Nobody is asked to pull a string that has come to its end.
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }), begin: () => this.ride.slip.takeOff(false) },
  ];

  constructor() {
    super({ id: "halt-duck", page: "halt", hall: 26, intoHall: 5.35, trayWords: "one duck, please" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<PullAlongDuck> {
    return PullAlongDuck.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return false;
  }
  protected override get lampLevel(): number {
    return this.machine.isPulled ? LAMP.over : LAMP.asking;
  }
}

export const jobs: (() => Job)[] = [() => new DucksString()];
