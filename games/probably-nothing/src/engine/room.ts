import type { StyleId } from "../world/looks.ts";
import { inPieces } from "./in-slices.ts";
import { clamp, lerp, Random } from "./math.ts";

// How each place echoes, worked out from what it is made of. Numbers only, so a test can look at every room there is.

/**
 * How much of the sound at 500 Hz each swallows, from 0 to 1. These are our own estimates for what toys are made of, and nobody
 * has measured them. Only a bare wooden floor (0.10) is in a table that we found:
 * https://commercial-acoustics.com/sound-advice/sound-absorption-coefficient-chart/
 */
const SWALLOWS = { blocks: 0.1, boards: 0.1, paper: 0.15, cardboard: 0.2, lids: 0.2, bedsheet: 0.25, paperHills: 0.3, rug: 0.3, quilt: 0.45, knitted: 0.5, felt: 0.5, curtain: 0.5 } as const;
type Material = keyof typeof SWALLOWS;
/** A hall is open to the next one at both ends. */
const OPEN_ENDS = 0.3;

interface MadeOf {
  walls: Material;
  floor: Material;
  roof: Material;
  /** Metres from the middle to a wall: `wall` of the same style in src/world/looks.ts. */
  half: number;
}
/** What is most of it. A style of hall that isn't here doesn't compile. */
export const MADE_FROM: Record<StyleId, MadeOf> = {
  nursery: { walls: "blocks", floor: "rug", roof: "quilt", half: 3.13 },
  courthouse: { walls: "blocks", floor: "rug", roof: "quilt", half: 3.13 },
  wool: { walls: "knitted", floor: "felt", roof: "knitted", half: 3.24 },
  market: { walls: "cardboard", floor: "rug", roof: "bedsheet", half: 3.2 },
  theatre: { walls: "curtain", floor: "rug", roof: "bedsheet", half: 3.02 },
  towers: { walls: "blocks", floor: "rug", roof: "quilt", half: 3.13 },
  winter: { walls: "knitted", floor: "felt", roof: "knitted", half: 3.24 },
  makeBelieve: { walls: "cardboard", floor: "rug", roof: "lids", half: 3.2 },
  bank: { walls: "blocks", floor: "rug", roof: "quilt", half: 3.13 },
  cutouts: { walls: "paperHills", floor: "paper", roof: "paper", half: 2.9 },
  unfinished: { walls: "blocks", floor: "boards", roof: "quilt", half: 3.13 },
  lightsOn: { walls: "blocks", floor: "rug", roof: "bedsheet", half: 3.13 },
  denim: { walls: "cardboard", floor: "rug", roof: "bedsheet", half: 3.2 },
  morning: { walls: "blocks", floor: "rug", roof: "quilt", half: 3.13 },
};
/** Metres. A hall is as long as HALL_LENGTH in src/world/hall-light.ts. */
const [LONG, HIGH] = [13, 4.1];
const SOUND_TRAVELS = 343;
/** Hertz above which a room answers no more, from bare wood to cloth. */
const ANSWERS_UP_TO = { wood: 7000, cloth: 2500 } as const;

export interface Room {
  /** Until an echo is a thousandth as loud, which is 60 dB. */
  seconds: number;
  /** Hertz above which it is dull at first. In the end that is a third as high. */
  brightness: number;
  /** Seconds until the nearest wall answers. */
  firstEcho: number;
  /** How loud the echo is, for whatever goes into it. */
  level: number;
}

/** By Sabine's rule: what is in the way of the sound, and how much of it each part swallows. */
function hallOf({ walls, floor, roof, half }: MadeOf): Room {
  const [side, flat, end] = [LONG * HIGH, LONG * half * 2, half * 2 * HIGH];
  const swallowed = 2 * side * SWALLOWS[walls] + flat * (SWALLOWS[floor] + SWALLOWS[roof]);
  const share = swallowed / (2 * side + 2 * flat);
  return {
    seconds: (0.161 * LONG * HIGH * half * 2) / (swallowed + 2 * end * OPEN_ENDS),
    brightness: lerp(ANSWERS_UP_TO.wood, ANSWERS_UP_TO.cloth, clamp((share - SWALLOWS.blocks) / (SWALLOWS.knitted - SWALLOWS.blocks), 0, 1)),
    firstEcho: (2 * half) / SOUND_TRAVELS,
    level: 0.35,
  };
}

/** Everywhere that isn't a hall, by ear. */
const ELSEWHERE = {
  /** The room with the desk: blankets, books and a low roof. */
  cabin: { seconds: 0.35, brightness: 3800, firstEcho: 0.013, level: 0.18 },
  den: { seconds: 0.35, brightness: 3200, firstEcho: 0.022, level: 0.35 },
  /** With the roof off only the wood behind the wall answers. */
  denWithoutRoof: { seconds: 0.9, brightness: 2600, firstEcho: 0.045, level: 0.12 },
  /** Where the big computer hangs. It is heard before it is seen, more of it at each step. */
  darkHallAhead: { seconds: 0.8, brightness: 5000, firstEcho: 0.03, level: 0.4 },
  darkHallNear: { seconds: 1.6, brightness: 5000, firstEcho: 0.045, level: 0.48 },
  darkHall: { seconds: 2.8, brightness: 5000, firstEcho: 0.06, level: 0.55 },
} as const satisfies Record<string, Room>;
export type RoomId = StyleId | keyof typeof ELSEWHERE;
const HALLS = Object.fromEntries(Object.entries(MADE_FROM).map(([id, madeOf]) => [id, hallOf(madeOf)])) as Record<StyleId, Room>;
export const ROOMS: Readonly<Record<RoomId, Room>> = { ...HALLS, ...ELSEWHERE };

/** Metres from the end of the line at which the dark hall behind it is heard, the nearest first. */
const HEARD_FROM = [[10, "darkHall"], [18, "darkHallNear"], [26, "darkHallAhead"]] as const satisfies readonly (readonly [number, RoomId])[];
/** Which room is heard so many metres before the end, or null where it is still the hall itself. */
export const darkHallAt = (metres: number): RoomId | null => HEARD_FROM.find(([within]) => metres < within)?.[1] ?? null;
export const DARK_HALL_STEPS: readonly RoomId[] = HEARD_FROM.map(([, id]) => id);

/** The nearest walls, one after the other: left, right, and left again. */
const WALLS = [{ after: 1, ear: 0, share: 0.5 }, { after: 2, ear: 1, share: 0.3 }, { after: 3, ear: 0, share: 0.2 }] as const;
const FADES_IN_THE_END = 0.005;
/** Samples for which one pace of dying away is near enough. */
const EVEN_FOR = 64;
/** What a clap sounds like there, for the left and the right ear. Each room has as much of it as any other: a longer one is longer, not louder. */
export function* clapIn(id: RoomId, rate: number): Generator<void, [left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>]> {
  const { seconds, brightness, firstEcho } = ROOMS[id];
  const begins = Math.round(firstEcho * rate);
  const length = begins + Math.ceil(seconds * rate);
  const dies = 0.001 ** (1 / (seconds * rate));
  // Together as strong as a single clap: random numbers between -1 and 1 have a third of the power of a full one.
  const strength = Math.sqrt((3 * 2 * Math.log(1000)) / (seconds * rate));
  const ears: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [new Float32Array(length), new Float32Array(length)];
  let power = 0;
  for (const [ear, samples] of ears.entries()) {
    const random = new Random(`${id} ${ear}`);
    const walls = new Map(WALLS.filter((wall) => wall.ear === ear).map(({ after, share }) => [begins * after, share]));
    let [heard, loud, sum] = [0, strength, 0];
    yield* inPieces(length - begins, (from, to) => {
      for (let start = from; start < to; start += EVEN_FOR) {
        const hertz = brightness * (1 - (2 / 3) * (start / (length - begins)));
        const takes = 1 - Math.exp((-2 * Math.PI * hertz) / rate);
        // What is held back by the dullness is given back, or a dull room would die away faster than it should.
        const evens = Math.sqrt((2 - takes) / takes);
        for (let i = start; i < Math.min(to, start + EVEN_FOR); i++) {
          heard += ((random.next() * 2 - 1) * loud + (walls.get(begins + i) ?? 0) - heard) * takes;
          loud *= dies;
          sum += samples[begins + i] = heard * evens;
        }
      }
    });
    const mean = sum / (length - begins);
    const fades = FADES_IN_THE_END * rate;
    yield* inPieces(length - begins, (from, to) => {
      for (let i = begins + from; i < begins + to; i++) power += (samples[i] = (samples[i]! - mean) * Math.min(1, (length - 1 - i) / fades)) ** 2;
    });
  }
  const even = Math.sqrt(ears.length / power);
  for (const samples of ears) yield* inPieces(length, (from, to) => {
    for (let i = from; i < to; i++) samples[i]! *= even;
  });
  return ears;
}
