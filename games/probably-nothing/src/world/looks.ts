import * as THREE from "three";
import { Random } from "../engine/math.ts";
import type { TargetKind } from "../../shared/types.ts";
import type { ModelId } from "./assets.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import type { JokeToy } from "./joke-toys.ts";
import { type Bay, bayZ, floorFrom, type HallPlan, isAmong, SHELF_TOPS, SHELF_X } from "./hall-plan.ts";
import type { Sunbeams } from "./sunbeams.ts";
import { BOOK_TITLES, type Decal, type PriceSign, decalShape, isOnlyInk } from "./prints.ts";
import { FROM_GRANDAD, type Hanging, type Hangings, HANGS } from "./what-hangs.ts";
import { ARCH, floorHeight, type FloorId, KNIT, KNIT_HOLES, type MaterialId, type PartId, ROOF_HOLE, RULER_THICK, SHELF_DEEP, SHELF_THICK, shelfSag, STRING, TRACK } from "./toys.ts";
import { yearOf } from "./year.ts";

// Fourteen places the same railway has been built through, out of whatever was in reach.

const RED = "#d9483b";
const ORANGE = "#ee8a35";
const YELLOW = "#f2bd3c";
const GREEN = "#5fa364";
const TEAL = "#3f9c9a";
const BLUE = "#4a86c5";
const NAVY = "#4a72b8";
const PINK = "#ee9aa2";
const CREAM = "#f3e3c3";
const WOOD = "#e8c79a";
const PERIWINKLE = "#93a0de";
const CORAL = "#ee8a7a";
const BUTTER = "#f7cf7a";
const PAINTBOX = [RED, ORANGE, YELLOW, GREEN, TEAL, BLUE, NAVY, PINK, CREAM] as const;
const PENCILS = [RED, YELLOW, BLUE, GREEN, ORANGE, TEAL] as const;
const PARTY_LIGHTS = ["#ffb45e", "#ffc56e", "#ff8f6b", "#8fd6b0", "#f79ab5"] as const;
const WARM_LIGHTS = ["#ffb45e", "#ffc56e", "#ffd592"] as const;
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"] as const;

// ---- What is on the shelves ----

/** What stands for a kind of record. */
export interface Thing {
  shape: { part: PartId } | { joke: JokeToy } | { model: ModelId; only?: (material: string) => boolean; madeOf?: MaterialId } | { paper: "letter" | "envelope" };
  scale: number;
  /** One of them each, for what comes in more than one. */
  colors?: readonly string[];
  turn?: number;
  tilt?: number;
  lift?: number;
}
const SUITCASE: Thing = { shape: { part: "trunk" }, scale: 1, turn: 0.3, colors: ["#ee8a7a", "#7fb8dc", "#8fd0bd"] };
const COINS: Thing = { shape: { part: "coins" }, scale: 1.15, colors: [YELLOW] };
type ShelfKind = Exclude<TargetKind, "mint" | "nft">;
type Things = Partial<Record<ShelfKind, readonly Thing[]>>;
export const THINGS: Record<ShelfKind, readonly Thing[]> = {
  reward: [{ shape: { part: "chocolateCoin" }, scale: 1, colors: ["#e8705f", "#7fc4ae", "#f7cf5a"] }],
  eth: [SUITCASE],
  token: [COINS],
  approval: [{ shape: { part: "laptop" }, scale: 1 }],
  swap: [{ shape: { part: "till" }, scale: 1 }],
  kitty: [{ shape: { model: "concrete_cat_statue", madeOf: "plush" }, scale: 1.4, colors: ["#f0a35c", CREAM, "#a9a3b8", "#c98a5a", PINK] }],
  deploy: [{ shape: { part: "standingBook" }, scale: 1, colors: [RED, NAVY, GREEN, TEAL] }],
  failed: [{ shape: { part: "wetFloorSign" }, scale: 1 }],
  stake: [{ shape: { part: "alarmClock" }, scale: 1 }],
  vote: [{ shape: { model: "rubber_duck_toy" }, scale: 1.1 }],
  blob: [{ shape: { model: "bronze_whale_statue", madeOf: "knit" }, scale: 0.38, colors: ["#6fa8d0", "#7f86b8", "#6fa8a0"] }],
  letter: [{ shape: { paper: "letter" }, scale: 1, turn: 0.2 }],
  envelope: [{ shape: { paper: "envelope" }, scale: 1, turn: 0.1 }],
};
const FOOD: readonly Thing[] = [
  { shape: { model: "sweet_potato" }, scale: 3.6, turn: 0.6 },
  { shape: { model: "lemon" }, scale: 3.4 },
  { shape: { model: "croissant" }, scale: 2.4 },
  { shape: { model: "bananas" }, scale: 0.9 },
  { shape: { model: "hamburger_buns" }, scale: 1.5 },
];

// ---- Walls of blocks, and what they stand on ----

type Build = (hall: HallPlan) => void;
const [ROWS, COLUMNS, CUBE] = [6, 20, 0.65];
const WALL_TOP = ROWS * CUBE;
/** The middle of the pencils that hold the roof up. */
const ROOF = WALL_TOP + 0.46;

interface Blocks {
  color: (hall: HallPlan, row: number, column: number) => string;
  /** 0 to 1: how many have a letter. */
  letters: number;
  cornice: string;
  /** How many blocks high it is, if it isn't finished. */
}
const anyOf = (colors: readonly string[]) => (hall: HallPlan) => hall.random.pick(colors);

const blockWalls = ({ color, letters, cornice }: Blocks): Build => (hall) => {
  const { random, damage } = hall;
  for (const side of [-1, 1] as const) {
    const x = side * (hall.wall + CUBE / 2);
    const isEmpty = (row: number, column: number) => column >= COLUMNS || hall.isHole(side, (column + 0.5) * CUBE, (row + 0.5) * CUBE);
    let gaps = 0;
    for (let row = 0; row < ROWS; row++) {
      const y = (row + 0.5) * CUBE;
      const inwards = hall.leansIn(y);
      for (let column = 0; column < COLUMNS; column++) {
        if (isEmpty(row, column)) continue;
        const into = (column + 0.5) * CUBE;
        const paint = hall.shade(color(hall, row, column));
        const flat = hall.isFlat(side, into);
        const roll = random.next();
        if (!flat && row > 0 && row < ROWS - 1 && gaps < 2 && !hall.isShown(side, into) && roll < 0.016 + damage * 0.03 && random.chance(0.6)) {
          gaps++;
          // One block's worth of sun.
          hall.cut({ side, into, y, width: CUBE, height: CUBE });
          continue;
        }
        const long = !isEmpty(row, column + 1) && random.chance(0.28);
        // Pushed in, or pulled out by somebody who wanted to see whether it would hold.
        const jut = flat ? 0 : roll > 0.93 - damage * 0.08 ? random.range(0.05, 0.2) : roll > 0.84 ? -random.range(0.04, 0.16) : random.range(-0.012, 0.012);
        const crooked = random.chance(0.12) ? 0.06 + damage * 0.08 : 0.012;
        hall.put(long ? "brick" : "cube", x - side * (inwards + jut), y, long ? into + CUBE / 2 : into, {
          turn: random.range(-crooked, crooked) * (long ? 0.4 : 1),
          tilt: long ? 0 : random.range(-crooked, crooked),
          lean: side * inwards * 0.12,
          color: paint,
          ...(!long && random.chance(letters) && !hall.isShown(side, into) && { glyph: random.pick(LETTERS) }),
        });
        if (long) column++;
      }
    }
    hall.boardUp(side, hall.wall + CUBE + 0.07, () => ROOF + 0.2, OUTSIDE_THE_WALL);
    for (let column = 0; column < COLUMNS; column += 2) {
      if (random.chance(damage * 0.12)) continue;
      hall.put("slab", x - side * (hall.lean + 0.06), WALL_TOP + 0.155, (column + 1) * CUBE, { turn: Math.PI / 2 + random.range(-0.03, 0.03) * (1 + damage * 2), color: hall.shade(cornice) });
    }
  }
};
const doorBetweenBlocks = (bay: number) => (Math.round((bayZ(bay) - 0.975) / CUBE) + 1.5) * CUBE;
/** How many blocks wide the gap is that lets a beam in, two rows under the top. */
const BEAM_BLOCKS = { broad: 6, usual: 4, narrow: 2 } as const;
/** Its middle, counted in blocks from the entrance, the best first. The light comes towards the rider as it falls, and lands two metres nearer: in the middle of the hall, where a scene stands if there is one. */
const BEAM_PLACES = [13, 14, 12, 11, 15, 10, 16, 9, 8, 7, 6, 5] as const;
const beamThroughBlocks: Build = (hall) => {
  const { sunny } = hall.site;
  const y = 4 * CUBE;
  for (const wide of [BEAM_BLOCKS[hall.beam], 2]) {
    const width = wide * CUBE;
    const place = BEAM_PLACES.find((column) => !hall.isBehindWriting(sunny, column * CUBE, width) && !hall.isHole(sunny, column * CUBE, y, width / 2 + 0.3));
    if (place === undefined) continue;
    hall.cut({ side: sunny, into: place * CUBE, y, width, height: 2 * CUBE });
    return;
  }
  hall.hasTornRoof = true;
};
/** Blocks that somebody needed for something else, down to one, and up to six. */
const blocksOut = (roof: boolean): Build => (hall) => {
  const { random } = hall;
  beamThroughBlocks(hall);
  for (let i = countHoles(hall, roof ? 0.5 : 0); i > 0; i--) {
    // Above the shelves there is always room. Lower down only where nobody has put any.
    const wall = hall.sideForHole();
    // Half a wall has gone where the sun is to blaze.
    const isLong = hall.sunshine === "blazing" && !hall.openings.some(({ width }) => width > 3 * CUBE);
    const bay = !isLong && random.chance(0.6) ? hall.takeBay(0, wall) : undefined;
    const [wide, high] = isLong ? [random.int(4, 6), 2] : [random.int(1, 3), random.int(1, 2)];
    const row = bay ? random.int(1, 5 - high) : random.int(3, 5 - high);
    const column = bay ? Math.round(bayZ(bay.bay) / CUBE - wide / 2) : random.int(2, COLUMNS - 3 - wide);
    const side = bay?.side ?? wall;
    const into = (column + wide / 2) * CUBE;
    if (hall.isHole(side, into, (row + high / 2) * CUBE, 1) || hall.isShown(side, into) || hall.isTaken(side, into, wide * CUBE)) continue;
    hall.cut({ side, into, y: (row + high / 2) * CUBE, width: wide * CUBE, height: high * CUBE });
    if (!bay || hall.site.claimed) continue;
    for (let out = wide * high; out > 0; out--) if (random.chance(0.6)) hall.put("looseCube", side * random.range(1.9, 2.7), 0.33, into + random.range(-1, 1), { turn: random.range(0, 6), color: random.pick(PAINTBOX), glyph: random.pick(LETTERS) });
  }
};
/** Six blocks high up, near the middle, for a hall that has no other way in for the sun. A wall is a block thick, so the sun would not get through a smaller hole. */
const oneForTheSun: Build = (hall) => {
  const { sunny } = hall.site;
  if (hall.hasTornRoof || hall.openings.some(({ side }) => side === sunny)) return;
  const into = [9.5, 13.5, 5.5, 15.5, 3.5].map((column) => column * CUBE).find((place) => !hall.isShown(sunny, place) && !hall.isTaken(sunny, place, 3 * CUBE));
  if (into !== undefined) hall.cut({ side: sunny, into, y: 4 * CUBE, width: 3 * CUBE, height: 2 * CUBE });
};
/** How many holes a hall still wants, with its doors. One hall in four blazes, and one is nearly dark: that is what makes the next one bright. The roof sometimes has one of them. */
function countHoles(hall: HallPlan, roof: number): number {
  const { random, openings, sunshine, site } = hall;
  const wanted = { blazing: 4, ordinary: 2 + Number(random.chance(0.2 + site.data.fullness * 0.2)), calm: 1 }[sunshine];
  hall.hasTornRoof ||= roof > 0 && (sunshine === "blazing" || (sunshine === "ordinary" && random.chance(roof)));
  return Math.max(0, wanted - openings.length - Number(hall.hasTornRoof));
}
/** Dark cloth, and never black: whoever looks into a gap sees that the wall has a back. */
const OUTSIDE_THE_WALL = "#b98474";

/** What is laid on the ground, one over the other. */
interface Layer {
  part: FloorId;
  color: string | ((hall: HallPlan) => THREE.ColorRepresentation);
  y: number;
}
const layFloor = (part: FloorId, color: Layer["color"] = "#fff", y = 0): Layer => ({ part, color, y });
/** Wooden track, not quite pushed together. */
const woodenTrack = (...colors: readonly string[]): Build => (hall) => {
  const { random, damage } = hall;
  for (let i = 0; i < 4; i++) {
    const start = i * TRACK.piece;
    hall.put("track", random.range(-0.015, 0.015), 0, start, { turn: random.range(-0.004, 0.004), color: hall.shade(random.pick(colors), 0.05) });
    if (random.chance(0.05 + damage * 0.16)) hall.stickOnFloor("tape", 0, TRACK.height + 0.008, start + 0.05, 0.24, random.range(-0.25, 0.25));
    if (random.chance(damage * 0.3)) hall.stickOnFloor(random.pick(["scuff", "crumbs", "ring"]), random.range(-0.2, 0.2), TRACK.height + 0.005, start + random.range(0.7, 2.6), 0.34, random.range(0, 6));
  }
};
const woolTrack = (rails: string, sleepers: string): Build => (hall) => {
  hall.put("yarnRails", 0, 0, 0, { color: rails });
  hall.put("sleepers", 0, 0, 0, { color: sleepers });
};

/** Large enough to be read a hall away. */
const YEAR = { size: 1.6, apart: 0.74 } as const;
/** The year that the hall shows, in letter blocks along the top of whatever the entrance is. None where another year begins: it would say one year, and the wagon's screen the other. */
function putYear(hall: HallPlan, y: number, colors: readonly string[], into = 0): void {
  const { random } = hall;
  const digits = [...String(yearOf(hall.site.data))];
  for (const [i, digit] of digits.entries()) {
    const slipped = random.chance(0.1 + hall.damage * 0.16);
    const [turn, lean, color] = [random.range(-0.14, 0.14), slipped ? random.range(-0.16, 0.16) : 0, random.pick(colors)];
    if (!hall.site.startsAnotherYear) hall.put("digit", (i - (digits.length - 1) / 2) * YEAR.apart, y + (slipped ? 0.24 : 0.22) * YEAR.size, into, { size: YEAR.size, turn, lean, color, glyph: digit, isBackBare: true, wear: 0.15 });
  }
}
const PLAIN = [CREAM, WOOD, YELLOW] as const;
/** What has come down once has been put together again, at one post of its entrance: a crack, and two enormous sticking plasters over it. Nobody takes them for the little ones that are there for wear. */
const MEND = { x: 2.62, y: 2, plaster: 0.3, crack: 0.9 };
/** How high a plaster is where something is only worn. It is three times as long. */
const FOR_WEAR = 0.12;
/** `into` is the face that they go on. */
const mend = (hall: HallPlan, into: number, { side = 1, on }: { side?: -1 | 1; on?: THREE.Matrix4 } = {}): void => {
  hall.stick("crack", side * MEND.x, MEND.y, into - 0.002, MEND.crack, { lean: 0.4, on });
  hall.stick("plaster", side * MEND.x, MEND.y, into - 0.005, MEND.plaster, { lean: 1.1, on });
  hall.stick("bluePlaster", side * MEND.x, MEND.y, into - 0.008, MEND.plaster, { lean: -1.15, on });
};
/** Wool, books and paper have no flat face, so they lean on a board that has been stood before them. */
const SPLINT = { x: 2.65, width: 0.86, height: 2.6 };
/** Metres of the board of a shelf, as it is made in toys.ts. */
const SHELF_LONG = 1.5;
/** `side`: on an upright phone the picture turns to a scene by itself, and the post on the other side leaves it. */
const mendWithBoard = (into: number, entrance: Build, side: -1 | 1 = 1): Build => (hall) => {
  entrance(hall);
  if (!hall.site.isMended) return;
  hall.put("shelf", side * SPLINT.x, SPLINT.height / 2, into, { turn: Math.PI / 2, lean: Math.PI / 2, size: [SPLINT.height / SHELF_LONG, 1, SPLINT.width / SHELF_DEEP], color: YELLOW });
  mend(hall, into - SHELF_THICK / 2, { side });
};
const woodenArch = (colors: readonly string[], digits: readonly string[] = PLAIN): Build => (hall) => {
  const { random } = hall;
  const arch = hall.put("arch", random.range(-0.03, 0.03), 0, 0, { turn: random.range(-0.012, 0.012), color: hall.shade(colors[hall.site.index % colors.length]!) });
  putYear(hall, ARCH.height, digits);
  if (hall.site.isMended) mend(hall, -0.3, { on: arch });
  if (!random.chance(hall.damage * 0.8)) return;
  const [x, along, plaster, lean] = [random.pick([-2.76, 2.76]), random.range(0, 6), random.pick(["plaster", "bluePlaster"] as const), random.range(-0.9, 0.9)];
  // Asked for all the same, or the rest of its hall would be another one from the day it was mended.
  if (hall.site.isMended) return;
  hall.stick("crack", x, 1.7, -0.305, 0.5, { lean: along, on: arch });
  hall.stick(plaster, x, 1.68, -0.31, FOR_WEAR, { lean, on: arch });
};
/** White on a dark book and plum on a pale one. No book may be between the two: neither has 4.5 to 1 there. */
const titleOn = ({ r, g, b }: THREE.Color): string => (r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.24 ? "#241220" : "#fff");
/** Two piles of books and a long one across. */
/** `from` is which title the first of them has: the next has the next one. */
const bookPortal = (colors: readonly string[], from: number): Build => (hall) => {
  const { random } = hall;
  for (const side of [-1, 1]) {
    for (let y = 0; y < 2.62; ) {
      const thick = Math.min(random.range(0.24, 0.5), 2.87 - y);
      const [x, into, turn] = [side * (2.95 + random.range(-0.09, 0.09)), random.range(-0.06, 0.06), random.range(-0.1, 0.1)];
      const [size, color] = [[random.range(1, 1.3), thick * 0.97, 1.05] as const, hall.shade(random.pick(colors))];
      hall.put("book", x, y + thick / 2, into, { size, turn, color });
      y += thick;
    }
  }
  const color = new THREE.Color(random.pick(colors));
  hall.put("longBook", 0, 3.04, 0, { turn: random.range(-0.02, 0.02), lean: random.range(-0.012, 0.012), color });
  if (hall.site.index < BOOK_TITLES.length / 2) hall.stick(`title${from + hall.site.index}`, 0, 3.04, -0.63, 0.3, { color: titleOn(color) });
  putYear(hall, 3.22, PLAIN);
};
const TORN = { quilt: "tornQuilt", mintBlanket: "tornMintBlanket", tartanBlanket: "tornTartanBlanket", denimSheet: "tornDenimSheet", awning: "tornAwning", plainSheet: "tornPlainSheet" } as const satisfies Partial<Record<PartId, PartId>>;
const blanket = (parts: readonly (keyof typeof TORN)[], beams: readonly string[], colors: readonly string[] = ["#fff"]): Build => (hall) => {
  const { index } = hall.site;
  hall.layBeams(ROOF, beams);
  const part = parts[index % parts.length]!;
  // The tear is on the right. Where the sun is on the left it lies the other way round, or its light would be on the wall beside it.
  const isTurned = hall.hasTornRoof && hall.site.sunny === -1;
  hall.put(hall.hasTornRoof ? TORN[part] : part, 0, ROOF + (index % 2) * 0.03, isTurned ? HALL_LENGTH : 0, { turn: isTurned ? Math.PI : 0, color: colors[index % colors.length]! });
  if (hall.hasTornRoof) hall.cutRoof(isTurned ? -ROOF_HOLE.x : ROOF_HOLE.x, ROOF, isTurned ? HALL_LENGTH - ROOF_HOLE.into : ROOF_HOLE.into, ROOF_HOLE.along * 2, ROOF_HOLE.across * 2);
};

// ---- Shelves ----

interface Shelving {
  colors: readonly string[];
  /** 0 to 1: how many there are that nothing needs. */
  spare: number;
  /** 0 to 1: how much is on them besides. */
  full: number | readonly number[];
  /** What there is on them. No two rides have the same toys. */
  junk: readonly PartId[];
  /** One to a hall, spread over the first eight. Null where shops stand before the shelves. */
  prices: readonly (PriceSign | null)[];
}
/** What each sign on a shelf is about. It stands right behind it. */
export const SOLD: Record<PriceSign, PartId> = {
  freeForNow: "coin", newMoney: "coins", notPrinted: "laptop",
  everybodys: "fan", tieBreak: "gavel", splitInTwo: "smallBook",
  lastOne: "woolBall", purrs: "fan", cute: "abacus",
  freshToday: "jamJar", madeByAMachine: "chocolateCoin", sale: "coins", wasOne: "teapot",
  sold: "pictureFrame", justCopyIt: "stamp",
  soon: "alarmClock", nightWork: "laptop",
  soldOut: "box", trustUs: "padlock",
  ninetyCents: "coin", monToFri: "till",
  payWithYou: "toyTelephone", passItOn: "smallBook",
  onTime: "alarmClock", toyPhone: "toyTelephone", penny: "coin",
  hurry: "alarmClock", sendOne: "coins",
  paid: "mug", yours: "snowGlobe",
  practice: "padlock",
};
/** The highest board: signs hang on that. */
const TOP = 3;
/** Metres to each side of what a sign is about where nothing else stands. */
const ALONE = 0.3;
/** Metres that a price on the edge of a shelf is high, so that it can be read from the line. */
const PRICE_TAG = 0.5;

const shelve = ({ colors, spare, full, junk, prices }: Shelving): Build => (hall) => {
  const { random, site, damage } = hall;
  const fullHere = typeof full === "number" ? full : full[Math.min(site.index, full.length - 1)]!;
  const extra: Bay[] = [];
  for (let i = hall.freeBays.length; i > 0; i--) {
    if (!random.chance(spare)) continue;
    const bay = hall.takeBay();
    if (bay) extra.push(bay);
  }
  hall.flat.push(...extra);
  const shelves = [...site.shelved, ...extra];
  const price = site.quiet ? undefined : hall.only(prices);
  // The joke of the hall is on the first of them, and the arch is before the first bay.
  const signed = shelves.findLast(({ bay }, i) => bay !== 0 && i > 0) ?? shelves.at(-1);
  // Of their own, so that more or fewer toys move no hole and no tree.
  const toys = new Random(`${site.data.hash}shelves`);
  /** Drawn with the first shelf, for whatever is drawn after it depends on that. */
  let sign: { at: number; lean: number } | null = null;
  for (const [i, bay] of shelves.entries()) {
    const { side } = bay;
    const into = bayZ(bay.bay);
    const holding = site.shelved.find((one) => one === bay);
    const needed = holding !== undefined;
    const slipped = !needed && random.chance(damage * 0.5) ? 2 : -1;
    const turn = (side * Math.PI) / 2;
    const color = random.pick(colors);
    /** What is on the highest board, which waits until the sign has its place. */
    const onTop: { beside: number; put: () => void }[] = [];
    const lies = new Map<number, { sags: boolean; lean: number }>();
    const standing = (level: number, top: number, beside: number) => top - (lies.get(level)?.sags ? shelfSag(beside) : 0) + side * beside * (lies.get(level)?.lean ?? 0);
    for (const end of [-1, 1]) hall.put("dowel", side * SHELF_X, 0, into + end * 0.72, { size: [1, 1.95, 1], color, lean: random.range(-0.012, 0.012) });
    for (const [level, top] of SHELF_TOPS.entries()) {
      const isSlipped = level === slipped;
      const sags = !needed && random.chance(0.15 + damage * 0.4);
      const lean = isSlipped ? 0.3 : random.range(-0.012, 0.012);
      hall.put(sags ? "saggingShelf" : "shelf", side * SHELF_X, top - (isSlipped ? 0.2 : SHELF_THICK / 2), into, { turn, lean, color: hall.shade(WOOD, 0.08) });
      lies.set(level, { sags, lean });
      if (isSlipped || (holding && (level === 1 || level === 2) && level !== holding.free)) continue;
      for (const along of [-0.42, -0.14, 0.14, 0.42]) {
        if (!toys.chance(fullHere)) continue;
        const part = toys.pick(junk);
        const isRound = part === "marble" || part === "woolBall";
        const x = side * (SHELF_X + toys.range(-0.08, 0.06));
        const beside = along + toys.range(-0.05, 0.05);
        const place = standing(level, top, beside);
        const pose = {
          turn: -turn + toys.range(-0.5, 0.5),
          size: isRound ? toys.range(0.75, 0.95) : toys.range(0.8, 1),
          color: hall.shade(part === "parcel" ? "#fff" : toys.pick(PAINTBOX), 0.1),
          ...(part === "box" && toys.chance(0.5) && { glyph: toys.pick(LETTERS) }),
        };
        if (level === TOP) onTop.push({ beside, put: () => hall.put(part, x, place, into + beside, pose) });
        else hall.put(part, x, place, into + beside, pose);
      }
    }
    if (price && i === 0) sign = { at: random.range(-0.4, 0.4), lean: random.range(-0.2, 0.2) };
    const signAt = sign && bay === signed ? sign.at : null;
    for (const { beside, put } of onTop) if (signAt === null || Math.abs(beside - signAt) > ALONE) put();
    if (signAt === null || !price || !sign) continue;
    const sold = SOLD[price];
    hall.put(sold, side * (SHELF_X - 0.04), standing(TOP, SHELF_TOPS[TOP], signAt), into + signAt, { turn: -turn, color: OWN_COLORS[sold] ?? PAINTBOX[price.length % PAINTBOX.length]! });
    hall.stick(price, side * (SHELF_X - SHELF_DEEP / 2 - 0.012), SHELF_TOPS[TOP] - PRICE_TAG / 2, into + signAt, PRICE_TAG, { turn: -turn, lean: sign.lean });
  }
};

// ---- Things that happened ----

const DOMINO = "#7d8fd6";
const LOST = ["marble", "marble", "coin", "crayon", "button", "crumb", "crumb", "fluff", "looseCube", "domino", "shortPencil", "paperBall"] as const satisfies readonly PartId[];
const OWN_COLORS: Partial<Record<PartId, string>> = { crumb: "#d29a56", fluff: "#ffe3ec", paperBall: "#fff6e4", domino: DOMINO, key: YELLOW, coin: YELLOW };
/** On the floor, where a wheel won't find them. */
const litter = (count: number, parts: readonly PartId[] = LOST): Build => (hall) => {
  const { random, damage, site } = hall;
  const nearest = floorFrom(site);
  const side = () => random.pick([-1, 1]);
  for (let i = 0; i < count * (0.6 + damage); i++) {
    const part = random.pick(parts);
    const [x, into, turn] = [side() * random.range(nearest, 2.28), random.range(0.5, HALL_LENGTH - 0.4), random.range(0, 6.28)];
    if (site.scenes?.includes(x < 0 ? -1 : 1)) continue;
    const color = OWN_COLORS[part] ?? random.pick(PAINTBOX);
    if (part === "domino" || part === "key") hall.put(part, x, 0.09, into, { tilt: Math.PI / 2, turn, color });
    else if (part === "looseCube") {
      const size = random.range(0.7, 0.95);
      hall.put(part, x + Math.sign(x) * 0.2, 0.33 * size, into, { turn, size, color, glyph: random.pick(LETTERS) });
    }
    else if (part === "shortPencil") hall.put(part, Math.sign(x) * random.range(Math.max(1.5, nearest + 0.2), 2.4), 0.13, into, { turn: Math.PI / 2 + random.range(-0.4, 0.4), color });
    else hall.put(part, x, part === "crumb" ? 0.06 : part === "fluff" || part === "paperBall" ? 0.16 : 0.04, into, { turn, size: part === "crumb" ? random.range(0.3, 0.9) : random.range(0.7, 1.1), color });
  }
  if (site.claimed) return;
  if (random.chance(0.16)) hall.put("sock", side() * 1.75, 0.04, random.range(2, 11), { turn: random.range(0, 6), color: random.pick([BLUE, GREEN, "#7f86b8"]) });
  if (random.chance(0.3)) hall.stickOnFloor("crumbs", side() * random.range(1.2, 2), 0.09, random.range(1, 12), 0.7, random.range(0, 6));
  if (random.chance(0.14)) for (let step = 0; step < 4; step++) hall.stickOnFloor("paws", 1.4 + step * 0.05, 0.09, 2 + step * 0.95, 0.42, Math.PI / 2);
};

function doorway(hall: HallPlan): void {
  const door = hall.cutDoor();
  if (door) furnishDoor(hall, door.side, door.into);
}
function furnishDoor(hall: HallPlan, side: number, into: number): void {
  const { random } = hall;
  // They would come through a curtain.
  if (hall.isRound) return;
  hall.put("plank", side * (hall.wall + 0.2), 2.64, into, { color: WOOD });
  hall.put("looseCube", side * (hall.wall + 0.5), 0.33, into - 0.6, { turn: random.range(0, 6), color: random.pick(PAINTBOX) });
}
/** For whoever goes across. */
const doorsAcross: Build = (hall) => {
  const into = hall.cutDoors();
  if (into !== null) for (const side of [-1, 1]) furnishDoor(hall, side, into);
};
/** Somebody leaned on it. */
const collapse = (corner: PartId): Build => (hall) => {
  const { random } = hall;
  const door = hall.cutDoor();
  if (!door) return;
  const { side, into } = door;
  hall.put(corner, side * 2.85, ROOF - 0.1, into, { turn: (-side * Math.PI) / 2 + random.range(-0.2, 0.2) });
  for (let i = 0; i < 9; i++) {
    const out = random.next();
    const isSlab = random.chance(0.33);
    hall.put(isSlab ? "slab" : "looseCube", side * (3.4 - out * 1.7), 0.33 + (1 - out) * random.range(0, 0.9), into + random.range(-0.95, 0.95), { turn: random.range(0, 6), tilt: random.range(-0.5, 0.5), lean: random.range(-0.5, 0.5), color: hall.shade(random.pick(PAINTBOX)), ...(!isSlab && { glyph: random.pick(LETTERS) }), wear: 0.7 });
  }
};
/** High up, for whoever isn't afraid of it. */
const rulerBridge: Build = (hall) => {
  const { random } = hall;
  const into = random.pick([4.35, 8.7]);
  const [turn, lean] = [random.range(-0.1, 0.1), random.range(-0.03, 0.03)];
  hall.put("ruler", 0, 3.62, into, { turn, lean, color: YELLOW });
  for (const about of [-1.6, 0.2, 1.5]) {
    const part = random.pick(["marble", "box", "domino", "woolBall"] as const);
    const x = about + random.range(-0.4, 0.4);
    hall.put(part, x, 3.62 + RULER_THICK / 2 + x * lean, into, { size: 0.9, color: random.pick(PAINTBOX) });
  }
};
/** For jumping. Nobody has yet. */
const bookRamp: Build = (hall) => {
  const { random } = hall;
  const bay = hall.takeBay();
  if (!bay) return;
  const x = bay.side * 2.4;
  const into = bayZ(bay.bay);
  hall.flat.push(bay);
  let y = 0.03;
  for (let i = 0; i < 5; i++) {
    const thick = random.range(0.16, 0.34);
    hall.put("book", x, y + thick / 2, into + 0.35, { size: [0.95 - i * 0.05, thick, 0.85], turn: random.range(-0.25, 0.25) + random.pick([0, Math.PI]), color: hall.shade(random.pick(PAINTBOX)) });
    y += thick;
  }
  hall.put("plank", x, y / 2 + 0.03, into - 0.85, { tilt: -Math.asin(Math.min(0.9, y / 2.6)), color: RED });
  hall.put("marble", x, y, into + 0.4, { color: random.pick([TEAL, PINK, BLUE]) });
};
const dominoes: Build = (hall) => {
  const { random } = hall;
  const side = random.pick([-1, 1]);
  const from = random.range(1, 5);
  for (let i = 0; i < 12; i++) {
    const hasFallen = i < 8;
    hall.put("domino", side * (1.42 + Math.sin(i * 0.5) * 0.22), hasFallen ? 0.08 : 0.04, from + i * 0.36, { tilt: hasFallen ? -1.05 : 0, turn: Math.cos(i * 0.5) * 0.3 * side, color: DOMINO });
  }
};
const spill: Build = (hall) => {
  const { random } = hall;
  const bay = hall.takeBay();
  if (!bay) return;
  const into = bayZ(bay.bay);
  hall.flat.push(bay);
  hall.put("bigParcel", bay.side * 2.75, 0.4, into, { tilt: Math.PI / 2, turn: (-bay.side * Math.PI) / 2 + random.range(-0.3, 0.3) });
  const part = random.pick(["marble", "coin", "button", "woolBall"] as const);
  for (let i = 0; i < 16; i++) hall.put(part, bay.side * (2.3 - random.next() ** 1.5 * 1.2), 0.05, into + random.range(-0.9, 0.9), { size: random.range(0.6, 1), color: OWN_COLORS[part] ?? random.pick(PAINTBOX) });
};
/** Right behind the arch: further in it would hang in front of the next year. */
const flags: Build = (hall) => hall.put("bunting", 0, 3.75, hall.random.pick([1, 1.6]), { turn: hall.random.range(-0.15, 0.15) });

/** What leaves the floor beside the track alone. */
const OVERHEAD: ReadonlySet<Build> = new Set([rulerBridge, flags, doorway]);
/** One of these a hall, or two where more has gone wrong. */
const happens = (...all: readonly Build[]): Build => (hall) => {
  const { claimed, walked } = hall.site;
  // An open door would hide whoever stands behind it.
  const events = all.filter((event) => (!claimed || OVERHEAD.has(event)) && !(walked && event === doorway));
  const count = hall.random.chance(0.35 + hall.damage * 0.5) ? 2 : 1;
  for (const event of hall.random.shuffle([...events]).slice(0, count)) event(hall);
};

/** These are drawn on a sheet. The rest is on paper of its own already, or printed on the wall. */
const NEEDS_PAPER: ReadonlySet<Decal> = new Set(["moon", "family", "sun", "piggy", "bubble", "bridge", "cake"] satisfies readonly Decal[]);
/** Metres, at most. */
const PICTURE = { width: 1.3, height: 0.98 };
/** Taped up where everybody will see it. It has its own chance, so that nothing else in its hall depends on it. */
const hangUp = ({ print, side, behind }: Hanging): Build => (hall) => {
  const random = new Random(`${hall.site.data.hash}${print}`);
  const { y, into } = hall.showpiece(side, behind);
  const height = Math.min(PICTURE.height, PICTURE.width / decalShape(print));
  const lean = random.range(-0.07, 0.07);
  const isOnPaper = NEEDS_PAPER.has(print);
  if (isOnlyInk(print) && !isOnPaper) return hall.stickOnWall(print, side, y, into, height, { lean, layer: 4 });
  if (isOnPaper) hall.stickOnWall(random.pick(["paper", "ruled"]), side, y, into, height, { lean, layer: 1, color: random.pick(["#fff", "#fff2cf", "#ffe3e0", "#e3f0ff"]) });
  hall.stickOnWall(print, side, y, into, height * (isOnPaper ? 0.93 : 1), { lean, layer: 2 });
  const width = isOnPaper ? height : height * decalShape(print);
  for (const corner of [-1, 1]) hall.stickOnWall("tape", side, y + height * 0.47, into + corner * side * width * 0.42, 0.12, { lean: corner * 0.7 + random.range(-0.3, 0.3), layer: 3 });
};
/** Cracks, and what is done about cracks with sticky tape. */
const mending: Build = (hall) => {
  const { random } = hall;
  for (let i = 0; i < Math.round(hall.damage * 7); i++) {
    const [side, y, into] = [random.pick([-1, 1]), random.range(2.1, 3.3), random.range(0.8, 12.2)];
    if (hall.isHole(side, into, y, 0.3)) continue;
    if (random.chance(0.6)) hall.stickOnWall("crack", side, y, into, random.range(0.45, 0.85), { lean: random.range(0, 6) });
    const patch = random.pick(["plaster", "bluePlaster", "tape", "scuff"] as const);
    hall.stickOnWall(patch, side, y, into, /plaster/i.test(patch) ? FOR_WEAR : 0.24, { lean: random.range(-1, 1), layer: 1 });
  }
};

// ---- Wool ----

const BEAM_BANDS = { broad: [3, 5, 6], usual: [3, 5], narrow: [5] } as const;
/** The lights hang from the wool: its arches are too low for them, and it has no beams. */
const threadsForLights: Build = (hall) => {
  for (const side of [-1, 1]) for (const share of [1, 3, 5]) hall.put("dowel", side * STRING.x, STRING.y + 0.03, (share / 6) * HALL_LENGTH, { size: [0.07, 0.6, 0.07], color: CREAM });
};
/** `sewnOn` is what the ride is about, cut out of felt. */
const knitted = (colors: readonly string[], sewnOn: readonly PartId[]): Build => (hall) => {
  const { random, site } = hall;
  const length = HALL_LENGTH / KNIT.bands;
  const holes = new Map<number, -1 | 0 | 1>();
  // The sun gets in through one stitch, or through two beside each other.
  for (const band of BEAM_BANDS[hall.beam]) if (!hall.isShown(site.sunny, (band + 0.5) * length)) holes.set(band, site.sunny);
  // Not under the arch.
  for (let i = countHoles(hall, 0) - holes.size; i > 0; i--) {
    const [band, side] = [random.int(1, KNIT.bands - 2), random.chance(0.2) ? 0 : hall.sideForHole()] as const;
    if (!holes.has(band)) holes.set(band, side);
  }
  for (let band = 0; band < KNIT.bands; band++) {
    const into = band * length;
    const wanted = holes.get(band);
    const side = wanted && hall.isShown(wanted, into + length / 2) ? undefined : wanted;
    const color = hall.shade(colors[(site.index * KNIT.bands + band) % colors.length]!, 0.04);
    // The hole is on the left: turned round, the ring has it on the right.
    if (side === 1) hall.put("knitBandWallHole", 0, 0, into + length, { turn: Math.PI, color });
    else hall.put(side === undefined ? "knitBand" : side === 0 ? "knitBandRoofHole" : "knitBandWallHole", 0, 0, into, { size: [random.range(0.995, 1.005), random.range(0.995, 1.005), 1], color });
    if (side === undefined) continue;
    const { wall, roof } = KNIT_HOLES;
    if (side === 0) hall.cutRoof(roof.x, KNIT.apex, into + length / 2, roof.along * 2, roof.across * 2);
    else hall.cut({ side, into: into + length / 2, y: wall.y, width: wall.along * 2, height: wall.high * 2 });
    // A dropped stitch, and everything that hung from it.
    for (let thread = 0; thread < 3; thread++) hall.put("looseYarn", side === 0 ? roof.x + random.range(-0.7, 0.7) : side * (KNIT.half - 0.1), side === 0 ? KNIT.apex - 0.05 : wall.y + wall.high - random.range(0.05, 0.3), into + length / 2 + random.range(-0.5, 0.5), { size: random.range(0.3, 0.8), color });
  }
  for (let i = 0; i < 3 + hall.damage * 6; i++) {
    const [side, y, into] = [random.pick([-1, 1]), random.range(0.5, 2), random.range(0.6, 12.4)];
    if (hall.isHole(side, into, y, 0.45)) continue;
    const [lean, size, color] = [random.range(-0.4, 0.4), random.range(0.5, 1), random.pick(PAINTBOX)];
    const turn = (-side * Math.PI) / 2;
    hall.put("feltPatch", side * 3.33, y, into, { turn, lean, size, color });
    hall.put(random.pick(sewnOn), side * (3.33 - 0.02 * size), y, into, { turn, lean, size, color: color === CREAM ? RED : CREAM });
  }
  threadsForLights(hall);
};
const pompoms = (colors: readonly string[], count: number): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < count; i++) {
    const [x, y, into] = [random.range(-1.9, 1.9), random.range(3.3, 3.6), random.range(0.7, 12.5)];
    hall.put("dowel", x, y, into, { size: [0.07, 0.95, 0.07], color: CREAM });
    hall.put("woolBall", x, y - 0.25, into, { size: random.range(0.8, 1.3), color: random.pick(colors) });
  }
};
const plushArch = (color: string): Build => (hall) => {
  hall.put("plushArch", 0, 0, 0, { color, lean: hall.random.range(-0.015, 0.015) });
  putYear(hall, 2.86, [CREAM, YELLOW, PINK], -0.36);
};

// ---- Cardboard ----

const PANEL_LENGTH = HALL_LENGTH / 3;
/** Every third of a wall is one side of a box, and a door has to be in the middle of it. */
const doorInPanel = (bay: number) => (bay % 2 ? null : (bay / 2 + 0.5) * PANEL_LENGTH);
interface CutPanel {
  part: PartId;
  hole: { along: number; y: number; width: number; height: number };
}
const CUT_CARD: readonly CutPanel[] = [
  { part: "panelStar", hole: { along: 0, y: 2.72, width: 1.1, height: 1.1 } },
  { part: "panelHoles", hole: { along: -0.05, y: 2.9, width: 2.3, height: 0.75 } },
  { part: "panelTorn", hole: { along: 1.22, y: 3.1, width: 1.8, height: 1.8 } },
  { part: "panelWindow", hole: { along: 0, y: 2.67, width: 1.85, height: 1.35 } },
];
const CUT_PAPER: readonly CutPanel[] = [
  { part: "paperPanelStar", hole: { along: 0, y: 2.72, width: 1.1, height: 1.1 } },
  { part: "paperPanelWindow", hole: { along: 0, y: 2.67, width: 1.85, height: 1.35 } },
];
interface Panels {
  whole: PartId;
  /** Which of `cut` lets the beam in, where the others are too small for one. */
  forBeam?: PartId;
  cut: readonly CutPanel[];
  color: (hall: HallPlan) => THREE.ColorRepresentation;
  /** How far out they stand from the face of the wall. */
  out: number;
  roof: number;
}
/** Radians that a cardboard door is short of standing straight into the hall: any wider open, and it hides the shelves behind it. */
const DOOR_AJAR = 0.95;
/** Sides of boxes, with whatever holes somebody has cut in them. */
const panelWalls = ({ whole, cut, forBeam, color, out, roof }: Panels): Build => (hall) => {
  const { random, site } = hall;
  const places = random.shuffle([0, 1, 2].flatMap((i) => [-1, 1].map((side) => ({ i, side: side as -1 | 1 })))).filter(({ i, side }) => !hall.doorNear(side, (i + 0.5) * PANEL_LENGTH) && !hall.isShown(side, (i + 0.5) * PANEL_LENGTH));
  // The first of them has the sun behind it.
  const isSunny = ({ side }: { side: -1 | 1 }) => side === hall.site.sunny;
  if (hall.sunshine === "blazing") places.sort((a, b) => Number(isSunny(b)) - Number(isSunny(a)));
  // Over a scene, if there is one, and otherwise further in: that can be seen for longer.
  const best = site.scenes?.length ? 1 : 2;
  const wanted = places.findIndex((place) => isSunny(place) && place.i === best);
  const first = wanted >= 0 ? wanted : places.findIndex(isSunny);
  if (first > 0) places.unshift(...places.splice(first, 1));
  const holes = new Map(places.slice(0, Math.max(countHoles(hall, roof), 1)).map(({ i, side }, nth) => {
    const any = random.pick(cut);
    return [i * side + (side > 0 ? 10 : 0), nth === 0 ? (cut.find(({ part }) => part === forBeam) ?? any) : any];
  }));
  for (const side of [-1, 1] as const) {
    const x = side * (hall.wall + out);
    for (let i = 0; i < 3; i++) {
      const into = (i + 0.5) * PANEL_LENGTH;
      const cutPanel = holes.get(i * side + (side > 0 ? 10 : 0));
      const isDoor = hall.doorNear(side, into);
      hall.put(isDoor ? "panelDoor" : (cutPanel?.part ?? whole), x, random.range(-0.02, 0.02), into, { turn: (side * Math.PI) / 2 + random.range(-0.012, 0.012), lean: random.range(-0.008, 0.008), color: hall.shade(color(hall), 0.05) });
      if (cutPanel) hall.cut({ ...cutPanel.hole, side, into: into + side * cutPanel.hole.along, behind: out });
      if (isDoor) hall.put("doorFlap", side * (hall.wall - 0.02), 0.03, into + 0.95, { turn: side > 0 ? Math.PI + DOOR_AJAR : -DOOR_AJAR, color: hall.shade(color(hall), 0.05) });
    }
    hall.boardUp(side, Math.abs(x) + 0.26, () => ROOF + 0.2, OUTSIDE_THE_WALL);
  }
};
/** `words` is what stands on the boxes, one to a hall. */
const printing = (words: readonly Decal[]): Build => (hall) => {
  const { random } = hall;
  let word = hall.only(words);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const [y, into] = [random.range(2.3, 3.1), (i + 0.5) * PANEL_LENGTH + random.range(-1, 1)];
      // The arch is before the first of them, and a scene before all of its side.
      if (word && i > 0 && !hall.site.scenes?.includes(side as -1 | 1) && !hall.site.quiet && !hall.isHole(side, into, y, 0.7)) {
        hall.stickOnWall(word, side, y, into, random.range(0.95, 1.05), { lean: random.range(-0.12, 0.12), layer: 4 });
        word = undefined;
      }
      if (random.chance(0.75)) hall.stickOnWall("tape", side, random.range(1.4, 3.4), i * PANEL_LENGTH, 0.32, { lean: random.range(-0.3, 0.3), layer: 4 });
    }
  }
};
const cardboard = (color: string, words: readonly Decal[] = []): Build => {
  const [walls, print] = [panelWalls({ whole: "panel", cut: CUT_CARD, color: () => color, out: 0.06, roof: 0.25 }), printing(words)];
  return (hall) => {
    walls(hall);
    print(hall);
  };
};
const lids = (color: string): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < 3; i++) {
    const into = (i + 0.5) * PANEL_LENGTH;
    if (i === 0 || !hall.hasTornRoof) {
      hall.put("lid", 0, 4.06 + random.range(-0.02, 0.02), into, { lean: random.range(-0.012, 0.012), color: hall.shade(color, 0.05) });
      continue;
    }
    // Left open. It was stuffy.
    for (const side of [-1, 1]) hall.put("flap", side * 3.3, 4.05, into, { turn: side > 0 ? 0 : Math.PI, lean: random.range(-0.8, -0.35), color: hall.shade(color, 0.05) });
    hall.cutRoof(0, 4.05, into, PANEL_LENGTH - 0.2, 3.4);
    hall.hasTornRoof = false;
  }
};
// ---- Curtains and paper ----

const cutCurtain = (hall: HallPlan, { side, bay }: Bay) => hall.cut({ side, into: (Math.floor(bayZ(bay) / CURTAIN.width) + 0.5) * CURTAIN.width - side * 0.22, y: 1.5, width: 0.92, height: 2 });
/** Metres: how wide a curtain is, and from where to where there is none, above the shelves and the pictures. */
const CURTAIN = { width: 1.3, short: 2.35, top: 4.1 } as const;
/** How many curtains beside each other are too short, and the first of them, the best first. */
const SHORT_CURTAINS = { broad: 3, usual: 2, narrow: 1 } as const;
const FIRST_SHORT = [5, 6, 4, 3, 2] as const;
/** The sun comes in over the short ones, and below by one that is tied back where there is room. */
const drawnCurtains: Build = (hall) => {
  const { sunny } = hall.site;
  const width = SHORT_CURTAINS[hall.beam] * CURTAIN.width;
  const into = FIRST_SHORT.map((first) => first * CURTAIN.width + width / 2).find((middle) => !hall.isShown(sunny, middle));
  if (into === undefined) hall.hasTornRoof = true;
  else hall.cut({ side: sunny, into, y: (CURTAIN.short + CURTAIN.top) / 2, width: width - 0.1, height: CURTAIN.top - CURTAIN.short });
  if (countHoles(hall, 0.2) === 0) return;
  const other = hall.takeBay(0, hall.sideForHole());
  if (other) cutCurtain(hall, other);
};
const curtains = (colors: readonly string[]): Build => (hall) => {
  const { random } = hall;
  for (const side of [-1, 1] as const) {
    hall.boardUp(side, hall.wall + 0.36, () => ROOF + 0.2, "#c96a88");
    for (let i = 0; i < 10; i++) {
      const into = (i + 0.5) * CURTAIN.width;
      const isTied = hall.isHole(side, into, 1.5, 0.05), isShort = !isTied && hall.isHole(side, into, 3);
      const long = isShort ? CURTAIN.short : 4.25 + random.range(-0.05, 0.1);
      hall.put(isTied ? "tiedCurtain" : "curtain", side * (hall.wall + 0.14), 0.02, into, { turn: (-side * Math.PI) / 2, size: [1.04, long, 1.2], color: hall.shade(random.pick(colors), 0.05) });
      if (isShort) hall.put("dowel", side * (hall.wall + 0.1), CURTAIN.short, into, { tilt: Math.PI / 2, size: [0.06, CURTAIN.width, 0.06], color: YELLOW });
    }
    hall.put("pole", side * hall.wall, 4.2, 0, { color: YELLOW });
  }
};
const mix = (from: string, to: string, t: number) => new THREE.Color(from).lerp(new THREE.Color(to), t);
const paperSides = panelWalls({ whole: "paperPanel", cut: CUT_PAPER, forBeam: "paperPanelWindow", color: (hall) => mix("#3f8fc0", "#f0876c", (Math.sin(hall.site.along * Math.PI * 5) + 1) / 2), out: 0.75, roof: 0 });
const cutouts = (near: string, far: string): Build => (hall) => {
  const { random, site } = hall;
  paperSides(hall);
  for (let i = 0; i < 3; i++) hall.put("paperLid", 0, ROOF + 0.05, (i + 0.5) * PANEL_LENGTH, { color: hall.shade("#5a9fd0") });
  for (let i = 0; i < 9; i++) {
    const t = (Math.sin(site.along * Math.PI * 5 + i * 0.45) + 1) / 2;
    const size = i % 2 ? 1 : 1.05;
    hall.put((["paper0", "paper1", "paper2", "paper3"] as const)[(i + site.index) % 4]!, random.range(-0.06, 0.06), random.range(-0.05, 0.05), 0.7 + i * 1.42, { lean: random.range(-0.02, 0.02), tilt: random.range(-0.012, 0.012) * (1 + hall.damage * 3), size: [size, size, 1], color: hall.shade(i % 3 === 1 ? "#fbe3bd" : mix(near, far, t), 0.05) });
  }
  for (let i = 0; i < 4; i++) hall.put("cloud", random.range(-1.8, 1.8), random.range(2.9, 3.3), random.range(1, 12), { size: random.range(0.35, 0.6), turn: random.range(-0.4, 0.4), color: "#fdf3e0" });
};
/** The stars that a child sticks on the wall over the bed. */
const starryWalls = (count: number): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < count; i++) {
    const [side, y, into] = [random.pick([-1, 1]), random.range(2, 3.6), random.range(0.8, 12.2)];
    if (!hall.isHole(side, into, y, 0.3)) hall.stickOnWall("star", side, y, into, random.range(0.2, 0.42), { lean: random.range(-0.5, 0.5) });
  }
};
const snowdrifts = (count: number): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < count; i++) {
    const [side, x, into, size, turn] = [random.pick([-1, 1]), random.range(2.2, 3.1), random.range(0.3, 12.7), random.range(0.6, 1.3), random.range(0, 6)];
    // Whoever stands there would have no feet.
    if (!hall.isTaken(side, into, size)) hall.put("drift", side * x, -0.02, into, { size, turn, color: "#eef3ff" });
  }
  for (let i = 0; i < 6; i++) hall.put("paperBall", random.pick([-1, 1]) * random.range(Math.max(1.15, floorFrom(hall.site)), 2.4), 0.12, random.range(0.5, 12.5), { size: random.range(0.35, 0.9), turn: random.range(0, 6), color: "#f4f7ff" });
};

// ---- What is in one hall and no other ----

const facing = (side: number) => (-side * Math.PI) / 2;
/** One of the prints, taped up where everybody will see it. */
const show = (decal: Decal, side?: -1 | 1): Build => (hall) => {
  const { height, ...spot } = hall.showpiece(side);
  const lean = hall.random.range(-0.07, 0.07);
  const size = height * (decalShape(decal) > 2 ? 0.6 : 0.95);
  hall.stickOnWall(decal, spot.side, spot.y, spot.into, size, { lean, layer: 1 });
  for (const corner of [-1, 1]) hall.stickOnWall("tape", spot.side, spot.y + size * 0.47, spot.into + corner * size * decalShape(decal) * 0.42, 0.11, { lean: -corner * spot.side * 0.6, layer: 2 });
};
const both = (...builds: readonly Build[]): Build => (hall) => {
  for (const build of builds) build(hall);
};
/** Somebody offers to look after everybody's keys here. */
const keyHooks: Build = (hall) => {
  const { side, into, y } = hall.showpiece();
  hall.stickOnWall("keysMinded", side, y + 0.32, into, 0.6);
  for (let i = 0; i < 5; i++) {
    const [along, x] = [into + (i - 2) * 0.26, side * (hall.wall - 0.01)];
    hall.put("hook", x, y - 0.18, along, { turn: facing(side), color: YELLOW });
    hall.put("doorKey", x - side * 0.06, y - 0.29, along, { turn: facing(side), lean: hall.random.range(-0.2, 0.2), color: YELLOW });
  }
};
/** Two of them, side by side, and nothing said about it. */
const twoMugs: Build = (hall) => {
  const [side, into] = [1, 5.4];
  hall.put("mug", side * 1.72, 0.05, into, { turn: 0.6, color: RED });
  hall.put("mug", side * 1.8, 0.05, into + 0.5, { turn: 2.4, color: BLUE });
};

// ---- The places ----

export interface Style {
  build: Build;
  lamp: string;
  /** The lamp's, in candela. */
  brightness: number;
  /** One bulb of the strings, in candela, where the sun blazes, before and after somebody lights the hall. Everywhere else it is `STRINGS_BESIDE_BEAM` in tunnel.ts. */
  strings: {
    colors: readonly string[];
    waiting: number;
    lit: number;
  };
  /** How far from the middle the face of the wall is. */
  wall: number;
  /** It bulges or hangs in folds, so nothing grows along it. */
  isRound?: boolean;
  /** 0 to 1. */
  damage: number;
  /** How the sun comes in, if not as usual. */
  beams?: Sunbeams;
  /** Where in a bay the wall can have a door, in metres into the hall. Null if it can't. */
  doorAt: (bay: number) => number | null;
  /** How far the entrance stands out from where the hall starts, in metres. */
  entranceDepth: number;
  /** Which side of the entrance the date is on. A set piece may need the other. */
  dateSide: -1 | 1;
  things: Things;
  /** The first hall without jokes. */
  quietFrom: number;
  /** Left free on both sides for a set piece. */
  clearBays: readonly number[];
  /** Left free in one hall, for what is planted or hangs there: see `HallPlan.showpiece`. `isAnotherStory` is a trip to some day, or a tale: Grandad writes in neither. */
  keptBays: (hall: number, isAnotherStory?: boolean) => readonly Bay[];
  /** What light looks like after the walls and the floor have had it. */
  bounce: { walls: string; floor: string };
  /** How high the floor is, so far beside the middle of the line and into a hall. */
  floorAt: (x: number, into: number) => number;
}
interface Place extends Pick<Style, "lamp" | "brightness" | "strings" | "damage" | "bounce">, Partial<Pick<Style, "wall" | "isRound" | "beams" | "doorAt" | "entranceDepth" | "dateSide" | "things" | "clearBays" | "quietFrom">> {
  floor: readonly Layer[];
  track: Build;
  /** What is in one hall and no other, by its number. */
  planted?: Readonly<Record<number, Build>>;
  /** Its places are kept, as in what-hangs.ts. */
  hangs?: Hangings | undefined;
  fromGrandad?: Hangings | undefined;
  /** How far the tops of the walls lean in, in metres. */
  leaning?: (along: number) => number;
  /** What has happened here. It comes before the walls, because some of it goes through them. */
  events: Build;
  shelves: Shelving;
  /** Smaller holes, if the walls don't see to that themselves. */
  holes?: Build;
  walls: Build;
  roof?: Build;
  entrance: Build;
  dressing: readonly Build[];
  lampshade: string;
}
function place({ floor, track, planted, hangs, fromGrandad, leaning, events, shelves, holes, walls, roof, entrance, dressing, lampshade, ...rest }: Place): Style {
  return {
    wall: 3.13,
    doorAt: doorBetweenBlocks,
    entranceDepth: 0.32,
    dateSide: -1,
    things: {},
    clearBays: [],
    quietFrom: Infinity,
    ...rest,
    floorAt: (x, into) => Math.max(...floor.map(({ part, y }) => y + floorHeight(part, x, into))),
    keptBays: (hall, isAnotherStory = false) => {
      const hanging = hangs?.[hall] ?? (isAnotherStory ? undefined : fromGrandad?.[hall]);
      if (hanging) return hanging.isSpokenOf ? [hanging, { side: hanging.side, bay: hanging.bay - 1 }] : [hanging];
      if (!planted?.[hall]) return [];
      const side = hall % 2 ? 1 : -1;
      const bay = rest.clearBays?.includes(2) ? 3 : 2;
      // Each side of the hall has one, and the first can be seen from afar: nothing stands in front of it.
      return [{ side, bay }, { side: side > 0 ? -1 : 1, bay }, { side, bay: bay - 1 }];
    },
    build: (hall) => {
      const { open, along, data } = hall.site;
      hall.lean = leaning?.(along) ?? 0;
      for (const { part, color, y } of floor) hall.put(part, 0, y, 0, { color: typeof color === "string" ? color : color(hall) });
      track(hall);
      if (!open) {
        const { index, kept } = hall.site;
        planted?.[index]?.(hall);
        const hanging = hangs?.[index] ?? fromGrandad?.[index];
        // Nothing was kept for it where the bays are somebody else's.
        if (hanging && isAmong(kept, hanging)) hangUp(hanging)(hall);
        events(hall);
        holes?.(hall);
      }
      // A drawn day has its scene to look at, and no real things that need a shelf.
      shelve(open || data.drawn ? { ...shelves, spare: 0 } : shelves)(hall);
      if (!open) {
        // Blocks and curtains have their holes by now, and lie flat behind a picture. Other walls are cut as they are put up.
        if (!holes) walls(hall);
        for (const dress of dressing) dress(hall);
        if (holes) walls(hall);
        roof?.(hall);
      }
      entrance(hall);
      hall.hangLamp(lampshade);
      hall.hangStrings(rest.strings.colors, "#4c6b4a");
    },
  };
}

export type StyleId = "nursery" | "courthouse" | "wool" | "market" | "theatre" | "towers" | "winter" | "makeBelieve" | "bank" | "cutouts" | "unfinished" | "lightsOn" | "denim" | "morning";
const SHELF_PAINT = [RED, BLUE, YELLOW, GREEN] as const;
export const STYLES: Record<StyleId, Style> = {
  /** Bare wood, a quilt for a sky, and nobody else awake. */
  nursery: place({
    hangs: HANGS.nursery,
    fromGrandad: FROM_GRANDAD.nursery,
    lamp: "#ffb067",
    brightness: 22,
    damage: 0.22,
    bounce: { walls: "#dcb98c", floor: "#a3b795" },
    strings: { colors: WARM_LIGHTS, waiting: 0.1, lit: 0.55 },
    floor: [layFloor("floor"), layFloor("rug", "#9cc3ae", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: happens(doorsAcross, doorway, rulerBridge, bookRamp, spill, flags, dominoes),
    shelves: { colors: SHELF_PAINT, spare: 0.12, full: 0.75, junk: ["box", "box", "spinningTop", "toyCar", "stackingRings", "marble", "smallBook", "abacus"], prices: ["freeForNow", "newMoney", "notPrinted"] },
    holes: blocksOut(true),
    walls: blockWalls({ color: anyOf([WOOD, WOOD, WOOD, WOOD, "#d9b283", CREAM, YELLOW, TEAL, RED]), letters: 0.4, cornice: WOOD }),
    roof: blanket(["quilt", "quilt", "mintBlanket"], PENCILS),
    entrance: woodenArch([TEAL, YELLOW, RED, BLUE]),
    dressing: [mending, litter(9)],
    lampshade: RED,
  }),
  /** Where grown-ups go to disagree. It has columns, because it is serious. */
  courthouse: place({
    hangs: HANGS.courthouse,
    fromGrandad: FROM_GRANDAD.courthouse,
    lamp: "#ffbd80",
    brightness: 22,
    damage: 0.35,
    bounce: { walls: "#d9c9ac", floor: "#d98a68" },
    strings: { colors: WARM_LIGHTS, waiting: 0.09, lit: 0.5 },
    floor: [layFloor("floor"), layFloor("rug", "#dc6a5c", 0.02)],
    track: woodenTrack(CREAM),
    events: happens(doorsAcross, collapse("clothCorner"), doorway, dominoes, bookRamp, rulerBridge, spill),
    shelves: { colors: [CREAM, NAVY], spare: 0.3, full: 0.95, junk: ["smallBook", "smallBook", "domino", "dice", "gavel", "box", "pocketWatch"], prices: ["everybodys", "tieBreak", "splitInTwo"] },
    holes: blocksOut(true),
    walls: blockWalls({ color: (hall, row) => (row === 0 || row === 5 ? NAVY : hall.random.chance(0.12) ? "#6f8fc0" : CREAM), letters: 0.1, cornice: RED }),
    entranceDepth: 0.44,
    roof: blanket(["tartanBlanket", "mintBlanket"], [RED, NAVY]),
    entrance: (hall) => {
      const color = hall.shade(CREAM, 0.03);
      for (const x of [-2.75, -1.98, 1.98, 2.75]) hall.put("column", x, 0, 0, { color, lean: hall.random.range(-0.015, 0.015) * (1 + hall.damage * 2) });
      hall.put("lintel", 0, 3, 0, { color: RED });
      // What the lights hang from: every other entrance is high enough to reach them itself.
      for (const side of [-1, 1]) hall.put("dowel", side * STRING.x, 3.19, 0, { size: [0.36, STRING.y + 0.1 - 3.19, 0.36], color: CREAM });
      putYear(hall, 3.21, [CREAM, WOOD]);
      if (hall.site.index % 4 === 0) hall.put("pediment", 0, 3.24, 0.5, { size: [1, 1.1, 0.5], color: NAVY });
    },
    dressing: [mending, litter(8, ["domino", "domino", "coin", "crumb", "looseCube", "paperBall", "shortPencil"])],
    lampshade: NAVY,
  }),
  /** Knitted, by somebody who couldn't stop. */
  wool: place({
    hangs: HANGS.wool,
    lamp: "#ffb877",
    brightness: 23,
    damage: 0.3,
    wall: 3.24,
    isRound: true,
    bounce: { walls: "#dcae8a", floor: "#84a86c" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.61 },
    floor: [layFloor("feltFloor", "#8dba76")],
    track: woolTrack(RED, "#b98a5e"),
    events: happens(spill, dominoes, flags),
    shelves: { colors: [ORANGE, PINK, YELLOW], spare: 0.25, full: 0.95, junk: ["woolBall", "woolBall", "button", "yoyo", "xylophone", "bowlOfMilk", "box"], prices: ["lastOne", "purrs", "cute"] },
    walls: knitted(["#e8836b", "#f3d9b0", "#6fa8a0", "#f3d9b0", "#f0b45a", "#f3d9b0"], ["feltFish", "feltHeart"]),
    roof: pompoms(["#e8836b", "#f0b45a", "#6fa8a0", PINK, CREAM], 7),
    entrance: mendWithBoard(-0.4, plushArch("#f0a04b")),
    dressing: [litter(13, ["woolBall", "woolBall", "woolBall", "button", "button", "fluff", "marble"])],
    lampshade: "#6fa8a0",
  }),
  /** The boxes the toys came in, and a tablecloth over them. Everything is for sale. */
  market: place({
    fromGrandad: FROM_GRANDAD.market,
    lamp: "#ffcb98",
    brightness: 21,
    damage: 0.4,
    wall: 3.2,
    bounce: { walls: "#a08a72", floor: "#a87262" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.61 },
    things: { token: [...FOOD, COINS], eth: FOOD },
    floor: [layFloor("floor"), layFloor("runner", "#fff", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    planted: { 0: keyHooks },
    events: happens(doorway, doorsAcross, spill, bookRamp, flags, rulerBridge),
    shelves: { colors: [RED, GREEN], spare: 0.45, full: 1, junk: ["parcel", "jamJar", "jamJar", "whisk", "scales", "coin", "smallBook", "marble"], prices: ["freshToday", "madeByAMachine", "sale", "wasOne"] },
    doorAt: doorInPanel,
    walls: cardboard("#fff"),
    roof: blanket(["awning"], [RED, WOOD]),
    entranceDepth: 0.6,
    entrance: mendWithBoard(-0.72, bookPortal([RED, TEAL, NAVY, GREEN, "#d98f4a", "#b86a94"], 0), -1),
    dressing: [mending, litter(12, ["crumb", "crumb", "crumb", "coin", "coin", "paperBall", "button", "marble"])],
    lampshade: GREEN,
  }),
  /** Velvet, gold frames, and pictures you could also just look at. */
  theatre: place({
    hangs: HANGS.theatre,
    fromGrandad: FROM_GRANDAD.theatre,
    lamp: "#ffc890",
    brightness: 25,
    damage: 0.15,
    wall: 3.02,
    isRound: true,
    bounce: { walls: "#f5b4b4", floor: "#a9cfb8" },
    strings: { colors: ["#ffd592", "#ffc56e"], waiting: 0.12, lit: 0.55 },
    floor: [layFloor("floor"), layFloor("rug", "#a9d6c4", 0.02)],
    track: woodenTrack("#e2b86a"),
    events: happens(doorway, flags, dominoes),
    shelves: { colors: [BUTTER], spare: 0, full: 0.85, junk: ["paintPot", "paintPot", "crayon", "trumpet", "spinningTop", "box", "coin"], prices: ["sold", "justCopyIt"] },
    holes: drawnCurtains,
    walls: curtains(["#f398a8", "#f7b0b8", "#fbdcc0"]),
    roof: blanket(["plainSheet"], [YELLOW], ["#fbe3bd"]),
    entrance: woodenArch([BUTTER], [CREAM, "#f398a8"]),
    dressing: [litter(6, ["coin", "coin", "crumb", "button", "paperBall"])],
    lampshade: BUTTER,
  }),
  /** Towers that were level on Monday. */
  towers: place({
    hangs: HANGS.towers,
    lamp: "#ffb067",
    brightness: 19,
    damage: 0.5,
    beams: "narrow",
    bounce: { walls: "#cbbda4", floor: "#b6b8bf" },
    strings: { colors: WARM_LIGHTS, waiting: 0.07, lit: 0.44 },
    things: { token: [COINS, SUITCASE] },
    floor: [layFloor("floor"), layFloor("rug", (hall) => mix("#9cc3ae", "#c3b0e6", hall.site.along), 0.02)],
    track: woodenTrack(CREAM, WOOD),
    quietFrom: 0,
    leaning: (along) => 0.12 + along * 0.85,
    planted: { 2: both(show("somebodysUp"), twoMugs) },
    events: happens(collapse("quiltCorner"), collapse("mintCorner"), doorway, spill, dominoes),
    shelves: { colors: [CREAM, BLUE], spare: 0.3, full: 0.85, junk: ["box", "marble", "toyBoat", "smallBook", "stackingRings", "coin", "coin"], prices: [] },
    holes: blocksOut(true),
    walls: blockWalls({ color: anyOf([CREAM, "#e6d3ae", "#8fb6d6", CREAM, PINK]), letters: 0.2, cornice: "#8fb6d6" }),
    roof: blanket(["quilt", "mintBlanket"], [BLUE, CREAM]),
    entrance: woodenArch([BLUE, CREAM], [CREAM, PINK]),
    dressing: [litter(12, ["coin", "coin", "looseCube", "crumb", "fluff", "marble"])],
    lampshade: BLUE,
  }),
  /** A snow fort, for machines that run hot. */
  winter: place({
    lamp: "#ff8f6b",
    brightness: 21,
    damage: 0.35,
    wall: 3.24,
    isRound: true,
    clearBays: [1, 3],
    bounce: { walls: "#c9cfec", floor: "#d5dcf0" },
    strings: { colors: ["#cfe0ff", "#ffffff", "#ffb45e", "#a9c8ff"], waiting: 0.11, lit: 0.55 },
    floor: [layFloor("feltFloor", "#cfd8e6")],
    track: woodenTrack("#dfe6f2", "#b9c8e0"),
    events: happens(flags, dominoes),
    shelves: { colors: [CREAM, "#8fa6df"], spare: 0.3, full: 0.85, junk: ["woolBall", "fan", "fan", "snowGlobe", "parcel", "marble", "box"], prices: ["soon", "nightWork"] },
    walls: knitted(["#8fa6df", "#b3bff0", "#f5c7d6", "#eef3ff"], ["feltBolt", "feltLeaf"]),
    roof: pompoms(["#f4f7ff", "#cfd8e6"], 12),
    entrance: mendWithBoard(-0.4, plushArch("#eef2fb")),
    dressing: [snowdrifts(11), litter(4, ["button", "marble", "crayon"])],
    lampshade: RED,
  }),
  /** A shop made of boxes. There is nothing in the boxes. */
  makeBelieve: place({
    fromGrandad: FROM_GRANDAD.makeBelieve,
    lamp: "#ffcf98",
    brightness: 26,
    damage: 0.55,
    beams: "narrow",
    wall: 3.2,
    dateSide: 1,
    bounce: { walls: "#c9b08c", floor: "#c1cbd6" },
    strings: { colors: WARM_LIGHTS, waiting: 0.03, lit: 0.39 },
    floor: [layFloor("floor", "#f3e6cf"), layFloor("rug", "#8fb0dc", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    quietFrom: 11,
    planted: { 0: show("fine"), 3: show("finest") },
    events: happens(doorway, spill, collapse("clothCorner")),
    shelves: { colors: ["#8fb0dc", CREAM], spare: 0.6, full: [0.5, 0.2, 1, 0.85, 0.35, 0.1, 0.05], junk: ["parcel", "coin", "coin", "box", "umbrellaStand", "snowGlobe", "teapot"], prices: ["soldOut", "trustUs"] },
    doorAt: doorInPanel,
    walls: cardboard("#dfe3ea"),
    roof: lids("#dfe3ea"),
    entrance: woodenArch([CORAL, "#8fb0dc"], [CREAM]),
    dressing: [mending, litter(12, ["paperBall", "paperBall", "crumb", "fluff", "coin"])],
    lampshade: CORAL,
  }),
  /** Marble, or paint that says it is. Closed. */
  bank: place({
    hangs: HANGS.bank,
    lamp: "#ffd9a0",
    brightness: 20,
    damage: 0.2,
    beams: "narrow",
    clearBays: [2],
    bounce: { walls: "#c2bcae", floor: "#93ad8c" },
    strings: { colors: ["#ffe6b8", "#ffd592"], waiting: 0.07, lit: 0.44 },
    floor: [layFloor("floor"), layFloor("rug", "#5fb0a0", 0.02)],
    track: woodenTrack(CREAM),
    planted: { 0: show("steady"), 2: show("oneInOneOut"), 4: show("refunds") },
    events: happens(doorway, bookRamp, dominoes, spill),
    shelves: { colors: [NAVY, "#d9a441"], spare: 0.35, full: 0.95, junk: ["box", "smallBook", "coin", "coin", "scales", "pocketWatch", "stamp"], prices: ["ninetyCents", "monToFri"] },
    holes: both(blocksOut(true), oneForTheSun),
    walls: blockWalls({ color: (_, row, column) => (row < 2 ? NAVY : (row + column) % 5 === 0 ? "#a9bcd8" : CREAM), letters: 0.06, cornice: "#d9a441" }),
    roof: blanket(["tartanBlanket", "plainSheet"], [NAVY, "#d9a441"], ["#fff", "#5fb0a0"]),
    entranceDepth: 0.6,
    entrance: bookPortal([NAVY, "#5fb0a0", "#d9687c", "#a68be0"], BOOK_TITLES.length / 2),
    dressing: [litter(7, ["coin", "coin", "shortPencil", "paperBall", "button"])],
    lampshade: "#5fb0a0",
  }),
  /** Paper hills, one behind another, and a night light. Good for secrets. */
  cutouts: place({
    hangs: HANGS.cutouts,
    fromGrandad: FROM_GRANDAD.cutouts,
    lamp: "#ffcf9a",
    brightness: 27,
    damage: 0.25,
    beams: "usual",
    wall: 2.9,
    bounce: { walls: "#f3d9cc", floor: "#c4dedb" },
    strings: { colors: ["#ffd592", "#ffc56e", "#cfe0ff"], waiting: 0.12, lit: 0.55 },
    floor: [layFloor("paperFloor", (hall) => mix("#86c9d4", "#f2b48c", hall.site.along))],
    track: woodenTrack("#e9dcc0"),
    quietFrom: 12,
    events: happens(flags, spill, dominoes),
    shelves: { colors: ["#e0708a", "#f3d9b0"], spare: 0.1, full: 0.85, junk: ["smallBook", "toyTelephone", "toyTelephone", "stamp", "marble", "box"], prices: ["payWithYou", "passItOn"] },
    entranceDepth: 0.05,
    walls: cutouts("#4f9fce", "#ff9d78"),
    entrance: mendWithBoard(-1.15, (hall) => {
      hall.put("paper1", 0, 0, 0, { color: "#f0c987", size: [1.02, 1, 2] });
      // Before the last paper hill of the hall in front, which would cover half of it.
      putYear(hall, 3.2, [CREAM, "#f0c987"], -1.15);
    }),
    dressing: [starryWalls(9), litter(8, ["paperBall", "paperBall", "crayon", "crayon", "button"])],
    lampshade: "#f59bb0",
  }),
  /** As far as anybody has got. The tools are still out. */
  unfinished: place({
    hangs: HANGS.unfinished,
    fromGrandad: FROM_GRANDAD.unfinished,
    lamp: "#ffc48c",
    brightness: 28,
    damage: 0.45,
    beams: "broad",
    bounce: { walls: "#ffe3c6", floor: "#efcda6" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.55 },
    floor: [layFloor("floor")],
    track: woodenTrack(WOOD),
    events: happens(rulerBridge, bookRamp, spill, doorsAcross, flags, doorway),
    shelves: { colors: [WOOD, ORANGE], spare: 0.15, full: 0.85, junk: ["parcel", "toyCar", "rocket", "toyTelephone", "crayon", "box", "teapot"], prices: ["onTime", null, null, null, null, "toyPhone", null, "penny"] },
    holes: blocksOut(true),
    walls: blockWalls({ color: anyOf([RED, ORANGE, YELLOW, "#86c492", "#74c0ba", "#86b6e4", PERIWINKLE, PINK, CREAM, CREAM, WOOD, WOOD]), letters: 0.4, cornice: ORANGE }),
    roof: blanket(["mintBlanket", "denimSheet", "quilt"], PENCILS),
    entrance: woodenArch([ORANGE, GREEN, WOOD]),
    dressing: [litter(18, ["looseCube", "looseCube", "looseCube", "crayon", "crayon", "shortPencil", "crumb", "button"])],
    lampshade: YELLOW,
  }),
  /** Every light in the house is on, because of the noise. */
  lightsOn: place({
    hangs: HANGS.lightsOn,
    lamp: "#ffc48c",
    brightness: 20,
    damage: 0.7,
    beams: "broad",
    bounce: { walls: "#b9acd6", floor: "#b5a4a8" },
    strings: { colors: ["#ff8f6b", "#ffb45e", "#ffd592"], waiting: 0.07, lit: 0.66 },
    floor: [layFloor("floor"), layFloor("rug", PERIWINKLE, 0.02)],
    track: woodenTrack("#d8c3a0"),
    planted: { 0: show("allFine") },
    events: happens(collapse("quiltCorner"), collapse("clothCorner"), doorway, doorsAcross, spill),
    shelves: { colors: [RED, PERIWINKLE], spare: 0.3, full: 0.85, junk: ["padlock", "padlock", "torch", "box", "marble", "smallBook", "dice"], prices: ["hurry", "sendOne"] },
    holes: blocksOut(true),
    walls: blockWalls({ color: anyOf(["#9aa8ea", "#b2a6ea", "#8abce6", "#d3b0e8", "#f4a08e"]), letters: 0.2, cornice: RED }),
    roof: blanket(["denimSheet", "tartanBlanket"], [RED, PERIWINKLE]),
    entrance: woodenArch([RED]),
    dressing: [mending, litter(14, ["key", "key", "looseCube", "crumb", "fluff", "marble"])],
    lampshade: RED,
  }),
  /** The practice line: shoe boxes, and somebody's old jeans. */
  denim: place({
    lamp: "#ffb877",
    brightness: 22,
    damage: 0.3,
    wall: 3.2,
    bounce: { walls: "#c09468", floor: "#6b7f98" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.61 },
    floor: [layFloor("floor"), layFloor("denimRunner", "#fff", 0.02)],
    track: woodenTrack(YELLOW, CREAM, WOOD),
    planted: { 2: show("sourceFrog") },
    events: happens(doorway, doorsAcross, rulerBridge, bookRamp, spill, dominoes, flags),
    shelves: { colors: SHELF_PAINT, spare: 0.3, full: 0.95, junk: ["toyBoat", "yoyo", "dice", "trumpet", "box", "domino", "jamJar", "parcel"], prices: ["practice"] },
    doorAt: doorInPanel,
    walls: cardboard("#fff1dc", ["shake", "batteries", "leverage", "nobody", "inside", "pyramid", "trust", "vibes"]),
    roof: blanket(["denimSheet", "mintBlanket", "denimSheet"], PENCILS),
    entrance: woodenArch([ORANGE, TEAL, PINK]),
    dressing: [mending, litter(12)],
    lampshade: YELLOW,
  }),
  /** Somebody has opened the curtains. */
  morning: place({
    hangs: HANGS.morning,
    fromGrandad: FROM_GRANDAD.morning,
    lamp: "#ffd9a8",
    brightness: 24,
    damage: 0.12,
    beams: "broad",
    bounce: { walls: "#e6cfae", floor: "#d9b48c" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.15, lit: 0.61 },
    floor: [layFloor("floor"), layFloor("rug", "#f0c9a0", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    planted: { 0: twoMugs },
    events: happens(doorway, doorsAcross, rulerBridge, flags, bookRamp),
    shelves: { colors: [PINK, YELLOW, "#9fd0c0"], spare: 0.2, full: 0.85, junk: ["teapot", "bowlOfMilk", "button", "toyBoat", "yoyo", "smallBook", "marble"], prices: ["paid", "yours"] },
    holes: blocksOut(true),
    walls: blockWalls({ color: anyOf(["#f7dcae", "#f5b8b0", "#a9d6c4", "#a9cbe8", CREAM, "#f7cf7a"]), letters: 0.3, cornice: "#f5b8b0" }),
    roof: blanket(["quilt", "awning"], PENCILS),
    entrance: woodenArch([YELLOW, PINK, "#7fc4ae"]),
    dressing: [litter(7)],
    lampshade: YELLOW,
  }),
};
