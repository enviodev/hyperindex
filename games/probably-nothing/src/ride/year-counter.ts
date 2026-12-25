import { clamp, smoothstep } from "../engine/math.ts";

/** What the story calls today, until somebody has read a real clock. */
export const PRETEND_YEAR = 2140;
/** Seconds between two sounds of the counter, however fast it runs. */
const TICKS = 0.07;

/** The year on the wagon's screen, which runs from one to the next. */
export class YearCounter {
  private from: number;
  private to: number;
  private since = 0;
  private seconds = 0;
  private tickIn = 0;
  private readonly isStill: boolean;

  /** `isStill`: it changes once. */
  constructor(year: number, isStill: boolean) {
    this.from = this.to = year;
    this.isStill = isStill;
  }
  get year(): number {
    return Math.round(this.from + (this.to - this.from) * smoothstep(0, 1, this.seconds > 0 ? this.since / this.seconds : 1));
  }
  get isRunning(): boolean {
    return this.since < this.seconds;
  }
  runTo(year: number, seconds: number): void {
    if (year === this.to) return;
    this.from = this.year;
    this.to = year;
    this.since = 0;
    this.seconds = this.isStill ? 0 : seconds;
  }
  /** What is heard of it in this moment. */
  update(dt: number): "tick" | "lands" | null {
    if (!this.isRunning) return null;
    const before = this.year;
    this.since = clamp(this.since + dt, 0, this.seconds);
    this.tickIn -= dt;
    if (!this.isRunning) return "lands";
    if (this.year === before || this.tickIn > 0) return null;
    this.tickIn = TICKS;
    return "tick";
  }
}
