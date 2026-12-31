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
  genesis: { triangles: 837956, torchTriangles: 511709, sunTriangles: 465366, draws: 194, lights: 10, programs: 54, bodies: 237, geometryKb: 27459, dotsPerDot: 1.48, readsPerDot: 21, voicesMb: 57.4, filesKb: 1140, largestPart: 8100, movingThings: 30 },
  dao: { triangles: 787636, torchTriangles: 523608, sunTriangles: 462844, draws: 214, lights: 10, programs: 52, bodies: 241, geometryKb: 31203, dotsPerDot: 1.44, readsPerDot: 21, voicesMb: 66.5, filesKb: 579, largestPart: 13680, movingThings: 44 },
  kitties: { triangles: 871089, torchTriangles: 520239, sunTriangles: 525430, draws: 224, lights: 10, programs: 56, bodies: 238, geometryKb: 33117, dotsPerDot: 1.56, readsPerDot: 21, voicesMb: 54.9, filesKb: 762, largestPart: 14112, movingThings: 66 },
  defi: { triangles: 825237, torchTriangles: 432384, sunTriangles: 478278, draws: 222, lights: 10, programs: 55, bodies: 214, geometryKb: 26892, dotsPerDot: 1.54, readsPerDot: 21, voicesMb: 56, filesKb: 315, largestPart: 8100, movingThings: 52 },
  jpegs: { triangles: 841437, torchTriangles: 428937, sunTriangles: 383010, draws: 231, lights: 10, programs: 59, bodies: 199, geometryKb: 29803, dotsPerDot: 1.63, readsPerDot: 21, voicesMb: 54.5, filesKb: 189, largestPart: 23456, movingThings: 60 },
  peg: { triangles: 709674, torchTriangles: 432621, sunTriangles: 384324, draws: 206, lights: 10, programs: 56, bodies: 224, geometryKb: 24698, dotsPerDot: 1.55, readsPerDot: 21, voicesMb: 54.7, filesKb: 192, largestPart: 8100, movingThings: 39 },
  merge: { triangles: 829972, torchTriangles: 402160, sunTriangles: 419820, draws: 197, lights: 10, programs: 56, bodies: 183, geometryKb: 28944, dotsPerDot: 1.48, readsPerDot: 21, voicesMb: 55.7, filesKb: 217, largestPart: 8440, movingThings: 80 },
  halt: { triangles: 561186, torchTriangles: 313780, sunTriangles: 308386, draws: 203, lights: 10, programs: 53, bodies: 171, geometryKb: 26301, dotsPerDot: 1.57, readsPerDot: 21, voicesMb: 55.5, filesKb: 215, largestPart: 8124, movingThings: 62 },
  weekend: { triangles: 662319, torchTriangles: 383828, sunTriangles: 324728, draws: 198, lights: 10, programs: 58, bodies: 216, geometryKb: 25231, dotsPerDot: 1.5, readsPerDot: 21, voicesMb: 54.6, filesKb: 191, largestPart: 8124, movingThings: 35 },
  letters: { triangles: 725284, torchTriangles: 402340, sunTriangles: 399572, draws: 190, lights: 11, programs: 58, bodies: 139, geometryKb: 31010, dotsPerDot: 2.27, readsPerDot: 21, voicesMb: 62.4, filesKb: 398, largestPart: 13040, movingThings: 41 },
  head: { triangles: 953011, torchTriangles: 534817, sunTriangles: 503478, draws: 225, lights: 13, programs: 58, bodies: 249, geometryKb: 35460, dotsPerDot: 1.5, readsPerDot: 21, voicesMb: 61.3, filesKb: 446, largestPart: 13040, movingThings: 59 },
  locks: { triangles: 985408, torchTriangles: 620561, sunTriangles: 595938, draws: 214, lights: 11, programs: 55, bodies: 260, geometryKb: 34084, dotsPerDot: 1.48, readsPerDot: 21, voicesMb: 57.7, filesKb: 274, largestPart: 13680, movingThings: 146 },
  morning: { triangles: 806874, torchTriangles: 590631, sunTriangles: 569484, draws: 229, lights: 13, programs: 70, bodies: 231, geometryKb: 33173, dotsPerDot: 1.58, readsPerDot: 21, voicesMb: 66.8, filesKb: 506, largestPart: 13040, movingThings: 82 },
};
/** Of these numbers, what the wagon takes with everything that is fixed to it. */
export const DESK: Desk = { triangles: 71328, draws: 53, lights: 2, geometryKb: 8857 };
/** These have been merged and measured, and are in the numbers above: what they booked is no promise any more. Once their files are emptied, nobody has to be named here. */
export const IN_THE_NUMBERS: readonly string[] = [];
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
