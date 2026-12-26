import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { JackInTheBox } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const HALL = 20;
const ID = "head-jack";

/** One round of a crank, for somebody who reads everything once. */
class Crank extends TrayJob<JackInTheBox> {
  /** The clerk has something to say as it rolls in. */
  readonly opening = [HALL];
  readonly steps: Step[] = [
    { id: "crank", tick: "1", isDone: () => this.machine.isWound, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: ID, page: "head", hall: HALL, trayWords: "please wait here" });
  }
  protected async build({ services: { audio, gfx, talk } }: Ride): Promise<JackInTheBox> {
    const box = await JackInTheBox.load(audio, gfx.reducedMotion);
    box.onLonely = () => void talk.say([JOB_LINES[ID].said], { givesWay: true });
    return box;
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isWound;
  }
}

export const jobs: (() => Job)[] = [() => new Crank()];
