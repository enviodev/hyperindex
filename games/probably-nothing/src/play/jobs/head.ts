import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { PatientReader } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const HALL = 20;
const ID = "head-questions";

/** One pile of questions, for somebody who reads everything once. */
class Questions extends TrayJob<PatientReader> {
  /** The Rate Limiter has something to say as it rolls in. */
  readonly opening = [HALL];
  readonly steps: Step[] = [
    { id: "questions", tick: "1", isDone: () => this.machine.isAsked, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: ID, page: "head", hall: HALL, trayWords: "please wait here" });
  }
  protected async build({ services: { audio, gfx, talk } }: Ride): Promise<PatientReader> {
    const reader = await PatientReader.load(audio, gfx.reducedMotion);
    reader.onLonely = () => void talk.say([JOB_LINES[ID].said]);
    return reader;
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.knows;
  }
}

export const jobs: (() => Job)[] = [() => new Questions()];
