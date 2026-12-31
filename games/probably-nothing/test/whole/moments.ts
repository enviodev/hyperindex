/** What both the browser and the model of test/model tell of one moment, so that the two can be held against each other. */
export interface ToldMoment {
  /** Where the eye is in the world, which way it looks, and how high its picture is in degrees. */
  eye: { at: number[]; ahead: number[]; high: number };
  lit: string[];
  saying: string | null;
  /** Metres straight ahead at each place of `GRID`, the least and the most right beside it, and null where there is nothing solid. */
  metres: (readonly [least: number, most: number] | null)[];
  /** Places in the picture where nothing is before what hangs loose in the air: strings of lights, curtains, bunting, yarn, corners of cloth. By the name of the thing. */
  loose: Record<string, { x: number; y: number }[]>;
  /** Whatever is written large enough, and isn't covered or cut off. */
  words: string[];
}
/** Halls from the start of a ride: twenty-one places, each ride once at least. */
export const MOMENTS: readonly { ride: string; halls: number }[] = [
  ["genesis", 1.3], ["genesis", 4.3], ["dao", 2.3], ["dao", 5.3], ["kitties", 2.3], ["kitties", 6.3], ["defi", 3.3], ["defi", 5.3], ["jpegs", 1.3], ["jpegs", 4.3],
  ["peg", 2.3], ["peg", 7], ["merge", 1.3], ["merge", 5.3], ["halt", 2.9], ["halt", 7], ["weekend", 3.3], ["letters", 4.3], ["head", 3.3], ["locks", 1.3], ["morning", 2.3],
].map(([ride, halls]) => ({ ride: ride as string, halls: halls as number }));

const [ACROSS, DOWN] = [32, 18];
/** -1 to 1 on both axes, y up. */
export const GRID: readonly { x: number; y: number }[] = Array.from({ length: ACROSS * DOWN }, (_, i) => ({ x: (((i % ACROSS) + 0.5) / ACROSS) * 2 - 1, y: 1 - ((Math.floor(i / ACROSS) + 0.5) / DOWN) * 2 }));
/** Where the pointer rests meanwhile, and for how many seconds of the game. */
export const RESTS = { x: 0, y: 0.16, seconds: 2 };
/** Pixels that letters are high at least. */
export const LETTERS = 14;
/** Hangs loose at one of the moments at least, and a whole hall of them once went missing without anybody noticing. */
export const LOOSE = ["bunting", "clothCorner", "curtain", "looseYarn", "string", "tiedCurtain"] as const;
