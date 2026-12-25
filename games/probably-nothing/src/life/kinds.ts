// Small wooden toys, each with one job and one thing as big as itself that says which.

export type Kind = "queuer" | "stallholder" | "postie" | "rig" | "elephant";
export type PropId = "parcel" | "case" | "broom" | "pole" | "ladder" | "bulb" | "lemon" | "yam" | "envelope" | "satchel" | "shovel" | "blanket" | "mug" | "lamp" | "paper" | "frame" | "tin" | "key" | "coin" | "bond";
export type HatId = "cap" | "hardHat" | "nightcap" | "bowler";

/** Metres from the middle of the line: `near` fits under every entrance, `wall` is for standing. */
export const LANES = { near: 1.42, wall: 1.92 } as const;
/** A door is a hole in the wall. */
export type Lane = keyof typeof LANES | "door";
/** Metres a second. */
export const PACES = { stroll: 0.7, trot: 1.6, run: 3.2 } as const;
export type Pace = keyof typeof PACES;

/** What a toy does while it stands somewhere. */
export type Work = "stand" | "argue" | "wave" | "sit" | "reach" | "show"
  /** What happens to it when a train comes by. */
  | "hide" | "tip";
/** `ahead` is the way the wagon goes, and `back` is towards whoever drives it. */
export type Facing = "ahead" | "back" | "track" | "wall";
export type Beat =
  /** `into`: metres further along the line than its own place. */
  | { do: "walk"; into: number; pace: Pace; lane: Lane }
  /** Null puts it down. */
  | { do: "carry"; prop: PropId | null }
  | { do: "work"; as: Work; seconds: number; facing?: Facing }
  /** Until somebody is served. */
  | { do: "wait" }
  /** Not seen again. */
  | { do: "leave" };

export interface KindData {
  body: "peg" | "elephant";
  /** Metres. */
  height: number;
  colors: readonly string[];
  hats: readonly HatId[];
  /** What it has to begin with. */
  prop: PropId | null;
  loop: readonly Beat[];
  /** What it does instead while the wagon goes by. */
  onPass: Work | null;
}

export const walk = (into: number, pace: Pace = "trot", lane: Lane = "wall"): Beat => ({ do: "walk", into, pace, lane });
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
const PINK = "#e79aa2";
const CREAM = "#f3e2bf";

export const KINDS: Record<Kind, KindData> = {
  rig: { body: "peg", height: 1, colors: [ORANGE], hats: ["hardHat"], prop: null, loop: staying("stand", "track"), onPass: null },
  queuer: { body: "peg", height: 1, colors: [RED, YELLOW, PINK, TEAL, CREAM, GREEN, BLUE, ORANGE], hats: [], prop: null, loop: staying("stand", "ahead"), onPass: null },
  stallholder: { body: "peg", height: 1.1, colors: [YELLOW, CREAM], hats: ["cap"], prop: "lemon", loop: [carry("lemon"), work("show", 1.6, "track"), work("stand", 0.4, "track"), carry("yam"), work("show", 1.6, "track"), work("stand", 0.4, "track")], onPass: "hide" },
  postie: { body: "peg", height: 1.06, colors: [RED], hats: ["cap"], prop: "envelope", loop: [work("show", 0.8, "track"), walk(3.2), work("reach", 0.6, "wall"), carry(null), work("stand", 0.5, "wall"), carry("envelope")], onPass: "tip" },
  elephant: { body: "elephant", height: 1.15, colors: ["#ffffff"], hats: [], prop: null, loop: [walk(9, "stroll", "wall")], onPass: null },
};
