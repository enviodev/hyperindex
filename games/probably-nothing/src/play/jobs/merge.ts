import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { MagnetTrain } from "../machines.ts";
import type { Job, Quests, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const ID = "merge-engine";
/** The last block that was made by guessing. */
const HALL = 23;

/** The new engine has clicked on, and everybody watches what comes of it. The hall's own machines stop with the hamsters. */
export const isNewEngineOn = ({ current }: Pick<Quests, "current">): boolean => current?.job.id === ID && current.step.id === "see";

/** Two hamsters run a train, until somebody pushes another engine up behind it while it goes. */
class TwoHalves extends TrayJob<MagnetTrain> {
  readonly steps: Step[] = [
    { id: "push", tick: "1", hint: JOB_LINES[ID].said, isDone: () => this.machine.since !== null, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: ID, page: "merge", hall: HALL, trayWords: "please don't feed the engine", intoHall: 7.9 });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<MagnetTrain> {
    return MagnetTrain.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.since !== null;
  }
}

export const jobs: (() => Job)[] = [() => new TwoHalves()];
