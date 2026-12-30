import type { Quality } from "../src/settings.ts";
import type { RideId } from "../src/together/rides.ts";
import type { Booked, Cost } from "./shared/booked.ts";

/** What a ride costs in the dearest of its halls, on a phone at medium quality. Everything counts, whether or not it is in the picture. */
export interface Measured {
  triangles: number;
  /** The same things once more, for the shadow of the torch and for that of the sun. */
  torchTriangles: number;
  sunTriangles: number;
  draws: number;
  lights: number;
  /** Different shaders. */
  programs: number;
  /** What toys can fall on or be pushed by, and the toys. */
  bodies: number;
  geometryKb: number;
  /** How often a dot of the picture is worked out before the nearest thing is on it. */
  dotsPerDot: number;
  /** Textures that are read for one dot of a wall between three lit lamps. */
  readsPerDot: number;
  /** Voices that lie ready while it lasts. */
  voicesMb: number;
  /** Files that nobody has asked for on an earlier ride. */
  filesKb: number;
  /** Triangles of the largest single thing. */
  largestPart: number;
  /** Things that have another place from one picture to the next while the wagon stands. */
  movingThings: number;
}
export type Column = keyof Measured;
export type Desk = Pick<Measured, "triangles" | "draws" | "lights" | "geometryKb">;

/**
 * What was measured, and not what is allowed: `limitOf` says that. `node scripts/show-budget.ts` measures again and prints everything beside it, and
 * `--lower` writes down what has become less. Whoever needs more says so in RAISED, with the reason, or puts it into a file of their own
 * in test/shared/booked while their work isn't in these numbers yet.
 */
export const MEASURED: Record<RideId, Measured> = {
  genesis: { triangles: 843573, torchTriangles: 503510, sunTriangles: 555068, draws: 190, lights: 10, programs: 55, bodies: 237, geometryKb: 27161, dotsPerDot: 2.03, readsPerDot: 29, voicesMb: 57.4, filesKb: 1140, largestPart: 8100, movingThings: 32 },
  dao: { triangles: 797726, torchTriangles: 519384, sunTriangles: 494884, draws: 212, lights: 10, programs: 53, bodies: 248, geometryKb: 30837, dotsPerDot: 2.1, readsPerDot: 29, voicesMb: 66.5, filesKb: 579, largestPart: 13680, movingThings: 46 },
  kitties: { triangles: 873345, torchTriangles: 515721, sunTriangles: 557618, draws: 219, lights: 10, programs: 55, bodies: 241, geometryKb: 32718, dotsPerDot: 1.79, readsPerDot: 29, voicesMb: 54.1, filesKb: 745, largestPart: 14112, movingThings: 63 },
  defi: { triangles: 838662, torchTriangles: 419479, sunTriangles: 521484, draws: 218, lights: 10, programs: 56, bodies: 222, geometryKb: 26763, dotsPerDot: 2.08, readsPerDot: 29, voicesMb: 56.1, filesKb: 319, largestPart: 8100, movingThings: 49 },
  jpegs: { triangles: 841955, torchTriangles: 422105, sunTriangles: 419790, draws: 229, lights: 10, programs: 58, bodies: 198, geometryKb: 29599, dotsPerDot: 2.2, readsPerDot: 29, voicesMb: 54.3, filesKb: 183, largestPart: 23456, movingThings: 58 },
  peg: { triangles: 703982, torchTriangles: 432297, sunTriangles: 411812, draws: 204, lights: 10, programs: 54, bodies: 223, geometryKb: 24744, dotsPerDot: 2.31, readsPerDot: 29, voicesMb: 54.8, filesKb: 194, largestPart: 8100, movingThings: 41 },
  merge: { triangles: 838848, torchTriangles: 398076, sunTriangles: 463796, draws: 193, lights: 10, programs: 54, bodies: 181, geometryKb: 28731, dotsPerDot: 2.01, readsPerDot: 29, voicesMb: 55.6, filesKb: 216, largestPart: 8440, movingThings: 84 },
  halt: { triangles: 570488, torchTriangles: 321764, sunTriangles: 338274, draws: 202, lights: 10, programs: 53, bodies: 170, geometryKb: 26272, dotsPerDot: 2.1, readsPerDot: 29, voicesMb: 55.5, filesKb: 215, largestPart: 8124, movingThings: 55 },
  weekend: { triangles: 674407, torchTriangles: 379332, sunTriangles: 373304, draws: 199, lights: 10, programs: 58, bodies: 217, geometryKb: 25165, dotsPerDot: 2.19, readsPerDot: 29, voicesMb: 54.6, filesKb: 191, largestPart: 8124, movingThings: 37 },
  letters: { triangles: 735570, torchTriangles: 402922, sunTriangles: 465654, draws: 188, lights: 11, programs: 57, bodies: 137, geometryKb: 30696, dotsPerDot: 3.26, readsPerDot: 29, voicesMb: 62.1, filesKb: 391, largestPart: 13040, movingThings: 37 },
  head: { triangles: 954469, torchTriangles: 528281, sunTriangles: 594856, draws: 223, lights: 13, programs: 57, bodies: 248, geometryKb: 35432, dotsPerDot: 2.07, readsPerDot: 29, voicesMb: 61.3, filesKb: 446, largestPart: 13040, movingThings: 55 },
  locks: { triangles: 979128, torchTriangles: 616089, sunTriangles: 600242, draws: 210, lights: 11, programs: 54, bodies: 253, geometryKb: 33828, dotsPerDot: 2.24, readsPerDot: 29, voicesMb: 57.7, filesKb: 274, largestPart: 13680, movingThings: 127 },
  morning: { triangles: 809602, torchTriangles: 585203, sunTriangles: 568158, draws: 229, lights: 13, programs: 70, bodies: 225, geometryKb: 33413, dotsPerDot: 2.18, readsPerDot: 29, voicesMb: 66.7, filesKb: 506, largestPart: 13040, movingThings: 63 },
};
/** Of these numbers, what the wagon takes with everything that is fixed to it. */
export const DESK: Desk = { triangles: 71328, draws: 53, lights: 2, geometryKb: 8857 };
/** These have been merged, and are in the numbers above: what they booked is no promise any more. */
export const IN_THE_NUMBERS: readonly string[] = ["books", "jokes-in-place", "scenes-fit", "words-and-save", "paper-instruments"];
/** Limits that somebody needed to be larger. */
export const RAISED: readonly { ride: RideId | "desk"; column: Column; to: number; why: string }[] = [];
/** That much more is less than one more shelf of toys. Whatever costs more has to be a decision. */
const SLACK = 1.08;
/** Columns that aren't counted in whole things. */
const PARTS_OF_ONE: Partial<Record<Column, number>> = { dotsPerDot: 100, voicesMb: 10 };
export const limitOf = (measured: number, column: Column): number => {
  // With one light more every shader is another one, and dearer: a share of a light is none.
  if (column === "lights") return measured;
  const parts = PARTS_OF_ONE[column] ?? 1;
  return Math.ceil(Number((measured * SLACK * parts).toFixed(6))) / parts;
};

/** What all new things together may add to a ride. It is less than half of what culling and far shapes set free. */
export const POT: Record<Cost, number> = { triangles: 60_000, draws: 12, lights: 0, programs: 4, bodies: 6, movingThings: 24, geometryKb: 512, filesKb: 80 };
/** What something booked under one name is allowed to add to which columns: a new thing has shadows too. */
const ADDS_TO: Record<Cost, readonly Column[]> = { triangles: ["triangles", "torchTriangles", "sunTriangles"], draws: ["draws"], lights: ["lights"], programs: ["programs"], bodies: ["bodies"], movingThings: ["movingThings"], geometryKb: ["geometryKb"], filesKb: ["filesKb"] };
/** What has been promised to a ride, and isn't in the numbers yet. */
export function promisedTo(ride: RideId, booked: Readonly<Record<string, Booked>>): Record<Cost, number> {
  const sums = Object.fromEntries(Object.keys(POT).map((cost) => [cost, 0])) as Record<Cost, number>;
  for (const [by, { costs = [] }] of Object.entries(booked)) {
    if (IN_THE_NUMBERS.includes(by)) continue;
    for (const { ride: of, ...adds } of costs) if (of === ride) for (const [cost, add] of Object.entries(adds) as [Cost, number][]) sums[cost] += add;
  }
  return sums;
}
/** The limits of a ride as they are now, with what others have promised to add. */
export function limitsOf(ride: RideId, promised: Record<Cost, number>): Measured {
  const limits = Object.fromEntries((Object.entries(MEASURED[ride]) as [Column, number][]).map(([column, measured]) => [column, RAISED.find((raised) => raised.ride === ride && raised.column === column)?.to ?? limitOf(measured, column)])) as unknown as Measured;
  // Whoever has promised to take something away hasn't done it yet.
  for (const [cost, columns] of Object.entries(ADDS_TO) as [Cost, Column[]][]) for (const column of columns) limits[column] += Math.max(0, promised[cost]);
  return limits;
}
export const deskLimits = (): Desk => Object.fromEntries((Object.entries(DESK) as [keyof Desk, number][]).map(([column, measured]) => [column, RAISED.find((raised) => raised.ride === "desk" && raised.column === column)?.to ?? limitOf(measured, column)])) as unknown as Desk;

/** Megabytes of pictures that others are made from, with the shadow of the sun, on the phones and the tablet below. It has to notice when something is added, and says nothing about how fast a phone is. */
export const MOST_MEMORY: Record<Quality, number> = { low: 200, medium: 240, high: 415 };
export const SCREENS_HELD = [{ width: 390, height: 844, dense: 3 }, { width: 360, height: 800, dense: 3 }, { width: 820, height: 1180, dense: 2 }] as const;
