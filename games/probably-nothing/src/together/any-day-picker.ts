// Choosing a day on the terminal: three presses, for whoever has no keyboard, or typed as 27 3 2019.
import { DAY_ONE } from "./any-day.ts";
import { DAY_PAGE } from "./any-day-lines.ts";

export interface Cell {
  label: string;
  /** Null for a day before the railway, or after the tape. */
  press: (() => void) | null;
  /** From 0. */
  column: number;
  row: number;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const two = (value: number) => String(value).padStart(2, "0");
const DIGITS = 8;

export class DayPicker {
  /** The last day on the tape. */
  private readonly last: string;
  private readonly onChosen: (day: string) => void;
  private year: number | null = null;
  private month: number | null = null;
  /** Digits so far, as day, month, year. */
  private typed = "";
  problem = "";

  constructor(last: string, onChosen: (day: string) => void) {
    this.last = last;
    this.onChosen = onChosen;
  }

  get question(): string {
    return this.year === null ? DAY_PAGE.year : this.month === null ? DAY_PAGE.month : DAY_PAGE.day;
  }
  /** What has been chosen or typed, to go beside the title. */
  get soFar(): string {
    if (this.typed) return [this.typed.slice(0, 2), this.typed.slice(2, 4), this.typed.slice(4)].filter(Boolean).join(" ");
    return [this.month === null ? "" : MONTHS[this.month - 1]!, this.year ?? ""].filter(Boolean).join(" ").toUpperCase();
  }
  /** How many cells go beside one another: four years or months, or the days of a week. */
  get columns(): number {
    return this.month === null ? 4 : 7;
  }
  get cells(): Cell[] {
    const { year, month } = this;
    const grid = (labels: string[], isOpen: (index: number) => boolean, choose: (index: number) => void, skip = 0): Cell[] =>
      labels.map((label, index) => ({ label, press: isOpen(index) ? () => choose(index) : null, column: (index + skip) % this.columns, row: Math.floor((index + skip) / this.columns) }));
    if (year === null) {
      const first = Number(DAY_ONE.slice(0, 4));
      return grid(Array.from({ length: Number(this.last.slice(0, 4)) - first + 1 }, (_, i) => String(first + i)), () => true, (i) => (this.year = first + i));
    }
    if (month === null) {
      const nameOf = (i: number) => `${year}-${two(i + 1)}`;
      return grid(MONTHS, (i) => nameOf(i) >= DAY_ONE.slice(0, 7) && nameOf(i) <= this.last.slice(0, 7), (i) => (this.month = i + 1));
    }
    const dayOf = (i: number) => `${year}-${two(month)}-${two(i + 1)}`;
    const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
    // The week starts on a Monday.
    const skip = (new Date(dayOf(0)).getUTCDay() + 6) % 7;
    return grid(Array.from({ length }, (_, i) => String(i + 1)), (i) => dayOf(i) >= DAY_ONE && dayOf(i) <= this.last, (i) => this.onChosen(dayOf(i)), skip);
  }
  /** One step back. False when there was none to take. */
  back(): boolean {
    this.problem = "";
    if (this.typed) this.typed = "";
    else if (this.month !== null) this.month = null;
    else if (this.year !== null) this.year = null;
    else return false;
    return true;
  }
  /** Returns whether the key meant something. */
  key(key: string): boolean {
    if (key === "Backspace") this.typed = this.typed.slice(0, -1);
    else if (key === " " || key === "/" || key === "." || key === "-") {
      // "3 5 2021" is as good as "03052021".
      if (this.typed.length === 1 || this.typed.length === 3) this.typed = `${this.typed.slice(0, -1)}0${this.typed.at(-1)}`;
    } else if (/^\d$/.test(key) && this.typed.length < DIGITS) this.typed += key;
    else return false;
    this.problem = "";
    if (this.typed.length === DIGITS) this.finish();
    return true;
  }
  private finish(): void {
    const day = `${this.typed.slice(4)}-${this.typed.slice(2, 4)}-${this.typed.slice(0, 2)}`;
    this.typed = "";
    const time = Date.parse(day);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== day) this.problem = DAY_PAGE.noSuchDay;
    else if (day < DAY_ONE) this.problem = DAY_PAGE.tooEarly;
    else if (day > this.last) this.problem = DAY_PAGE.tooLate;
    else this.onChosen(day);
  }
}
