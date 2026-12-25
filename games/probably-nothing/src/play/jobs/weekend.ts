import type { Ride } from "../../ride/ride.ts";
import { WeekendBank } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** The lamp over the tray. */
const LAMP = { shut: 1.6, open: 2.6 };

/** A bank that is shut until Monday, and what a dollar in it was worth to people until then. */
class Blind extends TrayJob<WeekendBank> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    ...["saturday", "sunday", "monday"].map((id, i): Step => ({
      id,
      isDone: () => this.machine.daysSeen > i,
      act: () => (this.cord.enabled ? { do: "pull", grip: this.cord } : { do: "wait" }),
    })),
    { id: "see", hint: null, isDone: () => this.isDone, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: "weekend-blind", page: "weekend", hall: 25, trayWords: "back on monday" });
  }
  private get cord() {
    return this.machine.grips[0]!;
  }
  protected build({ services }: Ride): Promise<WeekendBank> {
    return WeekendBank.load(services.audio);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
  protected override get lampLevel(): number {
    return this.isDone ? LAMP.open : LAMP.shut;
  }
}

export const jobs: (() => Job)[] = [() => new Blind()];
