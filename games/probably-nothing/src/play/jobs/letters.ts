import type { Ride } from "../../ride/ride.ts";
import { BeadMaze } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** One letter, five doors, and everybody looks. */
class Letters extends TrayJob<BeadMaze> {
  readonly steps: Step[] = [
    { id: "letter", tick: "1", isDone: () => this.machine.isDelivered, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];

  constructor() {
    super({ id: "letters-bead", page: "letters", hall: 13, trayWords: "no peeking" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<BeadMaze> {
    return BeadMaze.load(audio, gfx.reducedMotion);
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
  /** What comes out of the right door when it opens. */
  private shineOnDoor(): void {
    const [, porch] = this.ride.borrowedLights;
    porch.color.set("#ffb65a");
    porch.intensity = this.machine.glow * 0.17;
    this.machine.group.localToWorld(this.machine.lightAt(porch.position));
  }
}

export const jobs: (() => Job)[] = [() => new Letters()];
