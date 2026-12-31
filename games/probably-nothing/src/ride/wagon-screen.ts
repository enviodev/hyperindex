import { formatAnswer } from "../story/lines.ts";
import { FONTS } from "../engine/text.ts";
import { clearScreen, PHOSPHOR_DIM, wrap, write } from "../world/screen.ts";
import { yearOf } from "../world/year.ts";
import type { Ride } from "./ride.ts";
import { YearCounter } from "./year-counter.ts";

/** Seconds that the year takes to get there: at the start and the end of a ride, and between two halls. The wagon waits for the first. */
const YEARS_RUN = { far: 1.6, near: 0.8 };
/** Seconds from one look at whether anything on it is another to the next. */
const EVERY = 0.25;
/** The units that it is written in. */
const SCREEN = { width: 512, height: 384, year: 196, yearSize: 184, fact: 274, factSize: 46, factRow: 56 };

/** The television of the wagon: the year outside, and one true thing about it. */
export class WagonScreen {
  readonly years: YearCounter;
  private readonly ride: Ride;
  /** The year at home. */
  private readonly home = new Date().getFullYear();
  private drawIn = 0;
  /** What it says now. */
  private drawn: string | null = null;

  constructor(ride: Ride) {
    this.ride = ride;
    this.years = new YearCounter(this.home, ride.services.gfx.reducedMotion);
    ride.brakes.set("years", 0);
  }
  /** Something on it is another, or somebody else has drawn on it. */
  drawAgain(): void {
    this.drawIn = 0;
    this.drawn = null;
  }
  /** On to the year of this hall. The wagon waits for the first one: whoever comes from today sees how far it is. */
  turnTheYear(dt: number): void {
    const { years, ride } = this;
    const isFirst = ride.brakes.has("years");
    if (!ride.arrived) years.runTo(yearOf(ride.hall.data), isFirst ? YEARS_RUN.far : YEARS_RUN.near);
    const heard = years.update(dt);
    ride.sounds.year(heard);
    if (years.isRunning || heard) this.drawIn = Math.min(this.drawIn, 0);
    if (isFirst && !years.isRunning) ride.brakes.delete("years");
  }
  /** All the way to today, at the end of the line. */
  runHome(): void {
    this.years.runTo(this.home, YEARS_RUN.far);
  }
  update(dt: number): void {
    this.drawIn -= dt;
    if (this.drawIn > 0) return;
    this.drawIn = EVERY;
    this.draw();
  }
  private draw(): void {
    const { ride, years } = this;
    const { screen } = ride.cart;
    const word = ride.temptations.find(({ everySign }) => everySign)?.everySign;
    const { run } = ride.services.backend;
    const decimals = run?.spec.measure.kind === "sum" ? run.spec.measure.decimals : 0;
    const fact = run ? `${run.spec.contract.name}: ${formatAnswer(run.progress.answer, decimals)}` : years.isRunning || ride.arrived || ride.hall.data.drawn ? "" : (ride.setPiece.fact?.(ride) ?? "");
    const says = word ?? `${years.year}\n${fact}`;
    if (says === this.drawn) return;
    this.drawn = says;
    const context = clearScreen(screen);
    if (word) {
      write(context, word, screen.canvas.width * 0.12, screen.canvas.height * 0.62, screen.canvas.height * 0.36, undefined, 600, screen.canvas.width * 0.76);
      return screen.commit();
    }
    context.save();
    context.scale(screen.canvas.width / SCREEN.width, screen.canvas.height / SCREEN.height);
    context.textAlign = "center";
    write(context, String(years.year), SCREEN.width / 2, SCREEN.year, SCREEN.yearSize, undefined, 600);
    context.font = `600 ${SCREEN.factSize}px ${FONTS.screen}`;
    for (const [i, row] of wrap(context, fact, SCREEN.width - 40).entries()) write(context, row, SCREEN.width / 2, SCREEN.fact + i * SCREEN.factRow, SCREEN.factSize, PHOSPHOR_DIM, 600, SCREEN.width - 40);
    context.restore();
    screen.commit();
  }
}
