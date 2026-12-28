import type { Stretch } from "../world/line.ts";

const lay = (halls: number, turn = 0, climb = 0): Stretch => ({ halls, turn, climb });
/** One long slope, together with the ones around it. */
const slope = (halls: number, turn: number, climb: number): Stretch => ({ halls, turn, climb, steady: true });

/** Which way the line goes in each chapter: halls, degrees to the left, metres up. */
export const LINES: Record<string, Stretch[]> = {
  // The drop at 12 is the prize for the first repair.
  genesis: [lay(1), lay(1, 15, -1.3), lay(2, -50, 0.9), lay(2), lay(1), lay(1)],
  // Straight through the fork.
  dao: [lay(1), lay(1, 20, -0.7), lay(1, -15), lay(2), lay(2), lay(1, 15, 0.7)],
  // Traffic.
  kitties: [lay(1), lay(1, 20), lay(1, 20, 0.7), lay(1), lay(3, 50), lay(1)],
  // A helter-skelter, from 21 to 30.
  defi: [lay(1), lay(1, -20, -0.9), lay(2), lay(2), lay(1), lay(1), lay(1, -15, 0.7)],
  // The fee rose by about an eighth a hall, and so does the floor.
  jpegs: [lay(2), lay(1, 10), slope(1, -10, 0.8), slope(2, 25, 1.3), slope(1, 0, 0.8), slope(1, 0, 0.8), slope(1, -15, 0.8)],
  // Two and a half metres for every cent that was lost.
  peg: [lay(1), slope(2, -15, -0.5), slope(1, -15, -0.6), slope(2, 0, -1), slope(1, -10, -0.5), slope(1, -5, -0.7)],
  // Rattling, then smooth.
  merge: [lay(1), lay(1, 15, 0.5), lay(7)],
  // You never see round it.
  halt: [lay(3), lay(2, 15), lay(2), lay(1, 10)],
  // Dips to 83.6 cents and comes back.
  weekend: [lay(3), lay(1, 5), lay(5, -10)],
  // Who's round the bend?
  letters: [lay(2), lay(1, 20), lay(3), lay(1, 15), lay(1, 15)],
  // Climbing to now.
  head: [lay(1), lay(4, -55, 2), lay(4), lay(1), lay(1, -15, 1)],
  // Down, until help comes. Straight again where the sock lies, or an upright telephone never has it in the picture.
  locks: [lay(1), lay(2, 50, -1.7), lay(3), lay(1, 10, 0.5), lay(2)],
  // Uphill, into the sun.
  morning: [lay(4, 0, 2.4), lay(2, 40, 1.3), lay(2, 0, 1.8), lay(2)],
};
