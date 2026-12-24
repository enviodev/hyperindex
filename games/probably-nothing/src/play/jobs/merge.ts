import { approach } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { HamsterEngine } from "../machines.ts";
import type { Job, Quests, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

const ID = "merge-plug";
/** The last block that was made by guessing. */
const HALL = 23;
const GOLD = 1.1;
const POWER_CUT = 0.7;

/** The big plug is out, and everybody watches what comes of it. The hall's own machines stop with it. */
export const isPlugOut = ({ current }: Pick<Quests, "current">): boolean => current?.job.id === ID && current.step.id === "see";

/** Everything on the line runs on hamsters, until somebody pulls the plug. */
class BigPlug extends TrayJob<HamsterEngine> {
  readonly steps: Step[] = [
    { id: "plug", hint: JOB_LINES[ID].said, isDone: () => this.machine.since !== null, act: () => (this.plug.enabled ? { do: "pull", grip: this.plug } : { do: "wait" }) },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  constructor() {
    super({ id: ID, page: "merge", hall: HALL, trayWords: "please don't feed the engine", intoHall: 7.9 });
  }
  private get plug() {
    return this.machine.grips[0]!;
  }
  protected build({ services: { audio, gfx } }: Ride): Promise<HamsterEngine> {
    return HamsterEngine.load(audio, gfx.reducedMotion);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return this.machine.isPaid;
  }
  /** The power is cut here too, but not so far that nobody sees who is lying down. */
  protected override get lampLevel(): number {
    return this.machine.since !== null && !this.isDone ? POWER_CUT : super.lampLevel;
  }
  override update(dt: number): void {
    super.update(dt);
    const [, gold] = this.ride.borrowedLights;
    const isHere = this.ride.quests.current?.job === this;
    gold.color.set("#ffc95e");
    this.machine.group.localToWorld(gold.position.set(0, 0.5, 0.42));
    gold.intensity = !isHere && gold.intensity < 0.01 ? 0 : approach(gold.intensity, isHere && this.machine.isPaid ? GOLD : 0, 3, dt);
  }
}

export const jobs: (() => Job)[] = [() => new BigPlug()];
