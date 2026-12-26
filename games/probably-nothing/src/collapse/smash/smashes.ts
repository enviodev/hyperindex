import type { Gap } from "../../world/daylight.ts";
import type { CardId } from "../cards.ts";
import { FROM_AHEAD, having, holding, holdingPigeon, LEFT_THUMB, pinching, reaching } from "./held.ts";
import { CHIN_AT, type GiantPoses, type HandPose } from "./the-giant.ts";

// Who breaks the railway, and how: one entry an ending, and only data. `Smash` plays it.
// All seconds are those of the machine, counted from the second wrong go. All metres are from the
// middle of the line at the wagon: x to the right, y up from the rails, z ahead. So z is the other
// way round than in the scene.

/** What can come, and how each may be held. The first pose is how it is made. `foot`, `figure` and the four hands are of the giant in `the-giant.ts`. */
export interface Poses extends GiantPoses {
  /** Nothing in it moves, because nothing can. Things only happen to it. */
  pigeon: "stands" | "stamped" | "wearsCap";
  ball: "round";
  /** One thing after the other sticks to it. */
  magnet: "hangs" | "holds1" | "holds2" | "holds3" | "holds4" | "holds5";
  /** What was under it all, from its two corners. */
  cloth: "hangs";
  /** On the ground, and nobody is to be seen who has it. */
  armShadow: "lies";
  eraser: "whole";
  crayon: "whole";
  removalBox: "open" | "shut" | "taped";
  /** Ten skittles. From one to the other, each goes its whole way. */
  pins: "stand" | "struck";
}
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

/** The way pieces go. "aside": over to both sides of the line, into heaps. "down": the floor opens like a trapdoor under all of them. "whipped": only the cloth that lies under everything. */
export type Way = "aside" | "bulge" | "down" | "whipped";
export interface Hit {
  at: number;
  from: readonly [x: number, y: number, z: number];
  /** None, for a thud that only raises dust. */
  how?: Way;
  /** Metres a second. All at once, if left out. */
  spreads?: number;
  /** Metres ahead of the wagon from which on they go. What is nearer still stands. */
  beyond?: number;
  /** Seconds that the pieces hang there, just after they have jumped. Whoever has hit them goes on. */
  stop?: number;
  /** Seconds after which all that is thrown lies still: less than usual where there are many small things, or the air is full of them. */
  settles?: number;
  slow?: { share: number; seconds: number };
  /** 0 to 1: how far the view goes down and back, once. */
  dip?: number;
  puffs?: number;
  /** A hole for the sun, and the seconds that it takes to open. Its z is from the wagon too. Once the halls have gone it is only light. */
  hole?: { gap: Omit<Gap, "hall">; seconds: number };
}

/** Each is a sound of `GameAudio` by the same name. The first nine are made for this. For a step, `volume` is how near it is; for a creak of the giant, 1.6 seconds are one over `pitch`. */
export type SoundId = "giantStep" | "giantCreak" | "stomp" | "roll" | "tear" | "tape" | "bell" | "boing" | "clunk" | "creak" | "meow" | "pop" | "ratchet" | "rattle" | "ring" | "scrape" | "squeak" | "thump" | "tock";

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
  /** What the driver turns to, from then on, and on an upright screen if something would be off its edge. */
  looks: readonly { at: number; to: readonly [x: number, y: number, z: number]; upright?: readonly [x: number, y: number, z: number] }[];
  /** When the giant stands before the sun. Its shade is there before it is, takes `SHADE.comes` seconds, and goes away with it. */
  shade?: { from: number; until?: number };
  /** Degrees to the right of straight ahead at which the sun stands once the halls have gone, for whoever comes to stand before it. It is where it was all along, if left out. */
  sunSide?: number;
  /** Metres that everything it brings is further off in an upright picture, which is narrow. */
  furtherIfUpright?: number;
  /** For whoever wants no motion: four moments of the same smash. */
  pictures: readonly [sign: number, arrival: number, after: number, last: number];
  /** Metres from the rails down to the floor of the room, for whatever has further to fall. */
  above?: number;
  over: number;
}

/** Metres ahead: far enough off for all of it to be in the picture, if somebody looks up. */
const STANDS = 92;
/** It is there from the moment that the halls come down, `x` metres beside the line, and doesn't move. */
const watches = (from: number, x: number, z = STANDS): readonly Move<"figure">[] => [{ at: from, to: { x, y: CHIN_AT, z }, ease: "even", pose: "low" }];
/** The tin keeps its own fall, and what stays up has a scene of its own. */
export type SmashId = Exclude<CardId, "tin" | "stayed-up">;
/** Where it ends up: in the middle between its toes and its ankle there would be room for a hall. */
const FOOT = { x: 0, z: 13.4 };
/** Seconds: the foot stands, and later one cat goes up it. */
export const TOE = { lands: 5.4, climbs: 7.2, up: 8.6, turned: 9.1 } as const;
/** It comes down where there happened to be a hall. Then it can't leave, for there is a cat on it. */
const CATS: SmashEntry = {
  brings: ["foot"],
  begins: 3,
  beginsAgain: 3,
  shade: { from: 3 },
  sunSide: 16,
  furtherIfUpright: 3,
  moves: { foot: [{ at: 4.2, to: { ...FOOT, y: 17 }, ease: "drift" }, { at: TOE.lands, to: { ...FOOT, y: 0 }, ease: "heavy" }] },
  hits: [
    { at: 3.5, from: [0, 0, 10], how: "bulge" },
    { at: TOE.lands, from: [0, 0, 10], how: "aside", spreads: 40, stop: 0.12, dip: 0.8, puffs: 10, hole: { gap: { side: 0, x: 0, y: 4.35, z: 10, width: 8.5, height: 5.4 }, seconds: 0.7 } },
  ],
  sounds: [
    { at: 3, plays: "giantStep", volume: 0.45 },
    { at: 3.2, plays: "rattle", volume: 0.2 },
    { at: 4.3, plays: "giantCreak", volume: 0.7 },
    { at: TOE.lands, plays: "giantStep" },
    { at: TOE.lands + 0.3, plays: "rattle", volume: 1.1 },
    ...[0.47, 0.94, 1.4].map((after, i) => ({ at: TOE.climbs + after, plays: "tock", volume: 0.7, pitch: 1 + i * 0.25 }) as const),
    { at: TOE.turned, plays: "meow", pitch: 1.2 },
  ],
  looks: [
    { at: 3, to: [0, 3.2, 7] },
    { at: TOE.lands - 0.2, to: [0, 2.3, 8], upright: [-1.3, 2.3, 8] },
    { at: TOE.climbs, to: [-0.4, 2, 8], upright: [-2, 2.4, 8] },
  ],
  pictures: [4.1, 7.15, 7.9, 9.7],
  over: 10.2,
};

/** The ball gets to the skittles. Nine of them fly, and one comes back and won't lie down before the alarm rings. */
export const STRIKE = { at: 6.2, stop: 0.22, slow: { share: 0.4, seconds: 0.55 }, wakes: 10.1, looks: 0.4, goesOver: 0.45, seconds: 4.85 } as const;
/** Metres ahead: where the ball comes from, where the first skittle stands, and where the ball comes to rest beside the line. */
const LANE = { from: 34, pins: 8.4, rests: { x: -4.6, z: 8.4 } };
const BALL = 2.1;
/** The last row is the first that it gets to. */
const BEHIND_THE_PINS = LANE.pins + 2.58 + BALL + 0.3;
/** Radians that a ball turns on its way towards the wagon. */
const rolled = (metres: number) => metres / BALL;
/** The doors stand open. All that is to be seen of whoever plays here is the shadow of an arm, and then the ball that it has let go of. */
const SNOOZE: SmashEntry = {
  brings: ["armShadow", "ball", "pins", "figure"],
  // They stand there from the start, or they would come out of nowhere once the doors are open.
  begins: 0,
  beginsAgain: 1.4,
  furtherIfUpright: 1.5,
  moves: {
    pins: [
      { at: 0, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "stand" },
      { at: STRIKE.at, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "stand" },
      { at: STRIKE.at + STRIKE.seconds, to: { x: 0, y: 0.1, z: LANE.pins }, ease: "even", pose: "struck" },
    ],
    // Once the halls are down one can see who it was that bowled. It stands there and waits for the last one to fall.
    figure: watches(STRIKE.at, 6),
    armShadow: [
      { at: 2.3, to: { x: 13, y: 0.14, z: 5.2, turn: -0.5 }, ease: "even" },
      { at: 4.7, to: { x: -13, y: 0.14, z: 5.2, turn: 0.5 }, ease: "drift" },
    ],
    ball: [
      { at: 3.6, to: { x: 0, y: BALL, z: LANE.from }, ease: "even" },
      { at: STRIKE.at, to: { x: 0, y: BALL, z: BEHIND_THE_PINS, tilt: rolled(LANE.from - BEHIND_THE_PINS) }, ease: "even" },
      { at: 7.7, to: { ...LANE.rests, y: BALL, tilt: rolled(LANE.from - LANE.rests.z), lean: -rolled(LANE.rests.x) }, ease: "quick" },
    ],
  },
  hits: [
    // The end of the lane opens, or nobody would see it coming.
    { at: 3.2, from: [0, 0, LANE.from], how: "aside", beyond: LANE.pins + 4.6, spreads: 40, dip: 0.3 },
    { at: STRIKE.at, from: [0, 0, LANE.pins + 2], how: "aside", spreads: 40, stop: STRIKE.stop, slow: STRIKE.slow, dip: 0.9, puffs: 8 },
  ],
  sounds: [
    { at: 0.5, plays: "giantStep", volume: 0.15 },
    { at: 2, plays: "giantStep", volume: 0.4 },
    { at: 2.5, plays: "giantCreak", volume: 0.6 },
    { at: 3.8, plays: "roll", pitch: 0.7 },
    { at: STRIKE.at, plays: "stomp" },
    { at: STRIKE.at + 0.02, plays: "rattle", volume: 1.4, pitch: 1.2 },
    { at: 6.9, plays: "rattle", volume: 0.9, pitch: 0.8 },
    { at: 8.0, plays: "tock", volume: 1.2, pitch: 0.7 },
    { at: 8.65, plays: "creak", volume: 0.5, pitch: 1.5 },
    { at: STRIKE.wakes - 0.05, plays: "ring" },
    { at: STRIKE.wakes + 0.05, plays: "boing", volume: 0.5, pitch: 1.3 },
    { at: STRIKE.wakes + STRIKE.looks + STRIKE.goesOver, plays: "tock", volume: 1.4, pitch: 0.5 },
  ],
  looks: [
    { at: 2, to: [0, 1.6, 7] },
    { at: STRIKE.at + 0.3, to: [0.15, 1.7, 7], upright: [0.75, 1.7, 7] },
  ],
  pictures: [3.4, 5.7, 9, 11],
  over: 11.05,
};

/** What the doorman and the pigeon do to each other. The floor has heard it too. */
export const PIGEON = { heard: 4.35, stamped: 6.74, chest: [0, 1.0, -4.15], letGo: 7.2, capTaken: 8.05, capOn: 8.6, walksOn: 8.95, drops: 9.95 } as const;
/** Everybody's turn has come, and then the pigeon's. This is where it stands when he looks up at it. */
const LOOKED_AT = { x: -0.2, y: 0.12, z: 4.9, turn: 0.4 };
const WALKED_ON = { x: -0.3, y: 0.12, z: 4.2, turn: 0.2 };
/** How somebody walks a stiff toy: up, over, down, and then it stands there. */
const PIGEON_WALKS: readonly Move<"pigeon">[] = [
  { at: 3.85, to: { x: -0.4, y: 0.12, z: 15, turn: 0.1 }, ease: "drift" },
  ...[{ x: 0.2, z: 12.4 }, { x: -0.3, z: 9.8 }, { x: 0.1, z: 7.3 }, LOOKED_AT].flatMap((place, i): Move<"pigeon">[] => {
    const [lands, side] = [4.35 + i * 0.6, i % 2 ? 1 : -1];
    const stands = { y: 0.12, turn: 0.1 + side * 0.12, ...place };
    return [
      { at: lands - 0.22, to: { ...stands, y: 0.4, z: place.z + 1.4, lean: side * 0.1 }, ease: "quick" },
      { at: lands, to: stands, ease: "heavy" },
    ];
  }),
  { at: PIGEON.stamped - 0.02, to: LOOKED_AT, ease: "drift" },
  // For as long as they look at each other, nothing moves at all.
  { at: PIGEON.stamped + 0.02, to: LOOKED_AT, ease: "quick", pose: "stamped" },
  { at: PIGEON.capOn, to: LOOKED_AT, ease: "drift" },
  { at: PIGEON.capOn + 0.05, to: LOOKED_AT, ease: "quick", pose: "wearsCap" },
  { at: PIGEON.capOn + 0.2, to: LOOKED_AT, ease: "drift" },
  { at: PIGEON.walksOn - 0.15, to: { ...LOOKED_AT, y: 0.45, z: 4.5, lean: -0.1 }, ease: "quick" },
  { at: PIGEON.walksOn, to: WALKED_ON, ease: "heavy" },
];
/** Where he has his cap, as the wagon sees it, and where the pigeon's head is. */
export const HIS_CAP = { x: 1.85, y: 1.5, z: 3.5 };
export const ON_ITS_HEAD = { x: LOOKED_AT.x + 0.25, y: 3.15, z: LOOKED_AT.z - 0.5 };
/** Behind the pigeon and over it, so that what is stamped on it, and what it wears, are never covered. */
const OVER_ITS_HEAD = reaching([0.6, 0.75, -0.25], [-0.6, 0.5, -0.4]);
const reachesFor = (at: number, to: Place, ease: Ease, pose: HandPose, held = OVER_ITS_HEAD): Move<"rightHand"> => ({ at, ease, pose, to: pinching(to, held, "rightHand") });
/** He stamps NOT TODAY on everything. Two fingers put his cap on it all the same, because nobody has ever told them anything. */
const DOORMAN: SmashEntry = {
  brings: ["pigeon", "rightHand", "figure"],
  begins: 3.8,
  beginsAgain: 3.6,
  shade: { from: 3.8 },
  sunSide: 22,
  moves: {
    pigeon: PIGEON_WALKS,
    // It has put a hat on somebody, and bends down to see how it suits them. The pigeon would hide it if it stood ahead.
    figure: watches(PIGEON.walksOn, 14, 62),
    rightHand: [
      ...holdingPigeon(PIGEON_WALKS.filter(({ at }) => at < PIGEON.capOn)).filter(({ at }) => at < PIGEON.letGo),
      ...holdingPigeon([{ at: PIGEON.letGo - 0.25, to: LOOKED_AT, ease: "drift" }]),
      reachesFor(PIGEON.letGo + 0.2, { ...LOOKED_AT, y: 4.6, z: 7.4 }, "drift", "open", FROM_AHEAD),
      reachesFor(PIGEON.capTaken, HIS_CAP, "drift", "pinches"),
      reachesFor(PIGEON.capOn - 0.05, ON_ITS_HEAD, "drift", "pinches"),
      reachesFor(PIGEON.capOn + 0.2, ON_ITS_HEAD, "drift", "pinches"),
      reachesFor(PIGEON.walksOn - 0.15, { ...ON_ITS_HEAD, y: ON_ITS_HEAD.y + 0.33, z: ON_ITS_HEAD.z - 0.4 }, "quick", "pinches"),
      reachesFor(PIGEON.walksOn, { ...ON_ITS_HEAD, z: ON_ITS_HEAD.z - 0.7 }, "heavy", "pinches"),
      reachesFor(PIGEON.walksOn + 0.3, { ...ON_ITS_HEAD, z: ON_ITS_HEAD.z + 0.6, y: 4.2 }, "drift", "open"),
      // Also out of an upright picture: whoever stands there now has two arms already.
      reachesFor(PIGEON.drops, { x: 0.5, y: 44, z: 22 }, "heavy", "open"),
    ],
  },
  hits: [
    ...[4.95, 5.55, 6.15].map((at, i): Hit => ({ at, from: [0, 0, 9.8 - i * 2.5], puffs: 3, dip: i === 2 ? 0.2 : 0 })),
    { at: PIGEON.walksOn, from: [WALKED_ON.x, 0, WALKED_ON.z], how: "aside", spreads: 40, stop: 0.12, dip: 0.7, puffs: 6 },
    { at: PIGEON.drops, from: [0, 0, 1], how: "down", spreads: 60 },
  ],
  sounds: [
    { at: 3.8, plays: "giantStep", volume: 0.5 },
    ...[4.35, 4.95, 5.55, 6.15].map((at, i) => ({ at, plays: "tock", volume: 0.6 + i * 0.13, pitch: 0.7 }) as const),
    { at: PIGEON.stamped, plays: "thump" },
    { at: PIGEON.stamped + 0.06, plays: "boing", volume: 0.5, pitch: 1.2 },
    { at: PIGEON.letGo - 0.2, plays: "giantCreak", volume: 0.5, pitch: 1.4 },
    { at: PIGEON.capTaken, plays: "pop", volume: 0.8 },
    { at: PIGEON.capOn, plays: "squeak", volume: 0.7, pitch: 0.7 },
    { at: PIGEON.walksOn, plays: "stomp", volume: 0.6, pitch: 1.2 },
    { at: PIGEON.walksOn + 0.14, plays: "rattle", volume: 0.9, pitch: 1.3 },
    { at: PIGEON.drops, plays: "creak", pitch: 1.4 },
    { at: 10.4, plays: "rattle", volume: 0.7, pitch: 0.8 },
  ],
  looks: [
    { at: 3.8, to: [0.1, 1.8, 8] },
    { at: 5.9, to: [0.2, 1.8, 5] },
    { at: PIGEON.walksOn, to: [0.5, 2.6, 5], upright: [0.9, 2.6, 5] },
  ],
  pictures: [5, 7, 9.85, 10.95],
  above: 16,
  over: 11,
};

/** Metres from the wagon there would be to the paper, which is right before whatever stands on the desk. */
export const PAPER_AT = 0.7;
export interface Stroke {
  y: number;
  /** Metres to either side that it leaves clean. */
  half: number;
  from: number;
  to: number;
  starts: number;
  ends: number;
}
/** Seconds of each stroke. A dark hand goes over white paper with every one of them: more of them in the time would be flashes. */
const STROKES_LAST = [{ starts: 0.7, ends: 1.55 }, { starts: 1.72, ends: 2.6 }, { starts: 2.77, ends: 3.7 }];
/** One after the other, there and back. An upright picture is narrow and high, and has broader ones. */
export const STROKES: { readonly wide: readonly Stroke[]; readonly tall: readonly Stroke[] } = {
  wide: [{ half: 0.285, y: 1.86, from: 1.3, to: -1.45 }, { half: 0.285, y: 1.33, from: -1.45, to: 1.4 }, { half: 0.285, y: 0.8, from: 1.4, to: -1.45 }].map((stroke, i) => ({ ...stroke, ...STROKES_LAST[i]! })),
  tall: [{ half: 0.53, y: 2.3, from: 0.85, to: -0.85 }, { half: 0.53, y: 1.27, from: -0.85, to: 0.85 }, { half: 0.53, y: 0.24, from: 0.85, to: -0.85 }].map((stroke, i) => ({ ...stroke, ...STROKES_LAST[i]! })),
};
/** Metres from the middle of the rubber to its end. */
const RUBBER_REACHES = 0.36;
/** The other hand is laid on the paper to hold it still. Then it is in the way. */
export const SLIP = { laid: 4.35, rubs: 5.05, seen: 5.55, lets: 6.6, draws: 7.35, drawn: 8.35, up: 9.2 } as const;
/** Once there is only paper, nobody can tell how far off it is, and there is room before it for both hands: everything is this many times as far from the eyes. */
export const STEPS_BACK = 2.4;
const furtherOff = <At extends Place>(at: At): At => ({ ...at, x: at.x * STEPS_BACK, y: EYES_IN_ROOM + (at.y - EYES_IN_ROOM) * STEPS_BACK, z: (at.z + 0.55) * STEPS_BACK - 0.55 });
/** Metres that whoever stands in the room has their eyes up. */
const EYES_IN_ROOM = 1.5;
/** From the side of its thumb, so that nothing is seen of it but the two fingers that hold something. */
const FROM_THE_RIGHT = reaching([0.66, 0.75, 0], [-0.75, 0.66, 0]);
const THUMB_IS = { x: -0.14, y: 1.3, z: 0.6 };
const LAID = having(LEFT_THUMB, furtherOff(THUMB_IS), reaching([-0.3, -0.95, 0.05], [0, 0.1, 1]));
const PROUD = furtherOff({ x: 0.72, y: 1.75, z: 0.66, lean: 1.1 });
const BEFORE_THUMB = furtherOff({ ...THUMB_IS, z: 0.44, lean: 0.75 });
/** Seconds and places that nobody sees: out to the left, over the top, and in again from the right. Straight across the white paper, its dark hand would be a flash. */
const ROUND_THE_PICTURE: readonly Move<"eraser">[] = [
  { at: 3.92, to: { x: -2.7, y: 0.9, z: PAPER_AT, lean: 1.45 }, ease: "drift" },
  { at: 4.05, to: furtherOff({ x: -2.4, y: 3.6, z: 0.66, lean: 1.1 }), ease: "drift" },
  { at: 4.18, to: furtherOff({ x: 1.5, y: 3.6, z: 0.66, lean: 1.1 }), ease: "drift" },
];
const rubbing = (strokes: readonly Stroke[]): readonly Move<"eraser">[] => [
  { at: 0.3, to: { x: 1.7, y: 3, z: 0.5, lean: 0.8 }, ease: "drift" },
  ...strokes.flatMap(({ y: middle, half, from, to, starts, ends }): Move<"eraser">[] => {
    // At the lower edge of a stroke that is broader than it: the hand above it covers the rest.
    const y = middle - Math.max(0, half - RUBBER_REACHES);
    return [
      { at: starts, to: { x: from, y, z: PAPER_AT, lean: 1.32 }, ease: "drift" },
      { at: ends, to: { x: to, y, z: PAPER_AT, lean: 1.45 }, ease: "drift" },
    ];
  }),
  ...ROUND_THE_PICTURE,
  { at: 4.55, to: PROUD, ease: "drift" },
  // There is one more spot.
  { at: 4.65, to: PROUD, ease: "drift" },
  { at: SLIP.rubs, to: BEFORE_THUMB, ease: "drift" },
  { at: 5.2, to: { ...BEFORE_THUMB, x: BEFORE_THUMB.x + 0.2, y: BEFORE_THUMB.y + 0.16 }, ease: "drift" },
  { at: 5.32, to: BEFORE_THUMB, ease: "drift" },
  { at: SLIP.seen + 0.2, to: PROUD, ease: "quick" },
  // Nobody moves at all.
  { at: SLIP.lets, to: PROUD, ease: "drift" },
];
/** Near its upper end: whoever holds the rubber doesn't cover it. */
const [HELD_BY, CRAYON_BY] = [[0.34, 0, 0.11], [0, 1, 0]] as const;
const AWAY_WITH_CRAYON = furtherOff({ x: 1.9, y: 3.1, z: 0.4, tilt: 0.12, lean: -0.7 });
const scribbles: readonly Move<"crayon">[] = [
  { at: 6.95, to: AWAY_WITH_CRAYON, ease: "drift" },
  ...[[-0.14, 0.12], [0.06, 0.3], [-0.12, 0.2], [0.1, 0.36], [-0.04, 0.1], [0.12, 0.28]].map(([x, y], i): Move<"crayon"> => ({ at: SLIP.draws + i * 0.2, to: furtherOff({ x: THUMB_IS.x + x!, y: THUMB_IS.y - 0.2 + y!, z: 0.42, tilt: 0.12, lean: -0.7 }), ease: "drift" })),
  { at: 8.85, to: AWAY_WITH_CRAYON, ease: "heavy" },
];
function rubber(strokes: readonly Stroke[]): SmashEntry {
  const eraser = rubbing(strokes);
  const last = eraser.at(-1)!;
  const holds = holding(eraser, HELD_BY, FROM_THE_RIGHT, "rightHandInRoom");
  const draws = holding(scribbles, CRAYON_BY, FROM_THE_RIGHT, "rightHandInRoom");
  return {
    brings: ["eraser", "rightHandInRoom", "leftHandInRoom", "crayon"],
    begins: 0.3,
    beginsAgain: 3.4,
    moves: {
      eraser: [...eraser, { at: SLIP.lets + 0.55, to: { ...last.to, y: -3.4, lean: 2.6 }, ease: "heavy" }],
      rightHandInRoom: [
        ...holds.map((move) => ({ ...move, pose: "pinches" as const })),
        { at: SLIP.lets + 0.12, to: holds.at(-1)!.to, ease: "quick", pose: "open" },
        { at: 6.94, to: { ...draws[0]!.to }, ease: "heavy" },
        ...draws.map((move) => ({ ...move, pose: "pinches" as const })),
      ],
      crayon: scribbles,
      leftHandInRoom: [
        { at: 3.86, to: { ...LAID, x: LAID.x - 0.6, y: LAID.y - 3 }, ease: "drift", pose: "flat" },
        { at: SLIP.laid, to: LAID, ease: "drift" },
        { at: SLIP.rubs, to: LAID, ease: "drift" },
        { at: SLIP.rubs + 0.1, to: LAID, ease: "drift", pose: "noThumb" },
        { at: 6, to: LAID, ease: "drift" },
        // It has a look at itself.
        { at: 6.3, to: { ...LAID, lean: LAID.lean + 0.12, y: LAID.y + 0.08 }, ease: "drift" },
        { at: 7, to: { ...LAID, lean: LAID.lean - 0.06 }, ease: "drift" },
        { at: SLIP.draws, to: LAID, ease: "drift", pose: "noThumb" },
        { at: SLIP.drawn, to: LAID, ease: "drift", pose: "drawnThumb" },
        // As good as new.
        { at: 8.95, to: LAID, ease: "drift" },
        { at: SLIP.up, to: { ...LAID, y: LAID.y + 0.3 }, ease: "quick" },
        { at: 9.5, to: { ...LAID, y: LAID.y + 0.2 }, ease: "drift" },
      ],
    },
    hits: [],
    sounds: [
      ...strokes.map(({ starts }, i) => ({ at: starts, plays: "scrape" as const, volume: 0.6 + (0.4 * (i + 1)) / strokes.length })),
      { at: SLIP.laid, plays: "thump", volume: 0.8 },
      { at: 4.75, plays: "scrape", volume: 0.8 },
      { at: SLIP.rubs + 0.05, plays: "squeak", volume: 0.8, pitch: 0.7 },
      { at: SLIP.lets, plays: "pop", volume: 0.5, pitch: 0.7 },
      { at: 7.1, plays: "tock", volume: 0.8, pitch: 0.6 },
      { at: SLIP.draws, plays: "scrape", volume: 0.4 },
      { at: SLIP.draws + 0.5, plays: "scrape", volume: 0.4 },
      { at: SLIP.up - 0.05, plays: "boing", volume: 0.7, pitch: 1.2 },
      { at: 9.75, plays: "squeak", volume: 0.7, pitch: 1.5 },
    ],
    looks: [{ at: 0.3, to: [0, 1.4, 3] }],
    pictures: [strokes[Math.floor(strokes.length / 2)]!.starts + 0.4, 5.9, 7.9, 9.8],
    over: 10.2,
  };
}
/** They rub out the whole room, and then their own thumb. */
const RUBBER = rubber(STROKES.wide);
export const RUBBER_UPRIGHT = rubber(STROKES.tall);

/** Where the magnet hangs, and how high its two ends are when he sticks to them. */
const MAGNET = { x: 0.3, z: 4.7, low: 1.3 };
/** From the ends of the magnet up to the wrist of whoever holds the other end of the string: see `magnet` in `toys.ts`. */
export const STRING = 4.5;
const HOLDS_THE_STRING = { x: -0.28, y: STRING + 1.6, z: 0.2, tilt: 1.4 };
const MAGNET_MOVES: readonly Move<"magnet">[] = [
  { at: 4.15, to: { ...MAGNET, y: 6.4, lean: 0.06 }, ease: "drift" },
  { at: 5.55, to: { ...MAGNET, y: MAGNET.low, lean: -0.03 }, ease: "drift" },
  { at: 5.8, to: { ...MAGNET, y: MAGNET.low }, ease: "drift" },
  // He has arrived.
  { at: 6.25, to: { ...MAGNET, y: MAGNET.low - 0.06, lean: 0.06 }, ease: "drift" },
  { at: 6.95, to: { ...MAGNET, y: 1.6 }, ease: "drift", pose: "hangs" },
  ...(["holds1", "holds2", "holds3", "holds4", "holds5"] as const).map((pose, i): Move<"magnet"> => ({ at: 7.25 + i * 0.3, to: { ...MAGNET, y: 1.65 + i * 0.03, lean: i % 2 ? 0.02 : -0.02 }, ease: "drift", pose })),
  { at: 8.75, to: { ...MAGNET, y: 1.85 }, ease: "drift" },
  { at: 10.2, to: { x: 0.2, y: 4.1, z: 8.6, lean: 0.03 }, ease: "drift" },
];
/** Seconds: what is written about him comes down without him. */
export const WELCOMES = { lets: 9.65, stands: 10.15 } as const;
/** He holds on to everything, so everything goes with him. The nails too. */
const ROBOT: SmashEntry = {
  brings: ["magnet", "rightHand"],
  begins: 3.7,
  beginsAgain: 2.5,
  shade: { from: 3.7 },
  sunSide: 16,
  furtherIfUpright: 1,
  moves: {
    magnet: MAGNET_MOVES,
    rightHand: MAGNET_MOVES.map(({ at, to: { x, y, z }, ease }) => ({ at, ease, pose: "fist", to: { x: x + HOLDS_THE_STRING.x, y: y + HOLDS_THE_STRING.y, z: z + HOLDS_THE_STRING.z, tilt: HOLDS_THE_STRING.tilt } })),
  },
  hits: [
    { at: 4.2, from: [MAGNET.x, 4, MAGNET.z], puffs: 4, hole: { gap: { side: 0, x: MAGNET.x, y: 4.35, z: MAGNET.z, width: 2.6, height: 2.6 }, seconds: 0.6 } },
    { at: 5.8, from: [MAGNET.x, 2.6, MAGNET.z], dip: 0.3 },
    { at: 8.75, from: [MAGNET.x, 0, MAGNET.z], how: "aside", settles: 0.75, spreads: 40, stop: 0.12, dip: 0.8, puffs: 4 },
  ],
  sounds: [
    { at: 3.7, plays: "giantStep", volume: 0.5 },
    { at: 4.3, plays: "ratchet", volume: 0.6 },
    { at: 5.6, plays: "squeak", volume: 0.7, pitch: 1.3 },
    { at: 5.8, plays: "bell", volume: 1.2 },
    ...[7.25, 7.55, 7.85, 8.15, 8.45].map((at, i) => ({ at, plays: "clunk", volume: 0.6 + i * 0.1 }) as const),
    { at: 8.5, plays: "creak", volume: 0.9, pitch: 0.8 },
    { at: 8.75, plays: "stomp", volume: 0.8, pitch: 1.1 },
    { at: 8.9, plays: "rattle", volume: 1.1 },
    { at: 9, plays: "giantCreak", volume: 0.5 },
    { at: WELCOMES.stands, plays: "tock", volume: 1.3, pitch: 0.7 },
  ],
  looks: [
    { at: 3.7, to: [0.7, 1.5, 4] },
    { at: 4.25, to: [0.4, 1.7, MAGNET.z] },
    { at: 6.95, to: [0.3, 1.8, MAGNET.z] },
    { at: 8.85, to: [0.2, 3.9, 8.6] },
  ],
  pictures: [5.3, 6.8, 8.7, 10.9],
  over: 11,
};

/** Seconds: yams run off the palm to the left and to the right, it turns over, and one had been stuck to it. */
export const ONE_MORE = { left: 5.45, right: 6.05, turns: 6.5, falls: 7.3, lands: 7.65, bursts: 8.1, tag: 9.4 } as const;
const PALM = { x: 0, y: 3.2, z: 11, tilt: -0.42, lean: Math.PI };
/** With its little finger over the sandwich, and its fingers hanging down: seen from their tips, a hand is five stones. */
const TURNED_OVER = { x: 1.9, y: 5.4, z: 8.8, tilt: 0.75, lean: 0 };
/** Everybody has a million. Somebody much larger brings them one more. */
const YAMS: SmashEntry = {
  brings: ["rightHand", "figure"],
  begins: 3.1,
  beginsAgain: 3.1,
  shade: { from: 3.1 },
  sunSide: 11,
  furtherIfUpright: 2,
  moves: {
    // It wants to see whether there are enough now.
    figure: watches(9, -10),
    rightHand: [
      { at: 3.7, to: { ...PALM, z: 24 }, ease: "drift", pose: "scoops" },
      { at: 5.3, to: PALM, ease: "drift" },
      { at: ONE_MORE.left + 0.3, to: { ...PALM, lean: Math.PI - 0.6 }, ease: "drift" },
      { at: ONE_MORE.right + 0.3, to: { ...PALM, lean: Math.PI + 0.6 }, ease: "drift" },
      { at: ONE_MORE.turns, to: PALM, ease: "drift", pose: "open" },
      { at: ONE_MORE.falls, to: TURNED_OVER, ease: "drift" },
      { at: ONE_MORE.bursts, to: TURNED_OVER, ease: "drift" },
      { at: 9.4, to: { ...TURNED_OVER, y: 32, z: 26 }, ease: "drift" },
    ],
  },
  hits: [
    // Only as much as it takes to get in. What is nearer holds out for as long as there are only a million.
    { at: 3.7, from: [0, 0, 20], how: "aside", beyond: 6.4, spreads: 40, dip: 0.3 },
    { at: ONE_MORE.bursts, from: [0.3, 0, 7], how: "aside", spreads: 40, stop: 0.15, dip: 0.8, puffs: 5 },
  ],
  sounds: [
    { at: 3.1, plays: "giantStep", volume: 0.5 },
    { at: 3.9, plays: "giantCreak", volume: 0.7 },
    { at: ONE_MORE.left, plays: "rattle", volume: 0.7 },
    { at: ONE_MORE.right, plays: "rattle", volume: 0.7, pitch: 1.1 },
    { at: ONE_MORE.lands, plays: "tock", volume: 1.2, pitch: 0.8 },
    { at: 7.8, plays: "creak", volume: 0.7, pitch: 1.3 },
    { at: ONE_MORE.bursts, plays: "stomp", volume: 0.8, pitch: 1.1 },
    { at: 8.35, plays: "rattle", volume: 1.2, pitch: 0.8 },
    { at: ONE_MORE.tag, plays: "bell" },
  ],
  looks: [
    { at: 3.1, to: [0, 1.9, 7] },
    { at: 8.3, to: [0, 1.7, 5] },
  ],
  pictures: [5.3, 7.2, 8, 9.8],
  over: 10.7,
};

/** Metres that a cloth goes once somebody pulls it, and in how many seconds. */
export const WHIP = { metres: 70, seconds: 0.7 } as const;
export const TRICK = { pulls: 5.15, coughs: 7.35, falls: 7.7, holdsUp: 9.4 } as const;
/** Between two fingers: a corner of the cloth, before and after it has been pulled. */
const [CORNER, HELD_UP] = [{ x: 2.8, y: 0.15, z: 12.6 }, { x: 2.8, y: 4, z: 15.5 }];
const pulling = <Hand extends "rightHand" | "leftHand">(hand: Hand): readonly Move<Hand>[] => {
  const side = hand === "rightHand" ? 1 : -1;
  const at = (moment: number, { x, y, z }: Place, ease: Ease, pose: HandPose) => ({ at: moment, ease, pose, to: pinching({ x: x * side, y, z }, { ...FROM_AHEAD, turn: FROM_AHEAD.turn * side }, hand) });
  return [
    at(3.7, { ...CORNER, y: 2.5, z: 27 }, "drift", "open"),
    at(4.6, { ...CORNER, y: 0.5 }, "drift", "open"),
    at(4.9, CORNER, "drift", "pinches"),
    at(TRICK.pulls, CORNER, "drift", "pinches"),
    at(TRICK.pulls + WHIP.seconds, HELD_UP, "heavy", "pinches"),
    // Nobody moves. It has worked.
    at(8.7, HELD_UP, "drift", "pinches"),
    at(10, { ...HELD_UP, y: 26, z: 27 }, "drift", "pinches"),
  ] as readonly Move<Hand>[];
};
/** They pull the cloth from under it all, and it works. For a moment. */
const TWINS: SmashEntry = {
  brings: ["leftHand", "rightHand", "cloth"],
  begins: 3.6,
  beginsAgain: 3,
  shade: { from: 3.6, until: 8.6 },
  sunSide: 0,
  moves: {
    leftHand: pulling("leftHand"),
    rightHand: pulling("rightHand"),
    cloth: [{ at: TRICK.pulls + WHIP.seconds * 0.6, to: { x: 0, y: 3.4, z: 17 }, ease: "even" }, { at: TRICK.pulls + WHIP.seconds, to: { ...HELD_UP, x: 0 }, ease: "quick" }, { at: 8.7, to: { ...HELD_UP, x: 0 }, ease: "drift" }, { at: 10, to: { x: 0, y: 26, z: 27 }, ease: "drift" }],
  },
  hits: [
    { at: 3.9, from: [0, 0, 26], how: "aside", beyond: 10.6, spreads: 30, dip: 0.3 },
    { at: TRICK.pulls, from: [0, 0, CORNER.z], how: "whipped" },
    { at: TRICK.falls, from: [0, 0, 7], how: "aside", settles: 0.75, dip: 0.8, puffs: 4 },
  ],
  sounds: [
    { at: 3.6, plays: "giantStep", volume: 0.5 },
    { at: 4, plays: "rattle", volume: 0.6, pitch: 0.7 },
    { at: 4.9, plays: "scrape", volume: 0.5 },
    { at: TRICK.pulls + 0.1, plays: "tear", volume: 0.9, pitch: 2 },
    { at: TRICK.falls + 0.48, plays: "stomp" },
    { at: TRICK.falls + 0.5, plays: "rattle", volume: 0.8 },
    { at: 8.6, plays: "giantCreak", volume: 0.5 },
    { at: TRICK.coughs, plays: "squeak", volume: 0.6, pitch: 1.6 },
    { at: TRICK.coughs + 0.2, plays: "squeak", volume: 0.5, pitch: 1.4 },
    { at: TRICK.holdsUp, plays: "tock", volume: 0.8, pitch: 1.3 },
  ],
  looks: [
    { at: 3.6, to: [0, 1.7, 9] },
    { at: 8.9, to: [0, 1.6, 6] },
  ],
  pictures: [4.95, 7.2, 9, 10.2],
  over: 10.8,
};

/** In the room: `z` as in the scene, where the eyes are at 0.95. */
const inRoom = (x: number, y: number, z: number): Place => ({ x, y, z: 0.4 - z });
/** Where the removal box stands, before the desk and beside the duck. */
export const BOX = { x: 0.98, z: -0.12, turn: -0.3 } as const;
/** What happens to the room, and when. Each of the three is taken, and let go over the box. */
export const PACKING = { trips: [{ takes: 1.5, drops: 2.1 }, { takes: 2.55, drops: 3.1 }, { takes: 3.55, drops: 4.15 }], follows: { from: 1.35, until: 3.9 }, falls: 3.62, peels: 4.55, peeled: 5.05, shuts: 5.35, leaves: 6.5, alone: 6.9, returns: 7.55, goes: 8.1 } as const;
/** Between its thumb and its forefinger. The three things are taken by their tops. */
export const TAKES: readonly Move<"leftHandInRoom">[] = [
  { at: 1.05, to: inRoom(-0.5, 3.4, -0.9), ease: "drift", pose: "open" },
  { at: PACKING.trips[0].takes - 0.08, to: inRoom(-0.7, 1.24, -1.04), ease: "quick" },
  { at: PACKING.trips[0].takes, to: inRoom(-0.7, 1.22, -1.04), ease: "drift", pose: "pinches" },
  { at: 1.92, to: inRoom(BOX.x - 0.24, 1.5, BOX.z), ease: "drift" },
  { at: PACKING.trips[0].drops, to: inRoom(BOX.x - 0.24, 0.92, BOX.z), ease: "drift" },
  { at: PACKING.trips[0].drops + 0.1, to: inRoom(BOX.x - 0.24, 1.05, BOX.z), ease: "quick", pose: "open" },
  { at: PACKING.trips[1].takes - 0.08, to: inRoom(0.03, 1.48, -1.05), ease: "drift" },
  { at: PACKING.trips[1].takes, to: inRoom(0.03, 1.45, -1.05), ease: "drift", pose: "pinches" },
  { at: 2.92, to: inRoom(BOX.x, 1.78, BOX.z - 0.07), ease: "drift" },
  { at: PACKING.trips[1].drops, to: inRoom(BOX.x, 1.18, BOX.z - 0.07), ease: "drift" },
  { at: PACKING.trips[1].drops + 0.1, to: inRoom(BOX.x, 1.33, BOX.z - 0.07), ease: "quick", pose: "open" },
  // The desk goes too, from under the duck.
  { at: PACKING.trips[2].takes - 0.08, to: inRoom(-0.35, 0.84, -0.9), ease: "drift" },
  { at: PACKING.trips[2].takes, to: inRoom(-0.35, 0.81, -0.9), ease: "drift", pose: "pinches" },
  { at: 3.95, to: inRoom(BOX.x - 0.15, 1.65, -0.3), ease: "drift" },
  { at: PACKING.trips[2].drops, to: inRoom(BOX.x - 0.15, 1.05, BOX.z), ease: "drift" },
  { at: PACKING.trips[2].drops + 0.1, to: inRoom(BOX.x - 0.15, 1.2, BOX.z), ease: "quick", pose: "open" },
  // And the wallpaper.
  { at: PACKING.peels - 0.05, to: inRoom(-2.3, 2.25, -1.36), ease: "drift" },
  { at: PACKING.peels, to: inRoom(-2.3, 2.25, -1.36), ease: "drift", pose: "pinches" },
  { at: PACKING.peeled, to: inRoom(2.4, 2.25, -1.36), ease: "drift" },
  { at: PACKING.shuts - 0.05, to: inRoom(BOX.x + 0.1, 1.1, BOX.z), ease: "drift" },
  { at: 5.56, to: inRoom(BOX.x, 3.6, -0.5), ease: "heavy", pose: "open" },
];
/** The left one, from the side of its thumb: the rest of it is behind the wall. */
const FROM_ABOVE = reaching([0.25, 0.97, 0], [0.97, -0.25, 0]);
/** Fingers as thick as those would hide what they hold, so they are a little above it and behind. */
const overTheirTops = ({ x, y, z }: Place) => pinching({ x, y: y + 0.27, z: z + 0.3 }, FROM_ABOVE, "leftHandInRoom");
const overDuck = (y: number, x = 0.27) => overTheirTops(inRoom(x, y, -0.6));
/** By the middle of its lid, once it is shut. */
const byLid = (y: number, x = 0, z = 0) => pinching(inRoom(BOX.x + x, y + 0.84, BOX.z + z), FROM_ABOVE, "leftHandInRoom");
/** Whoever is told such words comes and takes everything. It says thank you. */
const WORDS: SmashEntry = {
  brings: ["removalBox", "leftHandInRoom"],
  begins: 0,
  beginsAgain: 0,
  moves: {
    removalBox: [
      { at: 0.55, to: { ...inRoom(BOX.x, 5, BOX.z), turn: BOX.turn }, ease: "drift", pose: "open" },
      { at: 1, to: { ...inRoom(BOX.x, 0, BOX.z), turn: BOX.turn }, ease: "heavy" },
      { at: PACKING.shuts, to: { ...inRoom(BOX.x, 0, BOX.z), turn: BOX.turn }, ease: "drift" },
      { at: PACKING.shuts + 0.2, to: { ...inRoom(BOX.x, 0, BOX.z), turn: BOX.turn }, ease: "drift", pose: "shut" },
      { at: PACKING.shuts + 0.3, to: { ...inRoom(BOX.x, 0, BOX.z), turn: BOX.turn }, ease: "drift", pose: "taped" },
      { at: PACKING.leaves, to: { ...inRoom(BOX.x, 0, BOX.z), turn: BOX.turn }, ease: "drift" },
      { at: PACKING.alone, to: { ...inRoom(BOX.x + 0.4, 4.5, BOX.z - 0.6), turn: BOX.turn, lean: -0.12 }, ease: "heavy" },
    ],
    leftHandInRoom: [
      ...TAKES.map((move) => ({ ...move, to: overTheirTops(move.to) })),
      { at: 5.9, to: byLid(3), ease: "drift" },
      { at: PACKING.leaves - 0.05, to: byLid(0), ease: "drift", pose: "pinches" },
      { at: PACKING.leaves, to: byLid(0), ease: "drift" },
      { at: PACKING.alone, to: byLid(4.5, 0.4, -0.6), ease: "heavy" },
      // It has forgotten somebody.
      { at: 7.1, to: overDuck(2.6), ease: "even", pose: "open" },
      { at: PACKING.returns, to: overDuck(0.42), ease: "drift", pose: "pinches" },
      { at: 7.72, to: overDuck(0.42), ease: "drift" },
      { at: 7.86, to: overDuck(0.55), ease: "drift" },
      { at: PACKING.goes, to: overDuck(0.55), ease: "drift", pose: "open" },
      { at: 8.5, to: overDuck(2.8, 0.4), ease: "heavy" },
    ],
  },
  hits: [
    { at: 1, from: [BOX.x, 0.05, 0.4 - BOX.z], dip: 0.2 },
  ],
  sounds: [
    { at: 0.25, plays: "creak", volume: 0.7, pitch: 0.8 },
    { at: 1, plays: "thump", volume: 0.8 },
    ...PACKING.trips.flatMap(({ takes, drops }, i) => [{ at: takes, plays: "pop" as const, volume: 0.6, pitch: 1.3 - i * 0.2 }, { at: drops + 0.12, plays: "clunk" as const, volume: 0.6 + i * 0.2 }]),
    { at: PACKING.falls + 0.4, plays: "squeak", pitch: 1.1 },
    { at: PACKING.peels, plays: "tear", volume: 0.8, pitch: 1.2 },
    { at: PACKING.shuts + 0.05, plays: "tape" },
    { at: 5.9, plays: "giantCreak", volume: 0.4 },
    { at: PACKING.leaves + 0.05, plays: "creak", volume: 0.5, pitch: 1.3 },
    { at: PACKING.returns + 0.1, plays: "squeak", volume: 0.6, pitch: 1.6 },
    { at: 8.35, plays: "tock", volume: 0.5 },
  ],
  looks: [
    { at: 0, to: [0.1, 2.3, 2] },
    { at: 0.6, to: [0.36, 0.9, 1.3], upright: [0.62, 0.9, 1.3] },
    { at: PACKING.peels - 0.3, to: [0.25, 1.02, 1.5], upright: [0.5, 1.02, 1.5] },
    { at: PACKING.peeled + 0.1, to: [0.42, 0.52, 1.2], upright: [1.16, 0.52, 1.2] },
    { at: PACKING.alone, to: [0.27, 0.32, 1.05] },
  ],
  pictures: [1.8, 3.9, 6.05, 8.75],
  over: 8.9,
};

/** An ending without an entry still falls the way its machine makes it fall. */
export const SMASHES: Partial<Record<SmashId, SmashEntry>> = { rubber: RUBBER, doorman: DOORMAN, cats: CATS, yams: YAMS, twins: TWINS, robot: ROBOT, snooze: SNOOZE, words: WORDS };
