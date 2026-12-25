import type { Gap } from "../../world/daylight.ts";
import type { Piece } from "../../world/tunnel.ts";
import type { CardId } from "../cards.ts";
import { holdingLid, holdingPigeon, pointingAt, throughHole } from "./held.ts";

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
  /** Nothing in it moves, because nothing can. Things only happen to it. */
  pigeon: "stands" | "stamped" | "wearsCap";
  ball: "round";
  magnet: "hangs";
  scoop: "level" | "tippedABit" | "tippedHalf" | "tipped";
  lid: "loose" | "taped" | "holed";
  /** It has been through something, and is as sharp as before. */
  pencil: "whole";
  /** Rubbed once and then again, until it is so thin that a finger comes through. The last two are what becomes of the lamp. */
  paper: "whole" | "rubbed" | "thin" | "bulges" | "torn" | "plinks" | "empty";
  /** Ten skittles. From one to the other, each goes its whole way. */
  pins: "stand" | "struck";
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
/** Heavy: starts slowly, lands quickly. Quick: is off at once and settles. Drift: slow at both ends. Even: as the clock goes. */
export type Ease = "heavy" | "quick" | "drift" | "even";
export interface Move<Part extends GiantPart> {
  /** When it is there. It is on its way from the move before, and out of sight until the first. */
  at: number;
  to: Place;
  ease: Ease;
  /** How it is held once it is there. The same as before, if left out. */
  pose?: Poses[Part];
}

/** The way pieces go. "down": the floor opens like a trapdoor under all of them. "up" is along with whatever the first of `brings` carries: it has to be there by then. */
export type Way = "out" | "aside" | "away" | "together" | "up" | "bulge" | "down" | "whipped";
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

/** Each is a sound of `GameAudio` by the same name. The first six are made for this. */
export type SoundId = "stomp" | "roll" | "tear" | "tape" | "humThroughWall" | "beep" | "bell" | "boing" | "clunk" | "creak" | "meow" | "pop" | "ratchet" | "rattle" | "ring" | "scrape" | "squeak" | "thump" | "tock" | "toot";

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
  /** Metres from the rails down to the floor of the room, for whatever has further to fall. */
  above?: number;
  over: number;
}

/** The tin keeps its own fall, and what stays up has a scene of its own. */
export type SmashId = Exclude<CardId, "tin" | "stayed-up">;
/** A thud somewhere, that only raises dust. */
const NOTHING: ReadonlySet<Piece> = new Set<Piece>();
const KNITTED_BLANKET: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole"]);

/** Where the leg comes down. The end of its big toe is five metres nearer. */
const FOOT = { x: 0.2, z: 8.9 };
/** The foot is six metres long and hits the only bare bit of floor. It can't have seen anybody. */
const CATS: SmashEntry = {
  brings: ["leg"],
  begins: 3,
  beginsAgain: 3,
  moves: {
    leg: [
      { at: 4.3, to: { ...FOOT, y: 8.4 }, ease: "drift", pose: "hangs" },
      // Slowly through the blanket, and then all at once.
      { at: 5.08, to: { ...FOOT, y: 4.2, lean: 0.04 }, ease: "drift" },
      { at: 5.4, to: { ...FOOT, y: 0 }, ease: "heavy", pose: "stands" },
      { at: 5.5, to: { ...FOOT, y: 0 }, ease: "quick", pose: "squashed" },
      { at: 5.85, to: { ...FOOT, y: 0 }, ease: "drift", pose: "stands" },
      { at: 7.3, to: { ...FOOT, y: 0 }, ease: "drift" },
      { at: 7.75, to: { ...FOOT, y: 0 }, ease: "quick", pose: "toeOut" },
      { at: 8.15, to: { ...FOOT, y: 0 }, ease: "drift" },
      { at: 8.4, to: { ...FOOT, y: 0 }, ease: "drift", pose: "toeCurled" },
      { at: 8.7, to: { ...FOOT, y: 0 }, ease: "drift", pose: "toeOut" },
      { at: 8.95, to: { ...FOOT, y: 0.7, tilt: -0.05 }, ease: "heavy" },
      { at: 9.6, to: { ...FOOT, y: 5.4, tilt: -0.1 }, ease: "quick", pose: "hangs" },
      { at: 10, to: { ...FOOT, y: 8.2, tilt: -0.14 }, ease: "heavy" },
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
  pictures: [4.3, 5.75, 7.9, 9.5],
  over: 10,
};

/** The ball gets to the skittles. Nine of them fly, and one comes back and won't lie down before the alarm rings. */
export const STRIKE = { at: 6.2, stop: 0.22, slow: { share: 0.4, seconds: 0.55 }, wakes: 10.1, looks: 0.4, goesOver: 0.45, seconds: 4.85 } as const;
/** Where the ball comes down, and where the first skittle stands. */
const LANE = { ball: 5.7, pins: 9.8 };
const BALL = 1.25;
const BEFORE_THE_PINS = LANE.pins - BALL - 0.35;
/** Radians that a ball turns on its way away from the wagon. */
const rolled = (metres: number) => -metres / BALL;
/** The doors stand open, and what comes through them is a bowling ball. It looks back once, to say sorry for it. */
const SNOOZE: SmashEntry = {
  brings: ["ball", "pins"],
  // They stand there from the start, or they would come out of nowhere once the doors are open.
  begins: 0,
  beginsAgain: 1.4,
  moves: {
    pins: [
      { at: 0, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "stand" },
      { at: STRIKE.at, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "stand" },
      { at: STRIKE.at + STRIKE.seconds, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "struck" },
    ],
    ball: [
      { at: 2.85, to: { x: 0, y: 7.5, z: LANE.ball, tilt: 2.4 }, ease: "even" },
      { at: 3.3, to: { x: 0, y: BALL, z: LANE.ball, tilt: 2.1 }, ease: "heavy" },
      { at: 3.52, to: { x: 0, y: BALL + 0.42, z: LANE.ball, tilt: 1.8 }, ease: "quick" },
      { at: 3.72, to: { x: 0, y: BALL, z: LANE.ball, tilt: 1.6 }, ease: "heavy" },
      // It rolls round until it has a face, and then it has seen us.
      { at: 4.15, to: { x: 0, y: BALL, z: LANE.ball - 0.35, tilt: 0 }, ease: "drift" },
      { at: 4.75, to: { x: 0, y: BALL, z: LANE.ball - 0.35, tilt: 0 }, ease: "drift" },
      { at: STRIKE.at, to: { x: 0, y: BALL, z: BEFORE_THE_PINS, tilt: rolled(BEFORE_THE_PINS - LANE.ball + 0.35) }, ease: "heavy" },
      { at: 7.6, to: { x: 0.5, y: BALL, z: 36, tilt: rolled(36 - LANE.ball) }, ease: "even" },
    ],
  },
  hits: [
    { at: 2.3, from: [0.6, 4, 6.5], how: "out", pieces: NOTHING, puffs: 5, dip: 0.2 },
    { at: 3.3, from: [0, 0, LANE.ball], how: "out", pieces: NOTHING, puffs: 10, dip: 0.8, hole: { gap: { side: 0, x: 0, y: 4.35, z: LANE.ball, width: 3, height: 3 }, seconds: 0.5 } },
    { at: STRIKE.at, from: [0, 0, LANE.pins], how: "out", spreads: 20, stop: STRIKE.stop, slow: STRIKE.slow, dip: 1, puffs: 14 },
  ],
  sounds: [
    { at: 2.3, plays: "stomp", volume: 0.25, pitch: 0.8 },
    { at: 2.35, plays: "rattle", volume: 0.3 },
    { at: 3.3, plays: "stomp", volume: 0.8 },
    { at: 3.72, plays: "stomp", volume: 0.3, pitch: 1.2 },
    { at: 4.2, plays: "squeak", volume: 0.7, pitch: 0.7 },
    { at: 4.9, plays: "roll", pitch: 0.9 },
    { at: STRIKE.at, plays: "stomp" },
    { at: STRIKE.at + 0.02, plays: "rattle", volume: 1.4, pitch: 1.2 },
    { at: 6.6, plays: "rattle", volume: 1.2, pitch: 0.9 },
    { at: 7.2, plays: "rattle", volume: 0.8, pitch: 0.7 },
    { at: 8.0, plays: "tock", volume: 1.2, pitch: 0.7 },
    { at: 8.65, plays: "creak", volume: 0.5, pitch: 1.5 },
    { at: STRIKE.wakes - 0.05, plays: "ring" },
    { at: STRIKE.wakes + 0.05, plays: "boing", volume: 0.5, pitch: 1.3 },
    { at: STRIKE.wakes + STRIKE.looks + STRIKE.goesOver, plays: "tock", volume: 1.4, pitch: 0.5 },
  ],
  looks: [
    { at: 2, to: [0, 2.6, 7] },
    { at: 3.2, to: [0, 1.6, 7] },
    { at: STRIKE.at, to: [0, 2, 12] },
    { at: 7.4, to: [0.2, 1.6, 7] },
  ],
  pictures: [2.6, 4.5, 9, 11],
  over: 11.05,
};

/** What the doorman and the pigeon do to each other. The floor has heard it too. */
export const PIGEON = { heard: 4.35, stamped: 6.74, chest: [0.29, 1.5, -4.0], walksOn: 8.48, stampLands: 9.45, drops: 10.05 } as const;
/** Everybody's turn has come, and then the pigeon's. This is where it stands when he looks up at it. */
const LOOKED_AT = { x: -0.35, y: 0.2, z: 4.9, turn: 0.62 };
const WALKED_ON = { x: 0.45, y: 0.2, z: 4.1, turn: 0.35 };
/** How somebody walks a stiff toy: up, over, down, and then it stands there. */
const PIGEON_WALKS: readonly Move<"pigeon">[] = [
  { at: 3.85, to: { x: -0.5, y: 0.2, z: 17.4, turn: 0.1 }, ease: "drift" },
  ...[{ x: 0.35, z: 13.8 }, { x: -0.35, z: 10.4 }, { x: 0.25, z: 7.4 }, LOOKED_AT].flatMap((place, i): Move<"pigeon">[] => {
    const [lands, side] = [4.35 + i * 0.6, i % 2 ? 1 : -1];
    const stands = { y: 0.2, turn: 0.1 + side * 0.12, ...place };
    return [
      { at: lands - 0.22, to: { ...stands, y: 0.62, z: place.z + 1.5, lean: side * 0.13, tilt: -0.08 }, ease: "quick" },
      { at: lands, to: { ...stands, tilt: 0.05 }, ease: "heavy" },
      { at: lands + 0.12, to: stands, ease: "quick" },
    ];
  }),
  { at: PIGEON.stamped - 0.02, to: LOOKED_AT, ease: "drift" },
  // For as long as they look at each other, nothing moves at all.
  { at: PIGEON.stamped + 0.02, to: LOOKED_AT, ease: "quick", pose: "stamped" },
  { at: 8, to: LOOKED_AT, ease: "drift" },
  { at: 8.24, to: { x: 0.1, y: 0.75, z: 4.5, turn: 0.5, lean: -0.13, tilt: -0.08 }, ease: "quick" },
  { at: PIGEON.walksOn, to: { ...WALKED_ON, tilt: 0.05 }, ease: "heavy", pose: "wearsCap" },
  { at: 8.6, to: WALKED_ON, ease: "quick" },
];
/** He stamps NOT TODAY on everything. It walks on all the same, because nobody has ever told it anything. */
const DOORMAN: SmashEntry = {
  brings: ["pigeon", "hand"],
  begins: 3.8,
  beginsAgain: 3.6,
  moves: { pigeon: PIGEON_WALKS, hand: holdingPigeon(PIGEON_WALKS) },
  hits: [
    ...[4.95, 5.55, 6.15].map((at, i): Hit => ({ at, from: [0, 0, 10.4 - i * 2.9], how: "out", pieces: NOTHING, puffs: 4 + i * 2, dip: i === 2 ? 0.3 : 0 })),
    { at: PIGEON.walksOn, from: [WALKED_ON.x, 0, WALKED_ON.z], how: "aside", spreads: 13, stop: 0.16, dip: 0.7, puffs: 10, hole: { gap: { side: 0, x: 0.3, y: 4.35, z: 5, width: 8.5, height: 5.4 }, seconds: 0.7 } },
    { at: PIGEON.drops, from: [0, 0, 1], how: "down", spreads: 60 },
  ],
  sounds: [
    { at: 4.35, plays: "squeak", volume: 0.35, pitch: 0.7 },
    { at: 4.95, plays: "squeak", volume: 0.55, pitch: 0.62 },
    { at: 5.55, plays: "squeak", volume: 0.8, pitch: 0.7 },
    { at: 6.15, plays: "squeak", pitch: 0.55 },
    { at: 6.18, plays: "stomp", volume: 0.25, pitch: 1.3 },
    { at: PIGEON.stamped, plays: "thump" },
    { at: 6.8, plays: "boing", volume: 0.5, pitch: 1.2 },
    { at: PIGEON.walksOn, plays: "squeak", pitch: 0.62 },
    { at: 8.5, plays: "stomp", volume: 0.6, pitch: 1.2 },
    { at: 8.62, plays: "rattle", volume: 0.9, pitch: 1.3 },
    { at: PIGEON.stampLands, plays: "tock" },
    { at: PIGEON.drops, plays: "creak", pitch: 1.4 },
    { at: 10.4, plays: "rattle", volume: 0.7, pitch: 0.8 },
  ],
  looks: [
    { at: 3.8, to: [0.1, 1.7, 8] },
    { at: 5.9, to: [0.2, 1.9, 5] },
    { at: 8.4, to: [0.4, 2.1, 4.4] },
  ],
  pictures: [5, 7.4, 9.2, 10.75],
  above: 16,
  over: 11,
};

/** The middle of the paper, at the height of the eyes of whoever sits in the room. */
const WORN: Place = { x: 0.24, y: 1.42, z: 1.95 };
/** Somebody has rubbed so much that they come through. All that they find is half a lamp. */
const RUBBER: SmashEntry = {
  brings: ["paper", "finger"],
  // Behind the wall, before the wall goes.
  begins: 3.6,
  beginsAgain: 3.4,
  moves: {
    paper: [
      { at: 3.6, to: WORN, ease: "drift", pose: "whole" },
      { at: 4.95, to: WORN, ease: "drift" },
      { at: 5.35, to: WORN, ease: "drift", pose: "rubbed" },
      { at: 5.6, to: WORN, ease: "drift" },
      { at: 6, to: WORN, ease: "drift", pose: "thin" },
      { at: 6.2, to: WORN, ease: "drift" },
      { at: 6.62, to: WORN, ease: "drift", pose: "bulges" },
      { at: 6.76, to: WORN, ease: "quick", pose: "torn" },
      { at: 8.42, to: WORN, ease: "drift" },
      { at: 8.54, to: WORN, ease: "quick", pose: "plinks" },
      { at: 9.3, to: WORN, ease: "heavy", pose: "empty" },
    ],
    finger: [
      { at: 6.2, to: throughHole(WORN, -0.4), ease: "drift", pose: "straight" },
      { at: 6.62, to: throughHole(WORN, 0.1), ease: "drift" },
      { at: 6.84, to: throughHole(WORN, 1.05, { tilt: -0.3, turn: 0.35 }), ease: "quick" },
      // It feels about, as one does under a bed.
      { at: 7.12, to: throughHole(WORN, 1.05, { tilt: -0.1, turn: 0.5 }), ease: "drift", pose: "bent" },
      { at: 7.42, to: throughHole(WORN, 1.05, { tilt: -0.3, turn: 0.2 }), ease: "drift", pose: "straight" },
      { at: 7.72, to: throughHole(WORN, 1, { turn: -0.2 }), ease: "drift", pose: "bent" },
      { at: 8.12, to: throughHole(WORN, 1.15, { tilt: -0.1, turn: -0.75 }), ease: "drift", pose: "straight" },
      { at: 8.44, to: throughHole(WORN, 1.3, { tilt: -0.24, turn: -0.92 }), ease: "heavy" },
      { at: 8.95, to: throughHole(WORN, 1.3, { tilt: -0.24, turn: -0.92 }), ease: "drift" },
      { at: 9.2, to: throughHole(WORN, -3.4), ease: "quick" },
    ],
  },
  hits: [],
  sounds: [
    { at: 4.98, plays: "scrape", volume: 0.8 },
    { at: 5.62, plays: "scrape" },
    { at: 6.3, plays: "creak", volume: 0.5, pitch: 1.6 },
    { at: 6.62, plays: "tear" },
    { at: 7.12, plays: "squeak", volume: 0.35, pitch: 0.9 },
    { at: 7.72, plays: "squeak", volume: 0.35, pitch: 0.75 },
    { at: 8.44, plays: "bell", volume: 0.7 },
    { at: 9.02, plays: "pop", volume: 0.7, pitch: 0.8 },
    { at: 9.5, plays: "tock", volume: 0.6 },
  ],
  looks: [{ at: 3.6, to: [0, 1.45, 3] }],
  pictures: [6.05, 7, 8.7, 9.9],
  over: 10.2,
};

/** What is small enough to follow a magnet, whatever it is made of. */
const SMALL: ReadonlySet<Piece> = new Set<Piece>(["looseCube", "digit", "smallBook", "standingBook", "domino", "key", "doorKey", "hook", "lampBulb", "bulb", "tagBulb", "coin", "button", "marble", "crayon", "shortPencil", "lollyStick", "tag", "date", "mug", "parcel", "box", "thing"]);
/** Where the magnet hangs, and how high its two ends are when he sticks to them. */
const MAGNET = { x: 0.3, z: 4.7, low: 1.3 };
/** He holds on to everything, so everything goes with him. The nails too. */
const ROBOT: SmashEntry = {
  brings: ["magnet"],
  begins: 3.7,
  beginsAgain: 2.5,
  moves: {
    magnet: [
      { at: 4.15, to: { ...MAGNET, y: 6.4, lean: 0.1 }, ease: "drift" },
      { at: 5.0, to: { ...MAGNET, y: 1.55, lean: -0.08 }, ease: "drift" },
      { at: 5.55, to: { ...MAGNET, y: MAGNET.low, lean: 0.03 }, ease: "drift" },
      { at: 5.8, to: { ...MAGNET, y: MAGNET.low }, ease: "drift" },
      // He has arrived.
      { at: 5.92, to: { ...MAGNET, x: 0.08, y: MAGNET.low - 0.1, lean: 0.16 }, ease: "quick" },
      { at: 6.25, to: { ...MAGNET, x: 0.42, y: MAGNET.low, lean: -0.09 }, ease: "drift" },
      { at: 6.6, to: { ...MAGNET, y: MAGNET.low }, ease: "drift" },
      { at: 6.95, to: { ...MAGNET, y: 1.7 }, ease: "quick" },
      { at: 7.2, to: { ...MAGNET, y: 1.65 }, ease: "drift" },
      { at: 8.5, to: { ...MAGNET, y: 2.3, lean: 0.05 }, ease: "drift" },
      { at: 8.75, to: { ...MAGNET, y: 2.15 }, ease: "drift" },
      { at: 9.75, to: { ...MAGNET, y: 9, lean: -0.05 }, ease: "heavy" },
    ],
  },
  hits: [
    { at: 4.2, from: [MAGNET.x, 4, MAGNET.z], how: "out", pieces: NOTHING, puffs: 7, dip: 0.2, hole: { gap: { side: 0, x: MAGNET.x, y: 4.35, z: MAGNET.z, width: 2.6, height: 2.6 }, seconds: 0.6 } },
    { at: 5.8, from: [MAGNET.x, 2.6, MAGNET.z], how: "out", pieces: NOTHING, puffs: 4, dip: 0.35 },
    { at: 6.95, from: [MAGNET.x, 0, MAGNET.z], how: "up", pieces: SMALL, within: 16, spreads: 13 },
    { at: 8.75, from: [MAGNET.x, 0, MAGNET.z], how: "aside", spreads: 24, stop: 0.15, dip: 0.9, puffs: 14 },
  ],
  sounds: [
    { at: 4.2, plays: "pop", volume: 0.8, pitch: 0.6 },
    { at: 4.35, plays: "ratchet", volume: 0.8 },
    { at: 4.85, plays: "ratchet", volume: 0.6 },
    { at: 5.6, plays: "squeak", volume: 0.7, pitch: 1.3 },
    { at: 5.8, plays: "bell", volume: 1.4 },
    { at: 5.81, plays: "clunk", volume: 1.4 },
    { at: 6.75, plays: "ratchet", volume: 0.8 },
    ...[7.45, 7.62, 7.8, 7.92, 8.06, 8.2, 8.34].map((at, i) => ({ at, plays: "tock", volume: 0.6 + i * 0.05, pitch: 1 + i * 0.12 }) as const),
    { at: 8.5, plays: "creak", volume: 0.9, pitch: 0.8 },
    { at: 8.75, plays: "stomp", volume: 0.8, pitch: 1.1 },
    { at: 8.9, plays: "rattle", volume: 1.3 },
    { at: 9.0, plays: "ratchet" },
    { at: 9.9, plays: "thump", volume: 0.8 },
  ],
  looks: [
    { at: 3.7, to: [0.7, 1.5, 4] },
    { at: 4.25, to: [0.4, 1.7, MAGNET.z] },
    { at: 6.95, to: [0.3, 1.8, MAGNET.z] },
    { at: 8.75, to: [0.3, 2.1, MAGNET.z] },
    { at: 9.2, to: [0.3, 3.2, MAGNET.z] },
  ],
  pictures: [5.3, 6.6, 8.5, 9.35],
  over: 10.2,
};

/** Slow, careful, and with a warning light: one more yam, for a hill that has had a million. */
const TIPS = { x: 0, y: 3.55, z: 4.6 };
export const ONE_MORE = { rolls: 6.55, falls: 7.05, lands: 7.4, bursts: 8.1, tag: 9.7 } as const;
const YAMS: SmashEntry = {
  brings: ["scoop"],
  begins: 3.1,
  beginsAgain: 3.1,
  moves: {
    scoop: [
      { at: 3.5, to: { x: 0, y: 6.3, z: 16 }, ease: "drift", pose: "level" },
      { at: 4.6, to: { x: 0, y: 4.8, z: 9 }, ease: "drift" },
      { at: 5.4, to: TIPS, ease: "drift" },
      { at: 5.7, to: TIPS, ease: "drift" },
      // A notch at a time.
      { at: 5.82, to: TIPS, ease: "quick", pose: "tippedABit" },
      { at: 6.1, to: TIPS, ease: "drift" },
      { at: 6.22, to: TIPS, ease: "quick", pose: "tippedHalf" },
      { at: 6.45, to: TIPS, ease: "drift" },
      { at: 6.57, to: TIPS, ease: "quick", pose: "tipped" },
      { at: 8.15, to: TIPS, ease: "drift" },
      { at: 8.35, to: { ...TIPS, y: 4.1, z: 5.4, tilt: 0.05 }, ease: "quick" },
      { at: 8.7, to: { ...TIPS, y: 3.9, z: 5.4 }, ease: "drift" },
      { at: 9.9, to: { x: 0, y: 6.4, z: 15 }, ease: "drift", pose: "level" },
    ],
  },
  hits: [
    { at: 3.4, from: [0, 0, 8], how: "bulge" },
    { at: 4.4, from: [0, 0, 8], how: "bulge" },
    { at: ONE_MORE.bursts, from: [0.3, 0, 4], how: "out", spreads: 19, stop: 0.2, dip: 0.9, puffs: 14, hole: { gap: { side: 0, x: 0.2, y: 4.35, z: 6.3, width: 8.5, height: 5.4 }, seconds: 0.7 } },
  ],
  sounds: [
    { at: 3.2, plays: "beep", volume: 0.6 },
    { at: 3.5, plays: "creak", volume: 0.6 },
    { at: 4.4, plays: "beep", volume: 0.8 },
    { at: 5.45, plays: "clunk", volume: 0.6 },
    { at: 5.72, plays: "ratchet" },
    { at: 6.12, plays: "ratchet" },
    { at: 6.47, plays: "ratchet" },
    { at: ONE_MORE.rolls, plays: "roll", volume: 0.35, pitch: 1.8 },
    { at: ONE_MORE.lands, plays: "tock", volume: 1.2, pitch: 0.8 },
    { at: 7.8, plays: "creak", volume: 0.7, pitch: 1.3 },
    { at: ONE_MORE.bursts, plays: "stomp", volume: 0.8, pitch: 1.1 },
    { at: 8.35, plays: "rattle", volume: 1.2, pitch: 0.8 },
    { at: 8.75, plays: "rattle", volume: 0.7, pitch: 0.7 },
    { at: 9, plays: "beep", volume: 0.4 },
    { at: ONE_MORE.tag, plays: "bell" },
  ],
  looks: [
    { at: 3.1, to: [0.1, 2.8, 7] },
    { at: 5.6, to: [0.2, 2.6, 4.6] },
    { at: 6.9, to: [0.3, 2.1, 3.7] },
    { at: 8.3, to: [0.3, 1.9, 4] },
    { at: 9.1, to: [0.3, 1.4, 3.6] },
  ],
  pictures: [5, 7.45, 8.9, 10.2],
  over: 10.7,
};

/** Metres that a cloth goes once somebody pulls it, and in how many seconds. */
export const WHIP = { metres: 70, seconds: 0.7 } as const;
export const TRICK = { pulls: 5.15, thumb: 6.95, falls: 7.7, coughs: 9.3, holdsUp: 9.65 } as const;
const PULLS_AT = 12.4;
const pulling = (x: number) => [
  { at: 3.7, to: { x: x * 1.3, y: 1.9, z: 34 }, ease: "drift", pose: "open" },
  { at: 4.45, to: { x, y: 1.75, z: PULLS_AT }, ease: "quick" },
  { at: 4.75, to: { x, y: 1.12, z: PULLS_AT }, ease: "drift", pose: "pinches" },
  { at: TRICK.pulls, to: { x, y: 1.12, z: PULLS_AT }, ease: "drift" },
  { at: TRICK.pulls + WHIP.seconds, to: { x, y: 1.12, z: PULLS_AT + WHIP.metres }, ease: "heavy" },
] as const satisfies readonly Move<"hand">[];
const THUMB = { x: 0.1, y: 1.4, z: 8.6 };
/** They pull the cloth from under it all, and it works. For a moment. */
const TWINS: SmashEntry = {
  brings: ["hand", "otherHand"],
  begins: 3.6,
  beginsAgain: 3,
  moves: {
    hand: [
      ...pulling(-1.5),
      { at: 6.3, to: { ...THUMB, z: 40 }, ease: "drift", pose: "thumbUp" },
      { at: TRICK.thumb, to: THUMB, ease: "quick" },
      { at: 8.7, to: THUMB, ease: "drift" },
      // Nobody has seen anything.
      { at: 9.6, to: { ...THUMB, z: 36 }, ease: "drift" },
    ],
    otherHand: pulling(1.5),
  },
  hits: [
    { at: TRICK.pulls, from: [0, 0, PULLS_AT], how: "whipped" },
    { at: TRICK.falls, from: [0, 0, 7], how: "together", dip: 1, puffs: 14, hole: { gap: { side: 0, x: 0.2, y: 4.35, z: 6.3, width: 8.5, height: 5.4 }, seconds: 0.7 } },
  ],
  sounds: [
    { at: 4.45, plays: "thump", volume: 0.4 },
    { at: 4.75, plays: "scrape", volume: 0.5 },
    { at: TRICK.pulls + 0.1, plays: "tear", volume: 0.9, pitch: 2 },
    { at: TRICK.thumb - 0.1, plays: "pop", volume: 0.7, pitch: 0.7 },
    { at: TRICK.falls + 0.48, plays: "stomp" },
    { at: TRICK.falls + 0.5, plays: "rattle", volume: 0.8 },
    { at: TRICK.coughs, plays: "squeak", volume: 0.6, pitch: 1.6 },
    { at: TRICK.coughs + 0.2, plays: "squeak", volume: 0.5, pitch: 1.4 },
    { at: TRICK.holdsUp, plays: "tock", volume: 0.8, pitch: 1.3 },
  ],
  looks: [
    { at: 3.6, to: [0, 1.5, 9] },
    { at: 6.2, to: [0.1, 1.7, 7] },
    { at: 8.9, to: [0, 1.2, 4.6] },
  ],
  pictures: [4.8, 7.2, 8.6, 10.2],
  over: 10.8,
};

/** The lid, once it is where it belongs: round the walls, and on top of them. */
const ON_THE_BOX = { x: 0, y: 2.21, z: 0 };
/** With its far edge on the duck. */
const ON_THE_DUCK = { x: 0, y: 2.13, z: -0.67, tilt: -0.62 };
/** In the lid, over the duck. */
export const HOLE_IN_LID = { x: 0.27, y: 2.62, z: 1 } as const;
/** What happens to the duck, and when. */
export const SHOEBOX = { lands: 2.05, pushes: 2.45, lifts: 2.8, turns: { from: 3.4, until: 3.75 }, faces: 0, closes: 4, shut: 4.4, pokes: 6.25, sun: 6.85, squeaks: 7.6 } as const;
const LID: readonly Move<"lid">[] = [
  { at: 0.7, to: { x: 0, y: 8, z: 0.4, tilt: 0.1 }, ease: "drift" },
  { at: 1.55, to: { x: 0, y: 4.1, z: -0.1, tilt: -0.25, lean: 0.03 }, ease: "drift" },
  { at: SHOEBOX.lands, to: ON_THE_DUCK, ease: "heavy" },
  { at: SHOEBOX.pushes, to: ON_THE_DUCK, ease: "drift" },
  // Once more, a little harder. That usually helps.
  { at: SHOEBOX.pushes + 0.12, to: { ...ON_THE_DUCK, y: ON_THE_DUCK.y - 0.03 }, ease: "quick" },
  { at: SHOEBOX.lifts, to: { ...ON_THE_DUCK, y: ON_THE_DUCK.y - 0.03 }, ease: "drift" },
  { at: 3.2, to: { x: 0, y: 4.2, z: -0.2, tilt: -0.2 }, ease: "quick" },
  { at: SHOEBOX.closes, to: { x: 0, y: 4.1, z: 0, tilt: -0.06 }, ease: "drift" },
  { at: SHOEBOX.shut, to: ON_THE_BOX, ease: "heavy" },
  { at: 4.7, to: ON_THE_BOX, ease: "drift" },
  { at: 5.1, to: ON_THE_BOX, ease: "drift", pose: "taped" },
  { at: SHOEBOX.sun - 0.05, to: ON_THE_BOX, ease: "drift" },
  { at: SHOEBOX.sun, to: ON_THE_BOX, ease: "drift", pose: "holed" },
];
/** The duck is turned by one finger, from over its shoulder, so that it can be seen all the time. */
const besideDuck = (x: number, y: number): Place => pointingAt({ x: x + 0.27, y: y + 0.88, z: 1.02 }, { tilt: 1.05, turn: -0.75 });
/** Whoever is told such words puts us somewhere very safe. */
const WORDS: SmashEntry = {
  brings: ["lid", "hand", "otherHand", "pencil"],
  begins: 0,
  beginsAgain: 0,
  moves: {
    lid: LID,
    // The right one has something else to do for a moment.
    hand: [
      ...holdingLid(LID.filter(({ at }) => at <= SHOEBOX.lifts), 1),
      { at: 3.25, to: besideDuck(0.2, 0.1), ease: "drift", pose: "points" },
      { at: SHOEBOX.turns.from, to: besideDuck(0.11, 0.02), ease: "drift" },
      { at: SHOEBOX.turns.until, to: besideDuck(-0.04, 0.2), ease: "quick" },
      { at: 4.05, to: besideDuck(0.9, 3.2), ease: "heavy" },
      { at: 4.4, to: besideDuck(2, 9), ease: "heavy" },
    ],
    // Its thumb would come through.
    otherHand: [...holdingLid(LID.filter(({ at }) => at <= SHOEBOX.shut), -1), { at: SHOEBOX.shut + 0.4, to: { x: -4, y: 9, z: 1 }, ease: "quick", pose: "open" }],
    pencil: [
      { at: 5.9, to: { ...HOLE_IN_LID, y: 5 }, ease: "drift" },
      { at: SHOEBOX.pokes, to: { ...HOLE_IN_LID, y: 1.95 }, ease: "heavy" },
      { at: 6.4, to: { ...HOLE_IN_LID, y: 2.02 }, ease: "quick" },
      { at: 6.65, to: { ...HOLE_IN_LID, y: 2.02, turn: 1.2 }, ease: "drift" },
      { at: 7, to: { ...HOLE_IN_LID, y: 4, turn: 1.2 }, ease: "heavy" },
    ],
  },
  hits: [
    { at: SHOEBOX.shut, from: [0, 2.5, 1.6], how: "out", pieces: NOTHING, puffs: 3, dip: 0.25 },
    { at: SHOEBOX.pokes, from: [HOLE_IN_LID.x, 2.5, HOLE_IN_LID.z], how: "out", pieces: NOTHING, puffs: 2 },
  ],
  sounds: [
    { at: 0.25, plays: "creak", volume: 0.7, pitch: 0.8 },
    { at: 0.9, plays: "humThroughWall" },
    { at: SHOEBOX.lands, plays: "squeak", pitch: 0.9 },
    { at: SHOEBOX.pushes, plays: "squeak", pitch: 1.25 },
    { at: SHOEBOX.lifts, plays: "pop", volume: 0.7 },
    { at: SHOEBOX.turns.from, plays: "squeak", volume: 0.5, pitch: 1.5 },
    { at: SHOEBOX.shut, plays: "thump", volume: 0.7 },
    { at: 4.65, plays: "tape" },
    { at: 5.4, plays: "humThroughWall", volume: 0.8 },
    { at: SHOEBOX.pokes, plays: "pop", pitch: 0.8 },
    { at: 6.8, plays: "pop", volume: 0.6, pitch: 1.4 },
    { at: SHOEBOX.squeaks, plays: "squeak", volume: 0.8, pitch: 1.7 },
  ],
  looks: [
    { at: 0, to: [0.1, 2.9, 2.2] },
    { at: 1.5, to: [0.2, 1.7, 1.8] },
    { at: 1.8, to: [0.2, 1.05, 1.05] },
    { at: SHOEBOX.closes, to: [0.2, 1.6, 1.9] },
    { at: 5.6, to: [0.22, 1.47, 1.2] },
  ],
  pictures: [1.4, 2.7, 6.4, 8],
  over: 8.6,
};

/** An ending without an entry still falls the way its machine makes it fall. */
export const SMASHES: Partial<Record<SmashId, SmashEntry>> = { rubber: RUBBER, doorman: DOORMAN, cats: CATS, yams: YAMS, twins: TWINS, robot: ROBOT, snooze: SNOOZE, words: WORDS };
