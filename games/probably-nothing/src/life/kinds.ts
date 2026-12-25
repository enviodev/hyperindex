// Who works on the railway: small wooden toys, each with one job and one thing as big as itself that says which.

export type Kind = "porter" | "sweeper" | "lamplighter" | "mender" | "queuer" | "stallholder" | "postie" | "stoker" | "chaser" | "sitter" | "rat" | "elephant";
export type PropId = "parcel" | "case" | "broom" | "pole" | "ladder" | "bulb" | "lemon" | "yam" | "envelope" | "satchel" | "shovel" | "blanket" | "mug" | "lamp" | "paper" | "frame" | "tin" | "key" | "coin" | "bond";
export type HatId = "cap" | "hardHat" | "nightcap" | "bowler";

/** Metres from the middle of the line: `near` fits under every entrance, `wall` is for standing. */
export const LANES = { near: 1.42, wall: 1.92 } as const;
/** A door is a hole in the wall. */
export type Lane = keyof typeof LANES | "door";
export interface Place {
  /** 1 is the side the toy belongs to, and -1 the one across the line. */
  side: -1 | 1;
  lane: Lane;
  /** Metres further along the line than its own place. */
  into: number;
}
/** Metres a second. */
export const PACES = { stroll: 0.7, trot: 1.6, run: 3.2 } as const;
export type Pace = keyof typeof PACES;

/** What a toy does while it stands somewhere. */
export type Work =
  | "stand" | "argue" | "wave" | "sit" | "sleep"
  /** With the thing it holds. */
  | "sweep" | "reach" | "shovel" | "show" | "hug" | "hide" | "gnaw"
  /** What happens to it when a train comes by. */
  | "cling" | "fan" | "tip" | "dismay" | "catch";
/** `ahead` is the way the wagon goes, and `back` is towards whoever drives it. */
export type Facing = "ahead" | "back" | "track" | "wall";
export type Beat =
  | { do: "walk"; to: Place; pace: Pace }
  /** Over the line to the other side. It waits until there is time to. */
  | { do: "cross" }
  /** Null puts it down. */
  | { do: "carry"; prop: PropId | null }
  | { do: "work"; as: Work; seconds: number; facing?: Facing }
  /** `near`: the wagon is as close as a story should start. `lit`: the lamp is on it. */
  | { do: "wait"; until: "served" | "passed" | "near" | "lit"; as?: Work; facing?: Facing }
  /** Runs a hall ahead of the wagon, as far as this many metres. */
  | { do: "lead"; metres: number }
  /** Not seen again. */
  | { do: "leave" };

export interface KindData {
  body: "peg" | "rat" | "elephant";
  /** Metres. */
  height: number;
  colors: readonly string[];
  hats: readonly HatId[];
  /** What it has to begin with. */
  prop: PropId | null;
  loop: readonly Beat[];
  /** What it does instead while the wagon goes by. */
  onPass: Work | null;
  fearsLamp?: true;
}

const at = (into: number, lane: Lane = "wall"): Place => ({ side: 1, lane, into });
export const walk = (into: number, pace: Pace = "trot", lane: Lane = "wall"): Beat => ({ do: "walk", to: at(into, lane), pace });
export const work = (as: Work, seconds: number, facing?: Facing): Beat => ({ do: "work", as, seconds, ...(facing && { facing }) });
export const carry = (prop: PropId | null): Beat => ({ do: "carry", prop });
/** For somebody who only stays where it is. */
const HOURS = 3600;
export const staying = (as: Work, facing?: Facing): readonly Beat[] => [work(as, HOURS, facing)];

const RED = "#d2452f";
const ORANGE = "#e27a34";
const YELLOW = "#efb52f";
const GREEN = "#57995a";
const TEAL = "#2f8a8c";
const BLUE = "#4a82bd";
const NAVY = "#3b5a94";
const PINK = "#e79aa2";
const CREAM = "#f3e2bf";

/** How far porters carry things, from one heap to the other. */
export const PORTERAGE = 4.6;

export const KINDS: Record<Kind, KindData> = {
  porter: { body: "peg", height: 1.08, colors: [BLUE, TEAL], hats: ["cap"], prop: "parcel", loop: [carry("parcel"), work("show", 0.5, "ahead"), walk(PORTERAGE), carry(null), work("stand", 0.6, "wall"), walk(0)], onPass: "hug" },
  sweeper: { body: "peg", height: 1.02, colors: [GREEN], hats: [], prop: "broom", loop: [work("sweep", 3.4, "track"), work("stand", 0.7, "track")], onPass: "dismay" },
  lamplighter: { body: "peg", height: 1.06, colors: [NAVY], hats: ["cap"], prop: "pole", loop: [work("reach", 1.6, "wall"), work("stand", 0.8, "ahead")], onPass: null },
  mender: { body: "peg", height: 1, colors: [ORANGE], hats: ["hardHat"], prop: "bulb", loop: [work("reach", 2.6, "wall"), work("show", 1, "track")], onPass: "cling" },
  queuer: { body: "peg", height: 1, colors: [RED, YELLOW, PINK, TEAL, CREAM, GREEN, BLUE, ORANGE], hats: [], prop: null, loop: staying("stand", "ahead"), onPass: null },
  stallholder: { body: "peg", height: 1.1, colors: [YELLOW, CREAM], hats: ["cap"], prop: "lemon", loop: [carry("lemon"), work("show", 1.6, "track"), work("stand", 0.4, "track"), carry("yam"), work("show", 1.6, "track"), work("stand", 0.4, "track")], onPass: "hide" },
  postie: { body: "peg", height: 1.06, colors: [RED], hats: ["cap"], prop: "envelope", loop: [work("show", 0.8, "track"), walk(3.2), work("reach", 0.6, "wall"), carry(null), work("stand", 0.5, "wall"), carry("envelope")], onPass: "tip" },
  stoker: { body: "peg", height: 1.06, colors: [NAVY, RED], hats: ["cap"], prop: "shovel", loop: [work("shovel", 6.4, "wall"), work("stand", 0.8, "track")], onPass: "fan" },
  chaser: { body: "peg", height: 0.96, colors: [PINK, YELLOW], hats: [], prop: null, loop: [{ do: "wait", until: "near", as: "stand", facing: "ahead" }, walk(26, "run", "near")], onPass: null },
  sitter: { body: "peg", height: 1, colors: [PINK, BLUE, CREAM, GREEN], hats: [], prop: null, loop: staying("sit", "track"), onPass: null },
  rat: { body: "rat", height: 0.32, colors: ["#ffffff"], hats: [], prop: null, loop: [walk(5, "stroll", "near"), work("gnaw", 1.4, "track"), walk(0, "stroll", "near"), work("gnaw", 1, "track")], onPass: null, fearsLamp: true },
  elephant: { body: "elephant", height: 1.15, colors: ["#ffffff"], hats: [], prop: null, loop: [walk(9, "stroll", "wall")], onPass: null },
};
