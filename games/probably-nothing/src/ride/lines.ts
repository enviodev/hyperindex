import type { Stretch } from "../world/line.ts";

const lay = (halls: number, turn = 0, climb = 0): Stretch => ({ halls, turn, climb });
/** One long slope, together with the ones around it. */
const slope = (halls: number, turn: number, climb: number): Stretch => ({ halls, turn, climb, steady: true });

/** Which way the line goes in each chapter: halls, degrees to the left, metres up. */
export const LINES: Record<string, Stretch[]> = {
  // The drop at 12 is the prize for the first repair.
  genesis: [lay(1), lay(3, 35, -3), lay(3, -60, 1), lay(3), lay(2, 0, -3.3), lay(1), lay(1), lay(2, 30, 1.5), lay(3)],
  // Straight through the fork.
  dao: [lay(1), lay(4, 60, -2), lay(2, -25), lay(5), lay(5), lay(1, -10), lay(2, 25, 1), lay(1, 0, -1.3), lay(3)],
  // Traffic.
  kitties: [lay(2), lay(1, 20), lay(2, -40), lay(1, 20), lay(1, -20), lay(1, 20, 0.7), lay(2, -30, 1.3), lay(1), lay(2), lay(3, 50), lay(2, -30), lay(4)],
  // A helter-skelter, from 21 to 30.
  defi: [lay(1), lay(2, 25, 1.3), lay(3, -50, -2), lay(3), lay(1, 0, 1), lay(2), lay(2), lay(2, 45, -4), lay(1, -20, -1.3), lay(1, 15, -0.3), lay(2), lay(2, -20, 1), lay(5)],
  // The fee rose by about an eighth a hall, and so does the floor.
  jpegs: [lay(4), lay(3, 25), slope(3, -25, 1.9), slope(2, 25, 1.3), slope(3, -30, 2), slope(2, 0, 1.3), slope(1, 15, 0.7), slope(2, 0, 1.3), slope(2, -20, 1.3), slope(1, 15, 0.6)],
  // Two and a half metres for every cent that was lost.
  peg: [lay(1), slope(4, -20, -0.8), slope(4, -40, -1.9), slope(1, -5, -0.7), slope(2, 0, -1), slope(2, -15, -0.8), slope(4, -15, -2.2)],
  // Rattling, then smooth.
  merge: [lay(1), lay(3, 35, 1.2), lay(1, -15, -0.5), lay(5, 60, 2), lay(16)],
  // You never see round it.
  halt: [lay(4), lay(6, 35), lay(3), lay(5, 30), lay(1)],
  // Dips to 83.6 cents and comes back.
  weekend: [lay(6), lay(3, 10), lay(2), lay(11, -20)],
  // Who's round the bend?
  letters: [lay(3), lay(2, 30), lay(3), lay(1, -15, -0.5), lay(1, 15), lay(2, -25, -1.5), lay(1), lay(2, 25), lay(1)],
  // Climbing to now.
  head: [lay(1), lay(3, 35, 2.2), lay(4, -55, 2), lay(7), lay(2, 20, 1.5), lay(2), lay(3, -35, 2.2), lay(1)],
  // Down, until help comes.
  locks: [lay(3), lay(3, 45, -2), lay(1, -20), lay(3, 60, -2), lay(2, -30, -1.3), lay(3), lay(2, 15, 0.7), lay(6)],
  // Uphill, into the sun.
  morning: [lay(4, 0, 2.4), lay(4, 60, 2), lay(4, 0, 2.7), lay(3)],
};
