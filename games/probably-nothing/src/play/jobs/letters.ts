import type { Ride } from "../../ride/ride.ts";
import { LetterStreet } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const HALL = 13;
const SEALED = /^Sealed\. ([0-9a-f]+)/;

/** Three real letters, five doors, and nothing on the outside that says which. */
class Letters extends TrayJob<LetterStreet> {
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({ id: `letter-${count}`, tick: String(count), isDone: () => this.machine.posted >= count, act: () => this.machine.next ?? { do: "wait" } })),
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: "letters-post", page: "letters", hall: HALL, trayWords: "no peeking" });
  }
  protected build({ services: { audio }, level }: Ride): Promise<LetterStreet> {
    const seals = level.blocks.slice(HALL - 1).flatMap(({ targets }) => targets.flatMap(({ label }) => SEALED.exec(label)?.[1] ?? []));
    return LetterStreet.load(audio, seals.slice(0, 3));
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
  override update(dt: number): void {
    super.update(dt);
    this.shineOnDoor();
  }
  /** What comes out of a door when it opens. */
  private shineOnDoor(): void {
    const [, porch] = this.ride.borrowedLights;
    porch.color.set("#ffb65a");
    porch.intensity = this.machine.glow * 0.17;
    this.machine.group.localToWorld(this.machine.lightAt(porch.position));
  }
}

export const jobs: (() => Job)[] = [() => new Letters()];
