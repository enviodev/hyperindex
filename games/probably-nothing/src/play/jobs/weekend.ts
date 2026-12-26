import type { Ride } from "../../ride/ride.ts";
import { RolyPoly } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** The lamp over the tray. */
const LAMP = { leaning: 1.9, standing: 2.6 };

/** A dollar that can't stay upright until somebody can look in the bank again. */
class LeaningDollar extends TrayJob<RolyPoly> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    ...["saturday", "sunday"].map((id, i): Step => ({
      id,
      isDone: () => this.machine.stoodUp > i,
      act: () => (this.machine.grips[0]!.enabled ? { do: "pull", grip: this.machine.grips[0]! } : { do: "wait" }),
    })),
    { id: "see", hint: null, isDone: () => this.isDone, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: "weekend-dollar", page: "weekend", hall: 38, intoHall: 5.35, trayWords: "back on monday" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<RolyPoly> {
    return RolyPoly.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
  protected override get lampLevel(): number {
    return this.isDone ? LAMP.standing : LAMP.leaning;
  }
}

export const jobs: (() => Job)[] = [() => new LeaningDollar()];
