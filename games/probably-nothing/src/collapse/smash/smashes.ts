import type { Gap } from "../../world/daylight.ts";
import type { Piece } from "../../world/tunnel.ts";
import type { CardId } from "../cards.ts";

// Who breaks the railway, and how: one entry an ending, and only data. `Smash` plays it.
// All seconds are those of the machine, counted from the second wrong go. All metres are from the
// middle of the line at the wagon: x to the right, y up from the rails, z ahead. So z is the other
// way round than in the scene.

/** What can come, and how each may be held. The first pose is how it is made. */
export interface Poses {
  leg: "stands" | "hangs" | "squashed" | "toeOut" | "toeCurled";
  hand: HandPose;
  /** The left one, for whatever takes two. */
  otherHand: HandPose;
  finger: "straight" | "bent";
  /** Nothing in it moves, because nothing can. */
  pigeon: "stands";
  ball: "round";
  magnet: "hangs";
  scoop: "level" | "tipped";
  lid: "loose" | "taped";
}
export type HandPose = "flat" | "open" | "pinches" | "points" | "thumbUp";
export type GiantPart = keyof Poses;

/** Where a part's origin is. A part that isn't turned faces the wagon. */
export interface Place {
  x: number;
  y: number;
  z: number;
  /** Radians about the scene's own x, z and y, in that order, as `put` turns things. They may be more than one whole turn: a ball rolls. */
  tilt?: number;
  lean?: number;
  turn?: number;
}
/** Heavy: starts slowly, lands quickly. Quick: is off at once and settles. Drift: slow at both ends. */
export type Ease = "heavy" | "quick" | "drift";
export interface Move<Part extends GiantPart> {
  /** When it is there. It is on its way from the move before, and out of sight until the first. */
  at: number;
  to: Place;
  ease: Ease;
  /** How it is held once it is there. The same as before, if left out. */
  pose?: Poses[Part];
}

/** The way pieces go. "up" is along with whatever the first of `brings` carries: it has to be there by then. */
export type Way = "out" | "aside" | "away" | "together" | "up" | "bulge";
export interface Hit {
  at: number;
  from: readonly [x: number, y: number, z: number];
  how: Way;
  /** Metres a second. All at once, if left out. */
  spreads?: number;
  /** All of them, if left out. None, for a thud that only raises dust. */
  pieces?: ReadonlySet<Piece>;
  /** Metres from there. Whatever is further away stays where it is. */
  within?: number;
  /** Seconds that the pieces hang there, just after they have jumped. Whoever has hit them goes on. */
  stop?: number;
  slow?: { share: number; seconds: number };
  /** 0 to 1: how far the view goes down and back, once. */
  dip?: number;
  puffs?: number;
  /** A hole for the sun, and the seconds that it takes to open. Its z is from the wagon too. */
  hole?: { gap: Omit<Gap, "hall">; seconds: number };
}

/** Each is a sound of `GameAudio` by the same name. The first five are made for this. */
export type SoundId = "stomp" | "roll" | "tear" | "tape" | "humThroughWall" | "bell" | "boing" | "clunk" | "creak" | "meow" | "pop" | "ratchet" | "rattle" | "ring" | "scrape" | "squeak" | "thump" | "tock" | "toot";

export interface SmashEntry {
  /** Made before the ride starts, out of sight. */
  brings: readonly GiantPart[];
  /** When this takes over from the joke of the ending. */
  begins: number;
  /** Where the machine's seconds start for whoever has the card already. */
  beginsAgain: number;
  moves: { readonly [Part in GiantPart]?: readonly Move<Part>[] };
  hits: readonly Hit[];
  sounds: readonly { at: number; plays: SoundId; volume?: number; pitch?: number }[];
  /** What the driver turns to, from then on. */
  looks: readonly { at: number; to: readonly [x: number, y: number, z: number] }[];
  /** For whoever wants no motion: four moments of the same smash. */
  pictures: readonly [sign: number, arrival: number, after: number, last: number];
  over: number;
}

/** The tin keeps its own fall, and what stays up has a scene of its own. */
export type SmashId = Exclude<CardId, "tin" | "stayed-up">;
/** A thud somewhere, that only raises dust. */
const NOTHING: ReadonlySet<Piece> = new Set<Piece>();
const KNITTED_BLANKET: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole"]);

/** Where the leg comes down. The end of its big toe is nearly four metres nearer. */
const FOOT = { x: 0.3, z: 7.6 };
/** The foot is five metres long and hits the only bare bit of floor. It can't have seen anybody. */
const CATS: SmashEntry = {
  brings: ["leg"],
  begins: 3,
  beginsAgain: 3,
  moves: {
    leg: [
      { at: 4.3, to: { ...FOOT, y: 7.4 }, ease: "drift", pose: "hangs" },
      // Slowly through the blanket, and then all at once.
      { at: 5.08, to: { ...FOOT, y: 3.5, lean: 0.04 }, ease: "drift" },
      { at: 5.4, to: { ...FOOT, y: 0 }, ease: "heavy", pose: "stands" },
      { at: 5.5, to: { ...FOOT, y: 0 }, ease: "quick", pose: "squashed" },
      { at: 5.85, to: { ...FOOT, y: 0 }, ease: "drift", pose: "stands" },
      { at: 7.3, to: { ...FOOT, y: 0 }, ease: "drift" },
      { at: 7.75, to: { ...FOOT, y: 0 }, ease: "quick", pose: "toeOut" },
      { at: 8.15, to: { ...FOOT, y: 0 }, ease: "drift" },
      { at: 8.4, to: { ...FOOT, y: 0 }, ease: "drift", pose: "toeCurled" },
      { at: 8.7, to: { ...FOOT, y: 0 }, ease: "drift", pose: "toeOut" },
      { at: 8.95, to: { ...FOOT, y: 0.7, tilt: -0.05 }, ease: "heavy" },
      { at: 9.6, to: { ...FOOT, y: 4.4, tilt: -0.1 }, ease: "quick", pose: "hangs" },
      { at: 10, to: { ...FOOT, y: 7.6, tilt: -0.14 }, ease: "heavy" },
    ],
  },
  hits: [
    { at: 3.1, from: [0.9, 4, 6.5], how: "out", pieces: NOTHING, puffs: 5, dip: 0.2 },
    { at: 4.1, from: [-0.5, 4, 5], how: "out", pieces: NOTHING, puffs: 7, dip: 0.35 },
    { at: 5.4, from: [FOOT.x, 0, 6.3], how: "away", spreads: 17, stop: 0.2, dip: 1, puffs: 14, hole: { gap: { side: 0, x: 0.2, y: 4.35, z: 6.3, width: 8.5, height: 5.4 }, seconds: 0.7 } },
    { at: 8.72, from: [FOOT.x, 0, 8.2], how: "up", pieces: KNITTED_BLANKET, within: 3.2 },
  ],
  sounds: [
    { at: 3.1, plays: "stomp", volume: 0.2, pitch: 0.8 },
    { at: 3.25, plays: "rattle", volume: 0.2 },
    { at: 4.1, plays: "stomp", volume: 0.38, pitch: 0.85 },
    { at: 4.15, plays: "rattle", volume: 0.35 },
    { at: 4.75, plays: "creak", volume: 0.8, pitch: 0.8 },
    { at: 5.4, plays: "stomp" },
    { at: 5.72, plays: "rattle", volume: 1.2 },
    { at: 6.2, plays: "rattle", volume: 0.6, pitch: 0.8 },
    { at: 7.6, plays: "pop", volume: 0.8, pitch: 0.7 },
    { at: 8.05, plays: "meow", pitch: 1.2 },
    { at: 8.3, plays: "squeak", volume: 0.7, pitch: 0.6 },
    { at: 8.8, plays: "boing", volume: 0.8, pitch: 0.7 },
    { at: 9.5, plays: "meow", volume: 0.6, pitch: 1.4 },
  ],
  looks: [
    { at: 3, to: [0.2, 2.4, 7] },
    { at: 4.5, to: [0.3, 2.9, 7] },
    { at: 5.35, to: [0.4, 1.5, 6.5] },
    { at: 7.3, to: [0.5, 1, 4.5] },
    { at: 8.8, to: [0.4, 3.4, 6] },
  ],
  pictures: [4.25, 5.42, 7.9, 9.35],
  over: 10,
};

/** An ending without an entry still falls the way its machine makes it fall. */
export const SMASHES: Partial<Record<SmashId, SmashEntry>> = { cats: CATS };
