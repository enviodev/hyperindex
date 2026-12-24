import type { Ride } from "../../ride/ride.ts";
import { ENVELOPES } from "../../story/script.ts";
import { SixPlaces } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const { hall: HALL, line: GM9_SEES_IT } = ENVELOPES.kitties!;

/** Six places, six cats, and an envelope that has offered less than any of them. */
class Envelope extends TrayJob<SixPlaces> {
  readonly opening = [HALL];
  readonly steps: Step[] = [
    ...[2, 3].map((bid): Step => ({ id: `bid-${bid}`, tick: String(bid - 1), isDone: () => this.machine.bid >= bid, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: "kitties-envelope", page: "kitties", hall: HALL, intoHall: 5.35, trayWords: "please don't push" });
  }
  protected build({ services: { audio, gfx }, level }: Ride): Promise<SixPlaces> {
    return SixPlaces.load(audio, level.blocks[HALL]!.number, gfx.reducedMotion);
  }
  /** While it is still rolling, or whoever stands there waits for the slip until he has finished. */
  protected override arrive(): void {
    void this.ride.services.talk.say([GM9_SEES_IT]);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
}

export const jobs: (() => Job)[] = [() => new Envelope()];
