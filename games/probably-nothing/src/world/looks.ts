import * as THREE from "three";
import type { TargetKind } from "../../shared/types.ts";
import type { ModelId } from "./assets.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import { type Bay, bayZ, type HallPlan, SHELF_TOPS, SHELF_X } from "./hall-plan.ts";
import { BOOK_TITLES, type Decal } from "./prints.ts";
import { ARCH, KNIT, type MaterialId, type PartId, TRACK } from "./toys.ts";

// Fourteen places a child has built the same railway through, out of whatever was in reach.

const RED = "#d9483b";
const ORANGE = "#ee8a35";
const YELLOW = "#f2bd3c";
const GREEN = "#5fa364";
const TEAL = "#3f9c9a";
const BLUE = "#4a86c5";
const NAVY = "#33507f";
const PINK = "#ee9aa2";
const CREAM = "#f3e3c3";
const WOOD = "#e8c79a";
const PAINTBOX = [RED, ORANGE, YELLOW, GREEN, TEAL, BLUE, NAVY, PINK, CREAM] as const;
const PENCILS = [RED, YELLOW, BLUE, GREEN, ORANGE, TEAL] as const;
const PARTY_LIGHTS = ["#ffb45e", "#ffc56e", "#ff8f6b", "#8fd6b0", "#f79ab5"] as const;
const WARM_LIGHTS = ["#ffb45e", "#ffc56e", "#ffd592"] as const;
const DUSK = "#ffb26b";
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"] as const;

// ---- What is on the shelves ----

/** What stands for a kind of record. */
export interface Thing {
  shape: { part: PartId } | { model: ModelId; only?: (material: string) => boolean; madeOf?: MaterialId } | { paper: "letter" | "envelope" };
  scale: number;
  /** One of them each, for what comes in more than one. */
  colors?: readonly string[];
  turn?: number;
  tilt?: number;
  lift?: number;
}
const SUITCASE: Thing = { shape: { model: "vintage_suitcase", only: (material) => material === "vintage_suitcase_01" }, scale: 0.62, turn: 0.3 };
const COINS: Thing = { shape: { part: "coins" }, scale: 1.15 };
type ShelfKind = Exclude<TargetKind, "mint" | "nft">;
type Things = Partial<Record<ShelfKind, readonly Thing[]>>;
export const THINGS: Record<ShelfKind, readonly Thing[]> = {
  reward: [{ shape: { model: "garden_gnome" }, scale: 0.68 }],
  eth: [SUITCASE],
  token: [COINS],
  approval: [{ shape: { model: "classic_laptop" }, scale: 0.72 }],
  swap: [{ shape: { model: "CashRegister_01" }, scale: 0.68 }],
  kitty: [{ shape: { model: "concrete_cat_statue", madeOf: "plush" }, scale: 1.4, colors: ["#f0a35c", CREAM, "#a9a3b8", "#c98a5a", PINK] }],
  deploy: [{ shape: { part: "standingBook" }, scale: 1, colors: [RED, NAVY, GREEN, TEAL] }],
  failed: [{ shape: { model: "WetFloorSign_01" }, scale: 0.68 }],
  stake: [{ shape: { model: "alarm_clock_01", only: (material) => !material.includes("glass") }, scale: 2.6 }],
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
  rows?: (hall: HallPlan, side: number, into: number) => number;
  /** How far the top leans in, in metres. */
  leaning?: (hall: HallPlan) => number;
  /** What is behind a block that isn't there. */
  behind?: "dark" | "daylight";
}
const anyOf = (colors: readonly string[]) => (hall: HallPlan) => hall.random.pick(colors);

const blockWalls = ({ color, letters, cornice, rows, leaning, behind = "dark" }: Blocks): Build => (hall) => {
  const { random, damage } = hall;
  const lean = leaning?.(hall) ?? 0;
  for (const side of [-1, 1] as const) {
    const x = side * (hall.wall + CUBE / 2);
    const heights = Array.from({ length: COLUMNS }, (_, column) => Math.round(rows?.(hall, side, (column + 0.5) * CUBE) ?? ROWS));
    const isEmpty = (row: number, column: number) => row >= (heights[column] ?? 0) || hall.isHole(side, (column + 0.5) * CUBE, row * CUBE);
    let gaps = 0;
    for (let row = 0; row < ROWS; row++) {
      const y = (row + 0.5) * CUBE;
      const inwards = lean * ((row + 0.5) / ROWS) ** 1.6;
      for (let column = 0; column < COLUMNS; column++) {
        if (isEmpty(row, column)) continue;
        const into = (column + 0.5) * CUBE;
        const paint = hall.shade(color(hall, row, column));
        const flat = hall.isFlat(side, into);
        const roll = random.next();
        if (!flat && row > 0 && row < ROWS - 1 && gaps < 3 && roll < 0.006 + damage * 0.03) {
          gaps++;
          if (behind === "daylight") letDaylightIn(hall, side, y, into);
          else if (random.chance(0.5)) hall.put("eyes", x + side * 0.1, y, into, { turn: (-side * Math.PI) / 2 + random.range(-0.3, 0.3) });
          continue;
        }
        const long = !isEmpty(row, column + 1) && random.chance(0.28);
        // Pushed in, or pulled out by somebody who wanted to see whether it would hold.
        const jut = flat ? 0 : roll > 0.93 - damage * 0.08 ? random.range(0.05, 0.2) : roll > 0.84 ? -random.range(0.04, 0.16) : random.range(-0.012, 0.012);
        const crooked = random.chance(0.12) ? 0.06 + damage * 0.08 : 0.012;
        hall.put(long ? "brick" : "cube", x - side * (inwards + jut), y, long ? into + CUBE / 2 : into, {
          turn: random.range(-crooked, crooked) * (long ? 0.4 : 1),
          tilt: long ? 0 : random.range(-crooked, crooked),
          lean: side * lean * 0.12 * (row / ROWS),
          color: paint,
          ...(!long && random.chance(letters) && { glyph: random.pick(LETTERS) }),
        });
        if (long) column++;
      }
    }
    for (let column = 0; column < COLUMNS; column += 2) {
      if (Math.min(heights[column]!, heights[column + 1]!) < ROWS || random.chance(damage * 0.12)) continue;
      hall.put("slab", x - side * (lean + 0.06), WALL_TOP + 0.155, (column + 1) * CUBE, { turn: Math.PI / 2 + random.range(-0.03, 0.03) * (1 + damage * 2), color: hall.shade(cornice) });
    }
  }
};
/** A wedge of light, where the curtain doesn't quite shut. */
function letDaylightIn(hall: HallPlan, side: number, y: number, into: number): void {
  hall.put("window", side * (hall.wall + 0.5), y, into, { turn: (-side * Math.PI) / 2, size: 0.7, color: new THREE.Color("#ffdca0").multiplyScalar(2.4) });
  hall.put("sunbeam", side * (hall.wall - 0.02), y, into, { lean: side * 2.25, size: [0.6, 4.4, 0.6], color: "#ffd9a0" });
}

const layFloor = (part: PartId, color: string | ((hall: HallPlan) => THREE.ColorRepresentation) = "#fff", y = 0): Build => (hall) => hall.put(part, 0, y, 0, { color: typeof color === "string" ? color : color(hall) });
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

/** The block's number, in letter blocks along the top of whatever the entrance is. */
function putNumber(hall: HallPlan, y: number, colors: readonly string[], into = 0): void {
  const { random } = hall;
  const digits = [...String(hall.site.data.number)];
  for (const [i, digit] of digits.entries()) {
    const slipped = random.chance(0.1 + hall.damage * 0.16);
    hall.put("digit", (i - (digits.length - 1) / 2) * 0.47, y + (slipped ? 0.24 : 0.22), into, { turn: random.range(-0.14, 0.14), lean: slipped ? random.range(-0.16, 0.16) : 0, color: random.pick(colors), glyph: digit, wear: 0.15 });
  }
}
const PLAIN = [CREAM, WOOD, YELLOW] as const;
const woodenArch = (colors: readonly string[], digits: readonly string[] = PLAIN): Build => (hall) => {
  const { random } = hall;
  hall.put("arch", random.range(-0.03, 0.03), 0, 0, { turn: random.range(-0.012, 0.012), color: hall.shade(colors[hall.site.index % colors.length]!) });
  putNumber(hall, ARCH.height, digits);
  if (!random.chance(hall.damage * 0.8)) return;
  const x = random.pick([-2.76, 2.76]);
  hall.stick("crack", x, 1.7, -0.312, 0.5, { lean: random.range(0, 6) });
  hall.stick(random.pick(["plaster", "bluePlaster"]), x, 1.68, -0.32, 0.2, { lean: random.range(-0.9, 0.9) });
};
/** Two piles of books and a long one across. */
const bookPortal = (colors: readonly string[]): Build => (hall) => {
  const { random } = hall;
  const title = (): Decal => `title${random.int(0, BOOK_TITLES.length - 1)}`;
  for (const side of [-1, 1]) {
    for (let y = 0; y < 3.05; ) {
      const thick = Math.min(random.range(0.24, 0.5), 3.3 - y);
      const [x, into, turn] = [side * (2.95 + random.range(-0.09, 0.09)), random.range(-0.06, 0.06), random.range(-0.1, 0.1)];
      hall.put("book", x, y + thick / 2, into, { size: [random.range(1, 1.3), thick * 0.97, 1.05], turn, color: hall.shade(random.pick(colors)) });
      if (thick > 0.3) hall.stick(title(), x, y + thick / 2, into - 0.545, 0.115, { turn });
      y += thick;
    }
  }
  hall.put("longBook", 0, 3.47, 0, { turn: random.range(-0.02, 0.02), lean: random.range(-0.012, 0.012), color: random.pick(colors) });
  hall.stick(title(), 0, 3.47, -0.63, 0.3);
  putNumber(hall, 3.65, PLAIN);
};
const blanket = (parts: readonly PartId[], beams: readonly string[], colors: readonly string[] = ["#fff"]): Build => (hall) => {
  const { index } = hall.site;
  hall.layBeams(ROOF, beams);
  hall.put(parts[index % parts.length]!, 0, ROOF + (index % 2) * 0.03, 0, { color: colors[index % colors.length]! });
};

// ---- Shelves ----

interface Shelving {
  colors: readonly string[];
  /** 0 to 1: how many there are that nothing needs. */
  spare: number;
  /** 0 to 1: how much is on them besides. */
  full: number;
  junk: readonly PartId[];
}
const TOY_JUNK = ["box", "box", "marble", "woolBall", "smallBook", "smallBook", "domino", "coin", "crayon"] as const satisfies readonly PartId[];
const PARCELS = ["parcel", "parcel", "parcel", "smallBook", "box"] as const satisfies readonly PartId[];

const shelve = ({ colors, spare, full, junk }: Shelving): Build => (hall) => {
  const { random, site, damage } = hall;
  const extra: Bay[] = [];
  for (let i = hall.freeBays.length; i > 0; i--) {
    if (!random.chance(spare)) continue;
    const bay = hall.takeBay();
    if (bay) extra.push(bay);
  }
  hall.flat.push(...extra);
  for (const bay of [...site.shelved, ...extra]) {
    const { side } = bay;
    const into = bayZ(bay.bay);
    const needed = site.shelved.includes(bay);
    const slipped = !needed && random.chance(damage * 0.5) ? 2 : -1;
    const turn = (side * Math.PI) / 2;
    const color = random.pick(colors);
    for (const end of [-1, 1]) for (const deep of [-0.17, 0.17]) hall.put("dowel", side * (SHELF_X + deep), 0, into + end * 0.68, { size: [1, 1.95, 1], color, lean: random.range(-0.012, 0.012) });
    for (const [level, top] of SHELF_TOPS.entries()) {
      const isSlipped = level === slipped;
      hall.put(!needed && random.chance(0.15 + damage * 0.4) ? "saggingShelf" : "shelf", side * SHELF_X, top - (isSlipped ? 0.2 : 0.0375), into, { turn, lean: isSlipped ? 0.3 : random.range(-0.012, 0.012), color: hall.shade(WOOD, 0.08) });
      if (isSlipped || (needed && (level === 1 || level === 2))) continue;
      for (const along of [-0.5, -0.17, 0.17, 0.5]) {
        if (!random.chance(full * (0.35 + site.data.fullness * 0.65))) continue;
        const part = random.pick(junk);
        const isRound = part === "marble" || part === "woolBall";
        hall.put(part, side * (SHELF_X + random.range(-0.08, 0.06)), top, into + along + random.range(-0.05, 0.05), {
          turn: turn + random.range(-0.5, 0.5),
          size: isRound ? random.range(0.6, 0.9) : random.range(0.8, 1),
          color: hall.shade(part === "parcel" ? "#fff" : random.pick(PAINTBOX), 0.1),
          ...(part === "box" && random.chance(0.5) && { glyph: random.pick(LETTERS) }),
        });
      }
    }
    if (random.chance(0.18)) hall.stick(random.pick(["price", "sale", "sold", "star"]), side * (SHELF_X - 0.272), SHELF_TOPS[3] - 0.04, into + random.range(-0.4, 0.4), 0.15, { turn: -turn, lean: random.range(-0.2, 0.2) });
  }
};

// ---- Things that happened ----

const LOST = ["marble", "marble", "coin", "crayon", "button", "crumb", "crumb", "fluff", "looseCube", "domino", "shortPencil", "paperBall"] as const satisfies readonly PartId[];
const OWN_COLORS: Partial<Record<PartId, string>> = { crumb: "#d29a56", fluff: "#b3a9b8", paperBall: "#fff6e4", domino: "#3a3340", key: YELLOW, coin: YELLOW };
/** On the floor, where a wheel won't find them. */
const litter = (count: number, parts: readonly PartId[] = LOST): Build => (hall) => {
  const { random, damage } = hall;
  const side = () => random.pick([-1, 1]);
  for (let i = 0; i < count * (0.6 + damage); i++) {
    const part = random.pick(parts);
    const [x, into, turn] = [side() * random.range(1.06, 2.28), random.range(0.5, HALL_LENGTH - 0.4), random.range(0, 6.28)];
    const color = OWN_COLORS[part] ?? random.pick(PAINTBOX);
    if (part === "domino" || part === "key") hall.put(part, x, 0.09, into, { tilt: Math.PI / 2, turn, color });
    else if (part === "looseCube") hall.put(part, x + Math.sign(x) * 0.2, 0.33, into, { turn, size: random.range(0.7, 0.95), color, glyph: random.pick(LETTERS) });
    else if (part === "shortPencil") hall.put(part, Math.sign(x) * random.range(1.5, 2.2), 0.13, into, { turn: Math.PI / 2 + random.range(-0.4, 0.4), color });
    else hall.put(part, x, part === "crumb" ? 0.06 : part === "fluff" || part === "paperBall" ? 0.16 : 0.04, into, { turn, size: part === "crumb" ? random.range(0.3, 0.9) : random.range(0.7, 1.1), color });
  }
  if (random.chance(0.16)) hall.put("sock", side() * 1.75, 0.04, random.range(2, 11), { turn: random.range(0, 6), color: random.pick([BLUE, GREEN, "#7f86b8"]) });
  if (random.chance(0.3)) hall.stickOnFloor("crumbs", side() * random.range(1.2, 2), 0.09, random.range(1, 12), 0.7, random.range(0, 6));
  if (random.chance(0.14)) for (let step = 0; step < 4; step++) hall.stickOnFloor("paws", 1.4 + step * 0.05, 0.09, 2 + step * 0.95, 0.42, Math.PI / 2);
};

/** What can be seen through a hole: light from another room, or somebody. */
type Beyond = string | "eyes";
function openWall(hall: HallPlan, bay: Bay, beyond: Beyond): void {
  const { random } = hall;
  const { side } = bay;
  const into = bayZ(bay.bay);
  const turn = (-side * Math.PI) / 2;
  hall.holes.push(bay);
  hall.put("plank", side * (hall.wall + 0.2), 2.63, into, { color: WOOD });
  if (beyond === "eyes") {
    for (let i = random.int(1, 3); i > 0; i--) hall.put("eyes", side * random.range(4.4, 5.4), random.range(0.3, 1.9), into + random.range(-0.7, 0.7), { turn, size: random.range(0.9, 1.6) });
    return;
  }
  hall.put("window", side * 7.4, 1.4, into, { turn, size: [5, 2.8, 1], color: new THREE.Color(beyond).multiplyScalar(1.1) });
  hall.put("looseCube", side * 5.2, 0.33, into - 0.6, { turn: 0.5, color: random.pick(PAINTBOX) });
}
/** Another line, going somewhere that isn't in the story. */
const crossing = (beyond: Beyond): Build => (hall) => {
  const bays = hall.takeOpposite();
  if (!bays) return;
  for (const bay of bays) {
    openWall(hall, bay, beyond);
    for (const piece of [0, 1]) hall.put("track", bay.side * (0.74 + piece * TRACK.piece), 0, bayZ(bay.bay), { turn: (-bay.side * Math.PI) / 2, color: hall.shade(YELLOW, 0.05) });
  }
};
const doorway = (beyond: Beyond): Build => (hall) => {
  const bay = hall.takeBay();
  if (bay) openWall(hall, bay, beyond);
};
/** Somebody leaned on it. */
const collapse = (corner: PartId, beyond: Beyond): Build => (hall) => {
  const { random } = hall;
  const bay = hall.takeBay(1);
  if (!bay) return;
  const { side } = bay;
  const into = bayZ(bay.bay);
  openWall(hall, bay, beyond);
  hall.put(corner, side * 2.85, ROOF - 0.1, into, { turn: (-side * Math.PI) / 2 + random.range(-0.2, 0.2) });
  for (let i = 0; i < 9; i++) {
    const out = random.next();
    hall.put(random.pick(["looseCube", "looseCube", "slab"]), side * (3.4 - out * 1.7), 0.33 + (1 - out) * random.range(0, 0.9), into + random.range(-0.95, 0.95), { turn: random.range(0, 6), tilt: random.range(-0.5, 0.5), lean: random.range(-0.5, 0.5), color: hall.shade(random.pick(PAINTBOX)), glyph: random.pick(LETTERS), wear: 0.7 });
  }
};
/** High up, for whoever isn't afraid of it. */
const rulerBridge: Build = (hall) => {
  const { random } = hall;
  const into = random.pick([4.35, 8.7]);
  hall.put("ruler", 0, 3.62, into, { turn: random.range(-0.1, 0.1), lean: random.range(-0.03, 0.03), color: YELLOW });
  for (const x of [-1.6, 0.2, 1.5]) hall.put(random.pick(["marble", "box", "domino", "woolBall"]), x + random.range(-0.4, 0.4), 3.66, into, { size: 0.9, color: random.pick(PAINTBOX) });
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
    hall.put("domino", side * (1.42 + Math.sin(i * 0.5) * 0.22), hasFallen ? 0.08 : 0.04, from + i * 0.36, { tilt: hasFallen ? -1.05 : 0, turn: Math.cos(i * 0.5) * 0.3 * side, color: "#3a3340" });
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
const flags: Build = (hall) => hall.put("bunting", 0, 3.75, hall.random.pick([3.2, 9.6]), { turn: hall.random.range(-0.15, 0.15) });

/** One of these a hall, or two where more has gone wrong. */
const happens = (...events: readonly Build[]): Build => (hall) => {
  const count = hall.random.chance(0.35 + hall.damage * 0.5) ? 2 : 1;
  for (const event of hall.random.shuffle([...events]).slice(0, count)) event(hall);
};

const DRAWN = ["moon", "chart", "bank", "family", "eth", "whale", "sun", "monster", "robot"] as const satisfies readonly Decal[];
/** On paper, with tape, wherever nobody has put a shelf. */
const pictures = (chance: number, drawings: readonly Decal[] = DRAWN, height = 1.05): Build => (hall) => {
  const { random, damage } = hall;
  for (const bay of hall.freeBays) {
    if (!random.chance(chance)) continue;
    hall.flat.push(bay);
    const { side } = bay;
    const [y, into, lean] = [random.range(1.45, 1.95), bayZ(bay.bay) + random.range(-0.25, 0.25), random.range(-0.13, 0.13)];
    const drawing = random.pick(drawings);
    const peeled = random.chance(0.35 + damage * 0.3);
    // A price is already on paper of its own.
    if (DRAWN.some((name) => name === drawing) || drawing === "down" || drawing === "tally" || drawing === "arrow") {
      hall.stickOnWall(random.pick(["paper", "ruled"]), side, y, into, height, { lean, peeled, color: random.pick(["#fff", "#fff2cf", "#ffe3e0", "#e3f0ff"]) });
    }
    hall.stickOnWall(drawing, side, y, into, drawing === "tally" || drawing === "arrow" ? height * 0.3 : height * 0.93, { lean, peeled, layer: 1 });
    for (const corner of peeled ? [-1] : [-1, 1]) hall.stickOnWall("tape", side, y + height * 0.47, into + corner * side * height * 0.42, 0.12, { lean: corner * 0.7 + random.range(-0.3, 0.3), layer: 2 });
  }
};
/** Cracks, and what a child does about cracks. */
const mending: Build = (hall) => {
  const { random } = hall;
  for (let i = 0; i < Math.round(hall.damage * 7); i++) {
    const [side, y, into] = [random.pick([-1, 1]), random.range(2.1, 3.3), random.range(0.8, 12.2)];
    if (random.chance(0.6)) hall.stickOnWall("crack", side, y, into, random.range(0.45, 0.85), { lean: random.range(0, 6) });
    hall.stickOnWall(random.pick(["plaster", "bluePlaster", "tape", "scuff"]), side, y, into, 0.24, { lean: random.range(-1, 1), layer: 1 });
  }
};

// ---- Wool ----

const knitted = (colors: readonly string[], dropped: number): Build => (hall) => {
  const { random, site } = hall;
  const length = HALL_LENGTH / KNIT.bands;
  for (let band = 0; band < KNIT.bands; band++) {
    const into = band * length;
    // A dropped stitch. All right, a dropped row.
    if (band > 0 && random.chance(dropped * hall.damage)) {
      for (let i = 0; i < 4; i++) hall.put("looseYarn", random.range(-2, 2), 4.1, into + random.next() * length, { size: random.range(0.6, 1), color: random.pick(colors) });
      continue;
    }
    hall.put("knitBand", random.range(-0.03, 0.03), 0, into, { size: [random.range(0.985, 1.03), random.range(0.98, 1.04), 1.01], color: hall.shade(colors[(site.index * KNIT.bands + band) % colors.length]!, 0.04) });
  }
  for (let i = 0; i < 3 + hall.damage * 6; i++) {
    const side = random.pick([-1, 1]);
    hall.put("feltPatch", side * 3.29, random.range(0.5, 2), random.range(0.6, 12.4), { turn: (-side * Math.PI) / 2, lean: random.range(-0.4, 0.4), size: random.range(0.5, 1), color: random.pick(PAINTBOX) });
  }
};
const pompoms = (colors: readonly string[], count: number): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < count; i++) {
    const [x, y, into] = [random.range(-1.9, 1.9), random.range(3.3, 3.6), random.range(0.7, 12.5)];
    hall.put("dowel", x, y, into, { size: [0.12, 0.95, 0.12], color: CREAM });
    hall.put("woolBall", x, y - 0.25, into, { size: random.range(0.8, 1.3), color: random.pick(colors) });
  }
};
const plushArch = (color: string): Build => (hall) => {
  hall.put("plushArch", 0, 0, 0, { color, lean: hall.random.range(-0.015, 0.015) });
  putNumber(hall, 2.86, [CREAM, YELLOW, PINK], -0.36);
};

// ---- Cardboard ----

const PANELS = ["panel", "panel", "panelStar", "panelHoles", "panelTorn"] as const satisfies readonly PartId[];
const PANEL_LENGTH = HALL_LENGTH / 3;
const SHIPPING = ["up", "fragile", "leverage", "trust", "shake", "vibes", "batteries"] as const satisfies readonly Decal[];
const cardboard = (color: string, outside: string): Build => (hall) => {
  const { random } = hall;
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 3; i++) {
      const into = (i + 0.5) * PANEL_LENGTH;
      const hole = hall.holes.find((bay) => bay.side === side && Math.abs(bayZ(bay.bay) - into) <= PANEL_LENGTH / 2);
      const part = hole ? "panelDoor" : random.pick(PANELS);
      hall.put(part, side * (hall.wall + 0.06), random.range(-0.02, 0.02), into, { turn: (side * Math.PI) / 2 + random.range(-0.012, 0.012), lean: random.range(-0.008, 0.008), color: hall.shade(color, 0.05) });
      if (part === "panelStar" || part === "panelHoles") hall.put("window", side * (hall.wall + 0.55), 2.8, into, { turn: (-side * Math.PI) / 2, size: [3, 1.5, 1], color: new THREE.Color(outside).multiplyScalar(1.6) });
      if (part === "panelStar") hall.put("sunbeam", side * (hall.wall - 0.02), 2.75, into, { lean: side * 2.2, size: [0.7, 4.2, 0.7], color: "#ffd9a0" });
      if (hole) hall.put("doorFlap", side * (hall.wall - 0.02), 0.03, into + 0.95, { turn: side > 0 ? Math.PI + 0.4 : -0.4, color: hall.shade(color, 0.05) });
      else if (random.chance(0.7)) hall.stickOnWall(random.pick(SHIPPING), side, random.range(2.3, 3.1), into + random.range(-1, 1), random.range(0.45, 0.8), { lean: random.range(-0.12, 0.12), layer: 4 });
      if (random.chance(0.75)) hall.stickOnWall("tape", side, random.range(1.4, 3.4), i * PANEL_LENGTH, 0.32, { lean: random.range(-0.3, 0.3), layer: 4 });
    }
  }
};
const lids = (color: string): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < 3; i++) {
    const into = (i + 0.5) * PANEL_LENGTH;
    if (i === 0 || !random.chance(0.25 + hall.damage * 0.3)) {
      hall.put("lid", 0, 4.06 + random.range(-0.02, 0.02), into, { lean: random.range(-0.012, 0.012), color: hall.shade(color, 0.05) });
      continue;
    }
    // Left open. It was stuffy.
    for (const side of [-1, 1]) hall.put("flap", side * 3.3, 4.05, into, { turn: side > 0 ? 0 : Math.PI, lean: random.range(-0.8, -0.35), color: hall.shade(color, 0.05) });
    hall.put("window", 0, 6, into, { tilt: Math.PI / 2, size: [8, 4.3, 1], color: new THREE.Color("#ffcf96").multiplyScalar(0.5) });
  }
};
const makeBelieveBank: Build = (hall) => {
  const bay = hall.takeBay(1);
  if (!bay) return;
  hall.flat.push(bay);
  const into = bayZ(bay.bay);
  const turn = (-bay.side * Math.PI) / 2;
  hall.put("bigParcel", bay.side * 2.78, 0, into, { turn, size: [2, 2.7, 0.9] });
  hall.stick("front", bay.side * 2.43, 0.97, into, 1.6, { turn });
  hall.stick("safu", bay.side * 2.43, 2.15, into, 0.6, { turn, lean: 0.07 });
};

// ---- Curtains and paper ----

const curtains = (colors: readonly string[]): Build => (hall) => {
  const { random } = hall;
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 10; i++) {
      const into = 0.65 + i * 1.3;
      const isTied = hall.holes.some((hole) => hole.side === side && Math.abs(bayZ(hole.bay) - into) < 0.9);
      hall.put(isTied ? "tiedCurtain" : "curtain", side * (hall.wall + 0.14), 0.02, into, { turn: (-side * Math.PI) / 2, size: [1.04, 4.25 + random.range(-0.05, 0.1), 1.2], color: hall.shade(random.pick(colors), 0.05) });
    }
    hall.put("pole", side * hall.wall, 4.2, 0, { color: YELLOW });
  }
};
const mix = (from: string, to: string, t: number) => new THREE.Color(from).lerp(new THREE.Color(to), t);
const cutouts = (near: string, far: string): Build => (hall) => {
  const { random, site } = hall;
  for (let i = 0; i < 9; i++) {
    const t = (Math.sin(site.along * Math.PI * 5 + i * 0.45) + 1) / 2;
    const size = i % 2 ? 1 : 1.05;
    hall.put((["paper0", "paper1", "paper2", "paper3"] as const)[(i + site.index) % 4]!, random.range(-0.06, 0.06), random.range(-0.05, 0.05), 0.7 + i * 1.42, { lean: random.range(-0.02, 0.02), tilt: random.range(-0.012, 0.012) * (1 + hall.damage * 3), size: [size, size, 1], color: hall.shade(mix(near, far, t), 0.05) });
  }
  for (let i = 0; i < 4; i++) hall.put("cloud", random.range(-1.8, 1.8), random.range(2.9, 3.3), random.range(1, 12), { size: random.range(0.35, 0.6), turn: random.range(-0.4, 0.4), color: "#fdf3e0" });
};
const snowdrifts = (count: number): Build => (hall) => {
  const { random } = hall;
  for (let i = 0; i < count; i++) hall.put("drift", random.pick([-1, 1]) * random.range(2.2, 3.1), -0.02, random.range(0.3, 12.7), { size: random.range(0.6, 1.3), turn: random.range(0, 6), color: "#eef3ff" });
  for (let i = 0; i < 6; i++) hall.put("paperBall", random.pick([-1, 1]) * random.range(1.15, 2.4), 0.12, random.range(0.5, 12.5), { size: random.range(0.35, 0.9), turn: random.range(0, 6), color: "#f4f7ff" });
};

// ---- The places ----

export interface Style {
  build: Build;
  lamp: string;
  /** The lamp's, in candela. */
  brightness: number;
  /** One bulb of the strings, in candela, before and after somebody lights the hall. */
  strings: { colors: readonly string[]; waiting: number; lit: number };
  /** How far from the middle the face of the wall is. */
  wall: number;
  /** 0 to 1. */
  damage: number;
  /** How far the entrance stands out from where the hall starts, in metres. */
  entranceDepth: number;
  /** Which side of the entrance the date is on. A set piece may need the other. */
  dateSide: -1 | 1;
  things: Things;
  /** Left free on both sides for a set piece. */
  clearBays: readonly number[];
  /** What light looks like after the walls and the floor have had it. */
  bounce: { walls: string; floor: string };
}
interface Place extends Pick<Style, "lamp" | "brightness" | "strings" | "damage" | "bounce">, Partial<Pick<Style, "wall" | "entranceDepth" | "dateSide" | "things" | "clearBays">> {
  floor: readonly Build[];
  track: Build;
  /** What has happened here. It comes before the walls, because some of it goes through them. */
  events: Build;
  shelves: Shelving;
  walls: Build;
  roof?: Build;
  entrance: Build;
  dressing: readonly Build[];
  lampshade: string;
}
function place({ floor, track, events, shelves, walls, roof, entrance, dressing, lampshade, ...rest }: Place): Style {
  return {
    wall: 3.13,
    entranceDepth: 0.32,
    dateSide: -1,
    things: {},
    clearBays: [],
    ...rest,
    build: (hall) => {
      const { open } = hall.site;
      for (const lay of floor) lay(hall);
      track(hall);
      if (!open) events(hall);
      shelve(open ? { ...shelves, spare: 0 } : shelves)(hall);
      if (!open) {
        for (const dress of dressing) dress(hall);
        walls(hall);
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
    lamp: "#ffb067",
    brightness: 22,
    damage: 0.22,
    bounce: { walls: "#dcb98c", floor: "#a3b795" },
    strings: { colors: WARM_LIGHTS, waiting: 0.1, lit: 0.55 },
    floor: [layFloor("floor"), layFloor("rug", "#9cc3ae", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: happens(crossing(DUSK), doorway("eyes"), doorway(DUSK), rulerBridge, bookRamp, spill, flags, dominoes),
    shelves: { colors: SHELF_PAINT, spare: 0.12, full: 0.5, junk: TOY_JUNK },
    walls: blockWalls({ color: anyOf([WOOD, WOOD, WOOD, WOOD, "#d9b283", CREAM, YELLOW, TEAL, RED]), letters: 0.4, cornice: WOOD, behind: "daylight" }),
    roof: blanket(["quilt", "quilt", "mintBlanket"], PENCILS),
    entrance: woodenArch([TEAL, YELLOW, RED, BLUE]),
    dressing: [pictures(0.5), mending, litter(9)],
    lampshade: RED,
  }),
  /** Where grown-ups go to disagree. It has columns, because it is serious. */
  courthouse: place({
    lamp: "#ffbd80",
    brightness: 22,
    damage: 0.35,
    bounce: { walls: "#d9c9ac", floor: "#9c4a40" },
    strings: { colors: WARM_LIGHTS, waiting: 0.09, lit: 0.5 },
    floor: [layFloor("floor"), layFloor("rug", "#a83a3a", 0.02)],
    track: woodenTrack(CREAM),
    events: happens(crossing("eyes"), collapse("clothCorner", DUSK), doorway(DUSK), dominoes, bookRamp, rulerBridge, spill),
    shelves: { colors: [CREAM, NAVY], spare: 0.3, full: 0.7, junk: ["smallBook", "smallBook", "smallBook", "box", "domino"] },
    walls: blockWalls({ color: (hall, row) => (row === 0 || row === 5 ? NAVY : hall.random.chance(0.12) ? "#6f8fc0" : CREAM), letters: 0.1, cornice: RED }),
    entranceDepth: 0.44,
    roof: blanket(["plainSheet"], [RED, NAVY], ["#4d6fa0", "#e9d9b5"]),
    entrance: (hall) => {
      const color = hall.shade(CREAM, 0.03);
      for (const x of [-2.75, -1.98, 1.98, 2.75]) hall.put("column", x, 0, 0, { color, lean: hall.random.range(-0.015, 0.015) * (1 + hall.damage * 2) });
      hall.put("lintel", 0, 3, 0, { color: RED });
      putNumber(hall, 3.21, [CREAM, WOOD]);
      if (hall.site.index % 4 === 0) hall.put("pediment", 0, 3.24, 0.5, { size: [1, 1.1, 0.5], color: NAVY });
    },
    dressing: [pictures(0.4, ["bank", "robot", "family", "monster", "tally"]), mending, litter(8, ["domino", "domino", "coin", "crumb", "looseCube", "paperBall", "shortPencil"])],
    lampshade: NAVY,
  }),
  /** Knitted, by somebody who couldn't stop. */
  wool: place({
    lamp: "#ffb877",
    brightness: 23,
    damage: 0.3,
    wall: 3.24,
    bounce: { walls: "#dcae8a", floor: "#84a86c" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.61 },
    floor: [layFloor("feltFloor", "#8dba76")],
    track: woolTrack(RED, "#b98a5e"),
    events: happens(spill, dominoes, flags),
    shelves: { colors: [ORANGE, PINK, YELLOW], spare: 0.25, full: 0.7, junk: ["woolBall", "woolBall", "woolBall", "button", "box"] },
    walls: knitted(["#e8836b", "#f3d9b0", "#6fa8a0", "#f3d9b0", "#f0b45a", "#f3d9b0"], 0.25),
    roof: pompoms(["#e8836b", "#f0b45a", "#6fa8a0", PINK, CREAM], 7),
    entrance: plushArch("#f0a04b"),
    dressing: [litter(13, ["woolBall", "woolBall", "woolBall", "button", "button", "fluff", "marble"])],
    lampshade: "#6fa8a0",
  }),
  /** The boxes the toys came in, and a tablecloth over them. Everything is for sale. */
  market: place({
    lamp: "#ffb36b",
    brightness: 21,
    damage: 0.4,
    wall: 3.2,
    bounce: { walls: "#b98e60", floor: "#b56a50" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.61 },
    things: { token: [...FOOD, COINS], eth: FOOD },
    floor: [layFloor("floor"), layFloor("runner", "#fff", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: happens(doorway(DUSK), crossing(DUSK), spill, bookRamp, flags, rulerBridge),
    shelves: { colors: [RED, GREEN], spare: 0.45, full: 0.9, junk: [...PARCELS, "coin", "marble"] },
    walls: cardboard("#fff", "#ffc98a"),
    roof: blanket(["awning"], [RED, WOOD]),
    entranceDepth: 0.6,
    entrance: bookPortal([RED, TEAL, NAVY, GREEN, "#c9803a", "#8c4a6b"]),
    dressing: [pictures(0.35, ["price", "sale", "sold", "arrow"], 0.6), mending, litter(12, ["crumb", "crumb", "crumb", "coin", "coin", "paperBall", "button", "marble"])],
    lampshade: GREEN,
  }),
  /** Velvet, gold frames, and pictures you could also just look at. */
  theatre: place({
    lamp: "#ffc890",
    brightness: 25,
    damage: 0.15,
    wall: 3.02,
    bounce: { walls: "#8f2a3c", floor: "#7a3a38" },
    strings: { colors: ["#ffd592", "#ffc56e"], waiting: 0.12, lit: 0.55 },
    floor: [layFloor("floor"), layFloor("rug", "#7a2438", 0.02)],
    track: woodenTrack("#e2b86a"),
    events: happens(doorway("#ffd592"), doorway("eyes"), flags, dominoes),
    shelves: { colors: ["#d9a441"], spare: 0, full: 0.4, junk: TOY_JUNK },
    walls: curtains(["#ae2a45", "#a02440"]),
    roof: blanket(["plainSheet"], [YELLOW], ["#5b2a52"]),
    entrance: woodenArch(["#d9a441"], [CREAM, "#ae2a45"]),
    dressing: [litter(6, ["coin", "coin", "crumb", "button", "paperBall"])],
    lampshade: "#d9a441",
  }),
  /** Towers that were level on Monday. */
  towers: place({
    lamp: "#ffb067",
    brightness: 19,
    damage: 0.5,
    bounce: { walls: "#cbbda4", floor: "#8f9f94" },
    strings: { colors: WARM_LIGHTS, waiting: 0.07, lit: 0.44 },
    things: { token: [COINS, SUITCASE] },
    floor: [layFloor("floor"), layFloor("rug", (hall) => mix("#9cc3ae", "#8a8f98", hall.site.along), 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: happens(collapse("quiltCorner", "eyes"), collapse("mintCorner", "#8fa6d0"), doorway("eyes"), spill, dominoes),
    shelves: { colors: [CREAM, BLUE], spare: 0.3, full: 0.6, junk: [...TOY_JUNK, "coin", "coin"] },
    walls: blockWalls({ color: anyOf([CREAM, "#e6d3ae", "#8fb6d6", CREAM, PINK]), letters: 0.2, cornice: "#8fb6d6", leaning: (hall) => 0.08 + hall.site.along * 0.62 }),
    roof: blanket(["quilt", "mintBlanket"], [BLUE, CREAM]),
    entrance: woodenArch([BLUE, CREAM], [CREAM, PINK]),
    dressing: [pictures(0.45, ["down", "chart", "family", "moon", "down"]), litter(12, ["coin", "coin", "looseCube", "crumb", "fluff", "marble"])],
    lampshade: BLUE,
  }),
  /** A snow fort, for machines that run hot. */
  winter: place({
    lamp: "#ff8f6b",
    brightness: 21,
    damage: 0.35,
    wall: 3.24,
    clearBays: [1, 3],
    bounce: { walls: "#7a82ae", floor: "#c6cfde" },
    strings: { colors: ["#cfe0ff", "#ffffff", "#ffb45e", "#a9c8ff"], waiting: 0.11, lit: 0.55 },
    floor: [layFloor("feltFloor", "#cfd8e6")],
    track: woodenTrack("#dfe6f2", "#b9c8e0"),
    events: happens(flags, dominoes),
    shelves: { colors: [CREAM, "#7f86b8"], spare: 0.3, full: 0.6, junk: ["woolBall", "box", "parcel", "marble"] },
    walls: knitted(["#5d6699", "#7f86b8", "#5d6699", "#cfd8e6"], 0.2),
    roof: pompoms(["#f4f7ff", "#cfd8e6"], 12),
    entrance: plushArch("#eef2fb"),
    dressing: [snowdrifts(11), litter(4, ["button", "marble", "crayon"])],
    lampshade: RED,
  }),
  /** A shop made of boxes. There is nothing in the boxes. */
  makeBelieve: place({
    lamp: "#ffe0b8",
    brightness: 20,
    damage: 0.55,
    wall: 3.2,
    dateSide: 1,
    bounce: { walls: "#a99b88", floor: "#7f8390" },
    strings: { colors: WARM_LIGHTS, waiting: 0.03, lit: 0.39 },
    floor: [layFloor("floor", "#d8d2c8"), layFloor("rug", "#6f7f9c", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: (hall) => {
      if (hall.site.index % 2) makeBelieveBank(hall);
      happens(doorway("eyes"), spill, collapse("clothCorner", "eyes"))(hall);
    },
    shelves: { colors: ["#8d9bb5", CREAM], spare: 0.6, full: 0.12, junk: ["parcel", "coin", "fluff"] },
    walls: cardboard("#dfe3ea", "#c8d6f0"),
    roof: lids("#dfe3ea"),
    entrance: woodenArch(["#8d9bb5", "#b9c2d3"], [CREAM]),
    dressing: [pictures(0.5, ["shut", "tally", "wetPaint", "down"], 0.8), mending, litter(12, ["paperBall", "paperBall", "crumb", "fluff", "coin"])],
    lampshade: "#8d9bb5",
  }),
  /** Marble, or paint that says it is. Closed. */
  bank: place({
    lamp: "#cfe0ff",
    brightness: 20,
    damage: 0.2,
    clearBays: [2],
    bounce: { walls: "#c2bcae", floor: "#46695f" },
    strings: { colors: ["#cfe0ff", "#ffd592"], waiting: 0.07, lit: 0.44 },
    floor: [layFloor("floor"), layFloor("rug", "#2f5a55", 0.02)],
    track: woodenTrack(CREAM),
    events: happens(doorway("eyes"), bookRamp, dominoes, spill),
    shelves: { colors: [NAVY, "#d9a441"], spare: 0.35, full: 0.7, junk: ["box", "smallBook", "coin", "coin", "parcel"] },
    walls: blockWalls({ color: (_, row, column) => (row < 2 ? NAVY : (row + column) % 5 === 0 ? "#a9bcd8" : CREAM), letters: 0.06, cornice: "#d9a441" }),
    roof: blanket(["tartanBlanket", "plainSheet"], [NAVY, "#d9a441"], ["#fff", "#2f5a55"]),
    entranceDepth: 0.6,
    entrance: bookPortal([NAVY, "#2f5a55", "#7a2438", "#5a4a7a"]),
    dressing: [pictures(0.5, ["bank", "shut", "chart", "tally"], 0.85), litter(7, ["coin", "coin", "shortPencil", "paperBall", "button"])],
    lampshade: "#2f5a55",
  }),
  /** Paper hills, one behind another, and a night light. Good for secrets. */
  cutouts: place({
    lamp: "#a9b8ff",
    brightness: 19,
    damage: 0.25,
    wall: 2.9,
    bounce: { walls: "#7a5a90", floor: "#5a4a74" },
    strings: { colors: ["#ffd592", "#ffc56e", "#cfe0ff"], waiting: 0.12, lit: 0.55 },
    floor: [layFloor("paperFloor", (hall) => mix("#39406e", "#7a4a78", hall.site.along))],
    track: woodenTrack("#e9dcc0"),
    events: happens(flags, spill, dominoes),
    shelves: { colors: ["#e0708a", "#f3d9b0"], spare: 0.1, full: 0.4, junk: ["box", "smallBook", "marble"] },
    entranceDepth: 0.05,
    walls: cutouts("#3f4a8a", "#e0708a"),
    entrance: (hall) => {
      hall.put("paper1", 0, 0, 0, { color: "#f0c987", size: [1.02, 1, 2] });
      putNumber(hall, 3.7, [CREAM, "#f0c987"], -0.3);
    },
    dressing: [litter(8, ["paperBall", "paperBall", "crayon", "crayon", "button"])],
    lampshade: "#e0708a",
  }),
  /** As far as anybody has got. The tools are still out. */
  unfinished: place({
    lamp: "#ffb067",
    brightness: 21,
    damage: 0.45,
    bounce: { walls: "#c09a72", floor: "#b08658" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.12, lit: 0.55 },
    floor: [layFloor("floor")],
    track: woodenTrack(WOOD),
    events: happens(rulerBridge, bookRamp, spill, crossing(DUSK), flags, doorway("eyes")),
    shelves: { colors: [WOOD, ORANGE], spare: 0.15, full: 0.6, junk: [...PARCELS, "crayon", "crayon"] },
    walls: blockWalls({ color: anyOf([...PAINTBOX, WOOD, WOOD, WOOD]), letters: 0.4, cornice: ORANGE, behind: "daylight", rows: (hall, side, into) => 5.6 - hall.site.along * 2 + Math.sin(into * 0.9 + side * 2 + hall.site.index * 1.7) * 1.3 }),
    roof: (hall) => {
      hall.layBeams(ROOF, PENCILS);
      const cover = ([null, "denimSheet", "quilt"] as const)[hall.site.index % 3];
      if (cover) hall.put(cover, 0, ROOF, 0);
    },
    entrance: woodenArch([ORANGE, GREEN, WOOD]),
    dressing: [pictures(0.35, ["wetPaint", "robot", "arrow", "sun", "tally"], 0.85), litter(18, ["looseCube", "looseCube", "looseCube", "crayon", "crayon", "shortPencil", "crumb", "button"])],
    lampshade: YELLOW,
  }),
  /** Every light in the house is on, because of the noise. */
  lightsOn: place({
    lamp: "#ffc48c",
    brightness: 20,
    damage: 0.7,
    bounce: { walls: "#6b6a98", floor: "#5f5f7c" },
    strings: { colors: ["#ff8f6b", "#ffb45e", "#ffd592"], waiting: 0.07, lit: 0.66 },
    floor: [layFloor("floor"), layFloor("rug", "#4a4f7a", 0.02)],
    track: woodenTrack("#d8c3a0"),
    events: happens(collapse("quiltCorner", "eyes"), collapse("clothCorner", "eyes"), doorway("eyes"), crossing("eyes"), spill),
    shelves: { colors: [RED, "#4a4f7a"], spare: 0.3, full: 0.6, junk: [...TOY_JUNK, "coin"] },
    walls: blockWalls({ color: anyOf(["#5a6296", "#6d6fa8", "#4a4f7a", "#8a6fa0", "#c96a5a"]), letters: 0.2, cornice: RED }),
    roof: blanket(["denimSheet", "tartanBlanket"], [RED, "#4a4f7a"]),
    entrance: woodenArch([RED]),
    dressing: [pictures(0.5, ["monster", "monster", "wetPaint", "family", "tally"]), mending, litter(14, ["key", "key", "looseCube", "crumb", "fluff", "marble"])],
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
    events: happens(doorway(DUSK), crossing(DUSK), rulerBridge, bookRamp, spill, dominoes, flags),
    shelves: { colors: SHELF_PAINT, spare: 0.3, full: 0.7, junk: [...TOY_JUNK, "parcel"] },
    walls: cardboard("#fff1dc", "#ffc98a"),
    roof: blanket(["denimSheet", "mintBlanket", "denimSheet"], PENCILS),
    entrance: woodenArch([ORANGE, TEAL, PINK]),
    dressing: [pictures(0.6), mending, litter(12)],
    lampshade: YELLOW,
  }),
  /** Somebody has opened the curtains. */
  morning: place({
    lamp: "#ffd9a8",
    brightness: 24,
    damage: 0.12,
    bounce: { walls: "#e6cfae", floor: "#d9b48c" },
    strings: { colors: PARTY_LIGHTS, waiting: 0.15, lit: 0.61 },
    floor: [layFloor("floor"), layFloor("rug", "#f0c9a0", 0.02)],
    track: woodenTrack(CREAM, WOOD),
    events: happens(doorway("#ffe6b8"), crossing("#ffe6b8"), rulerBridge, flags, bookRamp),
    shelves: { colors: [PINK, YELLOW, "#9fd0c0"], spare: 0.2, full: 0.6, junk: TOY_JUNK },
    walls: blockWalls({ color: anyOf(["#f7dcae", "#f5b8b0", "#a9d6c4", "#a9cbe8", CREAM, "#f7cf7a"]), letters: 0.3, cornice: "#f5b8b0", behind: "daylight" }),
    roof: blanket(["quilt", "awning"], PENCILS),
    entrance: woodenArch([YELLOW, PINK, "#7fc4ae"]),
    dressing: [pictures(0.7, ["sun", "family", "eth", "whale", "moon"]), litter(7)],
    lampshade: YELLOW,
  }),
};
