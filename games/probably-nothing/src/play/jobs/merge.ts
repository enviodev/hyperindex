import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { LampThatStaysOn } from "../machines.ts";
import type { Job, Quests, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const ID = "merge-engine";
/** The last block that was made by guessing. */
const HALL = 23;

/** The battery has clicked on, and everybody watches what comes of it. The hall's own machines stop with the hamsters. */
export const isBatteryOn = ({ current }: Pick<Quests, "current">): boolean => current?.job.id === ID && current.step.id === "see";

/** Two hamsters keep a lamp on, until somebody pushes a battery up to it while it shines. */
class TwoHalves extends TrayJob<LampThatStaysOn> {
  readonly steps: Step[] = [
    { id: "push", tick: "1", hint: JOB_LINES[ID].said, isDone: () => this.machine.since !== null, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: ID, page: "merge", hall: HALL, trayWords: "please don't feed the hamsters", intoHall: 7.9 });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<LampThatStaysOn> {
    return LampThatStaysOn.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.since !== null;
  }
}

export const jobs: (() => Job)[] = [() => new TwoHalves()];
