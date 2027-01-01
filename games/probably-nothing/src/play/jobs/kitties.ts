import type { Ride } from "../../ride/ride.ts";
import { ENVELOPES } from "../../story/script.ts";
import { REST_SECONDS } from "../../story/talk.ts";
import { Scales } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { COMES_DOWN_FROM, TrayJob } from "./tray-job.ts";

const { hall: HALL, line: GM9_SEES_IT } = ENVELOPES.kitties!;

/** One place left, and a cat and an envelope on the scales for it. */
class Envelope extends TrayJob<Scales> {
  readonly steps: Step[] = [
    ...[2, 3].map((bid): Step => ({ id: `bid-${bid}`, tick: String(bid - 1), isDone: () => this.machine.bid >= bid, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  readonly speaksFrom = this.stopAt + COMES_DOWN_FROM;

  constructor() {
    super({ id: "kitties-envelope", page: "kitties", hall: HALL, intoHall: 5.35, trayWords: "please don't push" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<Scales> {
    return Scales.load(audio, gfx.reducedMotion);
  }
  /** While it is still rolling, or whoever stands there waits for the slip until he has finished. */
  protected override arrive(): void {
    void this.ride.services.talk.say([GM9_SEES_IT], { after: REST_SECONDS });
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
}

export const jobs: (() => Job)[] = [() => new Envelope()];
