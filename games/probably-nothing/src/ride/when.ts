import type { LevelData } from "../../shared/types.ts";

/** Halls that show another day than the box in them, first and last, and what stands on the card where it begins. Null: nothing but the year. */
interface OtherDay {
  halls: readonly [from: number, to: number];
  year: number;
  card: string | null;
}
const day = (from: number, to: number, year: number, card: string | null): OtherDay => ({ halls: [from, to], year, card });

/** Whatever isn't here is as old as its own box. What is here is drawn to show something true. */
export const OTHER_DAYS: Partial<Record<string, readonly OtherDay[]>> = {
  genesis: [day(0, 1, 2010, "May 2010"), day(2, 2, 2011, "May 2011")],
  dao: [day(0, 1, 2016, "April 2016"), day(2, 2, 2016, "June 2016"), day(7, 7, 2016, null)],
  kitties: [day(7, 7, 2018, "January 2018")],
  defi: [day(8, 8, 2020, "The next night")],
  jpegs: [day(0, 1, 2021, "May 2021"), day(2, 2, 2021, "Summer 2021"), day(8, 8, 2022, "2 May 2022")],
  peg: [day(0, 1, 2022, "Spring 2022")],
  merge: [day(8, 8, 2022, "A quarter of an hour later")],
  halt: [day(0, 1, 2014, "February 2014"), day(7, 7, 2025, "February 2025")],
  weekend: [day(0, 1, 2023, "Friday, 10 March 2023"), day(5, 7, 2023, "Sunday, 12 March 2023"), day(8, 8, 2023, "Monday, 13 March 2023")],
  morning: [day(0, 5, 2019, "Winter 2019")],
};

/** Puts the other days on the ride, without the prices of the box that is there. */
export function drawOtherDays(level: LevelData, look: string): void {
  for (const { halls: [from, to], year, card } of OTHER_DAYS[look] ?? []) {
    for (const [i, block] of level.blocks.slice(from, to + 1).entries()) {
      // The wagon starts past the card of the first hall of all.
      block.drawn = { year, card: from + i === Math.max(from, 1) ? card : null };
      delete block.price;
      delete block.paidOut;
      delete block.collected;
    }
  }
}
