import { approach } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { ShapeSorter } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const GLOW = 0.9;

/** An intelligence test. Only what fits gets in, and then a rat finds out that nobody gets it out again. */
class IntelligenceTest extends TrayJob<ShapeSorter> {
  readonly steps: Step[] = [
    { id: "square", tick: "1", isDone: () => this.machine.isIn, act: () => this.machine.next ?? { do: "wait" } },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: "genesis-blocks", page: "genesis", hall: 10, trayWords: "do not lick the blocks" });
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<ShapeSorter> {
    return ShapeSorter.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isIn;
  }
  /** The light that runs through the blocks. */
  override update(dt: number): void {
    super.update(dt);
    const { machine, ride } = this;
    const [, train] = ride.borrowedLights;
    if (!machine.isIn) return;
    train.color.set("#ffb65a");
    train.intensity = machine.light === null ? 0 : approach(train.intensity, GLOW, 12, dt);
    if (machine.light !== null) machine.group.localToWorld(machine.lightAt(train.position));
  }
}

export const jobs: (() => Job)[] = [() => new IntelligenceTest()];
