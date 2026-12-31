import { clamp, smoothstep } from "../engine/math.ts";

// Rubber ducks have their weight at the bottom: whoever is hit rocks and stands again, and whoever is hit hard lies on her side for a moment first.

/** Somebody has been hit. Radians are round the way up: 0 is forwards. */
export interface Push {
  /** The way that the top of her goes. */
  towards: number;
  size: number;
  /** Radians a second with which she leaves. */
  leaves: number;
  /** She lies down that way, and gets up again. */
  falls: boolean;
  /** Radians that there is room for to and fro there, short of a fall. */
  most: number;
}
/** How a duck stands at a moment, on top of what her scene does with her. */
export interface Tumble {
  about: number;
  /** Radians from upright, about her base. */
  angle: number;
  /** Below 0 she is flatter. */
  squash: number;
  /** Radians that her head is turned. */
  shakes: number;
}
/** How often a second a duck a metre tall rocks, how fast that dies away, and the seconds between which it ends altogether. */
const ROCKS = { often: 1.1, dies: 0.25, ends: [2, 2.4] } as const;
/** The first swing goes as far as this share of what it would without any loss. */
const FIRST_SWING = 0.71;
/** Radians a second for each metre a second of a toy that hits the top of her, and the fastest that counts. */
const PUSHES = { each: 2.6, fastest: 6 };
/** Radians from which on she can't come back by herself, so she falls. */
export const TIPS_FROM = 0.62;
/** Radians that she lies at, and seconds: down, lying, up, and shaking her head. */
const FALLS = { lies: 1.35, down: 0.22, stays: 0.35, up: 0.55, shakes: 0.4 };
/** Radians that she comes too far when she is up, and that her head goes to each side. */
const [TOO_FAR, SHAKES] = [0.12, 0.18];
/** How flat she is when she lands, and for how many seconds. */
const LANDS = { flat: 0.18, for: 0.08 };
/** What gives when she is touched. */
const GIVES = { flat: 0.22, for: 0.55 };
/** For whoever wants less motion: the top of the largest duck goes less than two centimetres from one picture to the next. */
const LESS = { flat: 0.06, for: 0.6 };
/** Seconds until she stands as before. */
export const SECONDS = { rock: ROCKS.ends[1], fall: FALLS.down + FALLS.stays + FALLS.up + FALLS.shakes, still: LESS.for } as const;
/** Seconds after the hit that she lands on her side. */
export const LANDS_AFTER = FALLS.down;

/** Radians a second: larger ones rock slower. */
const swings = (size: number): number => (2 * Math.PI * ROCKS.often) / Math.sqrt(size);
/** How far she would rock, if nothing held her. */
const swingOf = (leaves: number, size: number): number => (FIRST_SWING * leaves) / swings(size);
/** The ways that somebody has looked for room in. */
export const WAYS = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);
/** What there is room for round a duck. */
export interface Room {
  /** Radians that she may rock along each of the first four of `WAYS`, to and fro. */
  rocks: readonly number[];
  /** Those of them that she can lie down in. */
  free: readonly number[];
}
/** `high` is where she is hit, 0 at her feet and 1 at the top of her head. */
export function pushOf({ towards, speed, high, size, room }: { towards: number; speed: number; high: number; size: number; room: Room }): Push {
  const leaves = (PUSHES.each * Math.min(speed, PUSHES.fastest) * clamp(high, 0, 1)) / size;
  const swing = swingOf(leaves, size);
  return room.free.length && swing > TIPS_FROM ? fallTo(towards, size, room) : nudge(towards, size, swing, room);
}
/** She rocks that far, or as far as there is room. Where there is none she rocks aside of it. */
export function nudge(towards: number, size: number, radians: number, { rocks }: Room): Push {
  const near = WAYS.toSorted((one, other) => between(one, towards) - between(other, towards)).slice(0, 5);
  const roomAt = (way: number) => roomAlong(way, rocks);
  const way = near.find((one) => roomAt(one) >= Math.min(radians, ASIDE_FOR)) ?? near.reduce((best, one) => (roomAt(one) > roomAt(best) ? one : best));
  return { towards: way === near[0] ? towards : way, size, leaves: (Math.min(radians, roomAt(way)) * swings(size)) / FIRST_SWING, falls: false, most: roomAt(way) };
}
/** Radians of room that are enough. */
const ASIDE_FOR = 0.15;
const roomAlong = (way: number, rocks: readonly number[]): number => rocks[WAYS.indexOf(way) % rocks.length] ?? 0;
export function fallTo(towards: number, size: number, { rocks, free }: Room): Push {
  const way = nearestTo(towards, free);
  return { towards: way, size, leaves: 0, falls: true, most: roomAlong(way, rocks) };
}
const between = (one: number, other: number): number => Math.abs(Math.atan2(Math.sin(one - other), Math.cos(one - other)));
const nearestTo = (towards: number, free: readonly number[]): number => free.reduce((best, way) => (between(way, towards) < between(best, towards) ? way : best));

/** Nothing is added up from one picture to the next, so a slow telephone shows the same fall. */
export function tumbleAt(push: Push, seconds: number): Tumble {
  const { towards: about, size, leaves, falls } = push;
  if (seconds <= 0 || seconds >= (falls ? SECONDS.fall : SECONDS.rock)) return { about, angle: 0, squash: 0, shakes: 0 };
  if (falls) return { about, ...fallAt(seconds, Math.min(TOO_FAR, push.most)) };
  const w = swings(size);
  const [from, to] = ROCKS.ends;
  const angle = (leaves / w) * Math.exp(-ROCKS.dies * w * seconds) * Math.sin(w * seconds) * (1 - smoothstep(from, to, seconds));
  const t = Math.min(1, seconds / GIVES.for);
  return { about, angle, squash: -GIVES.flat * Math.sin(t * Math.PI * 3) * (1 - t), shakes: 0 };
}
function fallAt(seconds: number, tooFar: number): Omit<Tumble, "about"> {
  const { lies, down, stays, up, shakes } = FALLS;
  const lands = clamp((seconds - down) / LANDS.for, 0, 1);
  const squash = -LANDS.flat * Math.sin(lands * Math.PI);
  if (seconds < down) return { angle: lies * (seconds / down) ** 2, squash, shakes: 0 };
  const rises = (seconds - down - stays) / up;
  if (rises <= 0) return { angle: lies, squash, shakes: 0 };
  if (rises < 1) return { angle: comesUp(rises, tooFar), squash, shakes: 0 };
  const t = clamp((rises - 1) * (up / shakes), 0, 1);
  return { angle: 0, squash, shakes: SHAKES * Math.sin(t * Math.PI * 4) };
}
/** From lying to upright, a little too far, and back: her flat base stops most of it. */
function comesUp(t: number, tooFar: number): number {
  const left = Math.cos(t * Math.PI * 2.5) * (1 - t) ** 2;
  return left > 0 ? FALLS.lies * left : -tooFar * (left / DEEPEST);
}
/** How far that goes below 0 at most. */
const DEEPEST = Math.min(...Array.from({ length: 1001 }, (_, i) => Math.cos((i / 1000) * Math.PI * 2.5) * (1 - i / 1000) ** 2));
/** One squash, and nothing else. */
export const squashAt = (seconds: number): number => (seconds <= 0 || seconds >= LESS.for ? 0 : -LESS.flat * Math.sin((seconds / LESS.for) * Math.PI));
