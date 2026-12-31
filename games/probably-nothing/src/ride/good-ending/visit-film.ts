import { clamp, smoothstep } from "../../engine/math.ts";

// The giant's visit in seconds, without a picture of it. What there is to see depends on the second and nothing else, so it
// can be shown at any time. Second 0 is its first step, a long way off. It waits once, at `ASKS_AT`, for the lamp.

/** Its steps, and how near each is, from 0 to 1. */
export const STEPS = [{ at: 0, near: 0.15 }, { at: 2.8, near: 0.3 }, { at: 5.6, near: 0.55 }, { at: 8.4, near: 0.9 }] as const;
export const STEPS_AWAY = [{ at: 46.6, near: 0.55 }, { at: 49.4, near: 0.3 }, { at: 52.2, near: 0.15 }] as const;
/** GM-9 says what it is. */
export const SAYS_AT = 6.2;
/** The finger is at the end of the row and doesn't move until everybody holds a light on it. */
export const ASKS_AT = 26.6;
/** The row has gone back and stands. Whoever closes the page now has seen how it ends. */
export const STANDS_AT = 32.8;
/** A moment before the first step. */
export const BEFORE = -1.5;
/** The steps can't be heard any more. */
export const GONE_AT = 53.2;
const FINGERS_FROM = 11;
/** Its head comes up behind the wall. */
export const HEAD_FROM = 17.6;
/** The first finger is down on the wall, and dust comes off it. */
export const CLOSES_AT = FINGERS_FROM + 1.9;
/** Degrees that the row leans over: as far as each box can, until it lies against the next. */
const LEANS = { first: 9, most: 26 } as const;
/**
 * Pictures for whoever would rather have nothing move, and how long each stays: the ring in the cup, the fingers, the head,
 * the finger that waits for the lamp, the row that leans, the tenth box, and nobody there.
 */
export const PICTURES = [0.75, 13.8, 22.4, ASKS_AT, 30, 40.4, GONE_AT] as const;
export const PICTURE_SECONDS = 3.4;
export const WAITING_PICTURE = PICTURES.indexOf(ASKS_AT);

/** How it goes for something this heavy: slowly off, and slowly to a stop. */
const heavy = (from: number, to: number, now: number): number => {
  const share = clamp((now - from) / (to - from), 0, 1);
  return share * share * share * (share * (share * 6 - 15) + 10);
};
export type Look = "cup" | "gm9" | "wall" | "over" | "row" | "tenth" | "sky";
export type HandAt = "away" | "beside" | "above" | "sets";
export interface Moment {
  look: Look;
  /** 0 to 1: how far into the cup somebody looks. */
  near: number;
  /** 0 to 1: how much of the light it stands in. */
  shade: number;
  /** How far the roof is open, like a lid: 1 is out of the picture. */
  lid: number;
  /** The hand on the wall: how far up it is, and how far each finger has closed, the forefinger first. */
  holds: number;
  fingers: readonly [number, number, number, number];
  /** How far the head is over the wall, and how far it has gone aside after that. */
  head: number;
  aside: number;
  /** How far it has come up to the wall: it does that after it has come up, and draws back before it goes. */
  leansIn: number;
  /** How far it has bent down to the row. */
  stoops: number;
  /** The other hand goes from one place to another. */
  hand: { from: HandAt; to: HandAt; share: number };
  /** Degrees that a box leans, the last one to be pushed first: `along` is how many are between it and the finger. */
  leans(along: number): number;
  /** Where the tenth box is. */
  tenth: "nowhere" | "held" | "stands";
  /** Metres that it is still too far to the right, before it is put straight. */
  crooked: number;
  /** Friends hold up their lamps. */
  lampsUp: number;
}

const HANDS: readonly (readonly [from: number, to: number, ...way: readonly [HandAt, HandAt]])[] = [
  [23.2, 26.4, "away", "beside"], [33.4, 34.6, "beside", "above"], [36, 37.6, "above", "away"], [38.2, 41.2, "away", "sets"], [43, 45.2, "sets", "away"],
];
const TAKES_TENTH_AT = 37.8;
export const SETS_DOWN_AT = 41.3;
const PUTS_STRAIGHT = [41.9, 42.6] as const;

function leanAt(now: number, along: number): number {
  const since = now - ASKS_AT - along * 0.05;
  if (since <= 0) return 0;
  const over = LEANS.first * heavy(0, 0.9, since) + (LEANS.most - LEANS.first) * heavy(1.1, 2.6, since);
  // It hangs there. Then it comes back, goes a little too far, and stands.
  const back = heavy(5, STANDS_AT - ASKS_AT, since + along * 0.05);
  return over * (1 - back);
}
export function momentAt(now: number): Moment {
  const last = HANDS.findLast(([from]) => now >= from) ?? HANDS[0]!;
  const look: Look = now < 5 ? "cup" : now < 8.2 ? "gm9" : now < 15 ? "wall" : now < 23.4 ? "over" : now < 38 ? "row" : now < 43.4 ? "tenth" : "sky";
  return {
    look,
    near: 1 - smoothstep(4.4, 5.8, now),
    shade: Math.min(smoothstep(8.4, 9.8, now), 1 - smoothstep(44.4, 47.6, now)),
    lid: 0.1 * heavy(9.8, 11.6, now) + 0.9 * heavy(14.2, 18, now),
    holds: heavy(FINGERS_FROM - 0.4, FINGERS_FROM + 1.6, now) * (1 - heavy(43.8, 46, now)),
    fingers: [0, 1, 2, 3].map((i) => heavy(FINGERS_FROM + 1.1 + i * 0.25, FINGERS_FROM + 2 + i * 0.25, now) * (1 - heavy(42.9 + i * 0.25, 43.7 + i * 0.25, now))) as unknown as Moment["fingers"],
    head: heavy(HEAD_FROM, 21.4, now),
    aside: heavy(44, 48, now),
    leansIn: heavy(18.8, 21.8, now) * (1 - heavy(43, 45.8, now)),
    stoops: heavy(22.6, 25.8, now),
    hand: { from: last[2], to: last[3], share: heavy(last[0], last[1], now) },
    leans: (along) => leanAt(now, along),
    tenth: now < TAKES_TENTH_AT ? "nowhere" : now < SETS_DOWN_AT ? "held" : "stands",
    crooked: 0.13 * (1 - heavy(...PUTS_STRAIGHT, now)),
    lampsUp: smoothstep(24.4, 25.4, now) * (1 - smoothstep(STANDS_AT + 0.4, STANDS_AT + 1.6, now)),
  };
}

export type Sound = "step" | "creak" | "longCreak" | "breath" | "tock" | "squeak" | "cloth" | "shelf" | "tremble";
/** What there is to hear. For steps `volume` is how near they are. */
export const SOUNDS: readonly { at: number; plays: Sound; volume?: number }[] = [
  ...STEPS.map(({ at, near }) => ({ at, plays: "step" as const, volume: near })),
  ...STEPS.slice(0, 3).map(({ at, near }) => ({ at: at + 0.12, plays: "tremble" as const, volume: near })),
  { at: 10, plays: "creak", volume: 0.6 }, { at: FINGERS_FROM + 1.3, plays: "creak" }, { at: 14.4, plays: "cloth" }, { at: 18, plays: "breath" },
  { at: ASKS_AT + 0.05, plays: "longCreak" }, { at: STANDS_AT - 0.1, plays: "shelf" }, { at: STANDS_AT + 0.9, plays: "squeak" },
  { at: SETS_DOWN_AT, plays: "tock" }, { at: PUTS_STRAIGHT[0], plays: "creak", volume: 0.25 }, { at: 43, plays: "creak", volume: 0.5 },
  ...STEPS_AWAY.map(({ at, near }) => ({ at, plays: "step" as const, volume: near })),
];
const LONG_AGO = 60;
/** Seconds since the last of the steps that shake what stands on the desk, and how near it was. */
export function lastStep(now: number): { since: number; near: number } {
  const step = [...STEPS, ...STEPS_AWAY].findLast(({ at }) => at <= now);
  return step ? { since: now - step.at, near: step.near } : { since: LONG_AGO, near: 0 };
}
