import type { Stretch } from "../world/line.ts";

const lay = (halls: number, turn = 0, climb = 0): Stretch => ({ halls, turn, climb });
/** One long slope, together with the ones around it. */
const slope = (halls: number, turn: number, climb: number): Stretch => ({ halls, turn, climb, steady: true });

/** Which way the line goes in each chapter: halls, degrees to the left, metres up. */
export const LINES: Record<string, Stretch[]> = {
  // The drop at 12 is the prize for the first repair.
  genesis: [lay(2), lay(3, 35, -3), lay(3, -60, 1), lay(4), lay(3, 0, -5), lay(4, 70), lay(4), lay(4, -65, -1), lay(4), lay(4, 55, 3), lay(9)],
  // Straight through the fork.
  dao: [lay(2), lay(4, 60, -2), lay(3, -40), lay(6), lay(3, 45, -3), lay(9), lay(2, -25), lay(3), lay(4, 50, 2), lay(3, 0, -4), lay(5)],
  // Traffic.
  kitties: [lay(2), lay(2, 35), lay(3, -60), lay(3, 60), lay(3, -60), lay(3, 60, 2), lay(2), lay(3, -45, 2), lay(2), lay(3), lay(3, 50), lay(3, 0, -4), lay(3, -45), lay(9)],
  // A helter-skelter, from 21 to 30.
  defi: [lay(2), lay(3, 40, 2), lay(3, -50, -2), lay(3), lay(1, 0, 1), lay(4), lay(2, -20, 2), lay(3), lay(3, 65, -6), lay(3, -65, -4), lay(3, 45, -1), lay(3), lay(4, -40, 2), lay(7)],
  // The fee rose by about an eighth a hall, and so does the floor.
  jpegs: [lay(4), lay(4, 35), slope(5, -45, 3.2), slope(4, 50, 2.6), slope(4, -40, 2.6), slope(4, 0, 2.6), slope(4, 55, 2.6), slope(4, 0, 2.6), slope(5, -50, 3.2), slope(3, 40, 1.9), lay(3)],
  // Two and a half metres for every cent that was lost.
  peg: [lay(1), slope(11, -60, -2.2), slope(8, -80, -3.8), slope(3, -15, -2), slope(3, 0, -1.5), slope(10, -85, -4), slope(7, -30, -3.8), lay(1)],
  // Rattling, then smooth.
  merge: [lay(2), lay(5, 60, 2), lay(4, -60, -2), lay(5, 60, 2), lay(28)],
  // You never see round it.
  halt: [lay(6), lay(18, 100), lay(5), lay(14, 80), lay(1)],
  // Dips to 83.6 cents and comes back.
  weekend: [lay(8), lay(8, 20), lay(7), lay(2, 0, -3.5), lay(2), lay(2, 0, 3.5), lay(15, -25)],
  // Who's round the bend?
  letters: [lay(5), lay(4, 55), lay(6), lay(4, -65, -2), lay(4, 65), lay(4, -50, -3), lay(6), lay(5, 60), lay(6)],
  // Climbing to now.
  head: [lay(2), lay(4, 45, 3), lay(4, -55, 2), lay(12), lay(4, 45, 3), lay(6), lay(4, -45, 3), lay(4)],
  // Down, until help comes.
  locks: [lay(3), lay(3, 45, -2), lay(3, -60), lay(3, 60, -2), lay(3, -45, -2), lay(7), lay(6, 50, 2), lay(12)],
  // Uphill, into the sun.
  morning: [lay(5, 0, 3), lay(4, 60, 2), lay(6, 0, 4), lay(5)],
};
