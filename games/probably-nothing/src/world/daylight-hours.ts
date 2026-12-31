import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { lerp, smoothstep } from "../engine/math.ts";

export type ViewId = "golden" | "sunset" | "dusk" | "moon" | "dawn" | "sunrise" | "morning";

/** What an hour does to photographs of a sunny afternoon, for it to be seen in them. */
interface Look {
  gain: THREE.Color;
  contrast: number;
  /** How much of the colour is left. */
  color: number;
  glowColor: THREE.Color;
  glow: number;
}
const seenIn = (gain: number, tint: string, contrast: number, color: number, glowColor: string, glow: number): Look => ({ gain: new THREE.Color(tint).multiplyScalar(gain), contrast, color, glowColor: new THREE.Color(glowColor), glow });
export const VIEWS: Record<ViewId, Look> = {
  golden: seenIn(1, "#fff4de", 1.12, 1.05, "#ffd58a", 1),
  sunset: seenIn(0.95, "#ffd2a8", 1, 1, "#ff8238", 2.2),
  dusk: seenIn(0.62, "#f2d2d8", 0.85, 0.85, "#ff7a86", 0.5),
  moon: seenIn(0.36, "#92b2ff", 0.8, 0.4, "#a9c4ff", 0.1),
  dawn: seenIn(0.8, "#f2dcd8", 0.88, 0.9, "#ff9d95", 0.8),
  sunrise: seenIn(1.15, "#ffd0a4", 1, 1, "#ff9f55", 2.2),
  morning: seenIn(1.6, "#fff4e0", 1.05, 1.1, "#ffe7bd", 0.6),
};

interface Numbers {
  /** How bright the one window is that can be seen between the trees, a long way off. */
  houseLamp: number;
  /** Sun or moon: how strong, and where in degrees. `side` is from straight ahead, to the right. */
  power: number;
  side: number;
  height: number;
  /** How much of the sun the clouds take as they go by. */
  clouds: number;
  /** How strong the light is through the holes that face away from the sun. */
  skyPower: number;
  /** How much of the light can be seen in the air. */
  haze: number;
  /** Light from nowhere, so that no corner is ever quite black. */
  fill: number;
}
interface Colors {
  /** Everything outside is seen through this. It says how bright it is, too. */
  tint: THREE.Color;
  sun: THREE.Color;
  sky: THREE.Color;
}
/** What the light of one moment is like. Every number and colour can be anywhere between two of these. */
export interface Hour extends Numbers, Colors {
  /** What it makes of the photographs of the wood. Two of them cross over. */
  view: ViewId;
}
const hour = (options: { view: ViewId; exposure: number } & Partial<Numbers> & Pick<Numbers, "power" | "side" | "height"> & Record<keyof Colors, string>): Hour => {
  const { tint, sun, sky, exposure, ...numbers } = options;
  return { houseLamp: 0, clouds: 0, skyPower: 0.8, haze: 1.1, fill: 0.0364, ...numbers, tint: new THREE.Color(tint).multiplyScalar(exposure), sun: new THREE.Color(sun), sky: new THREE.Color(sky) };
};

// The light itself is pale: a room is lit by what it is thrown back from, and would be orange all over. The gold is at
// the edges of the patches, and in `sky`.
export const HOURS = {
  afternoon: hour({ view: "golden", exposure: 1, tint: "#fff4e0", sun: "#ffe4bc", power: 28, side: 62, height: 33, sky: "#ffe0b0", skyPower: 1, haze: 1.8, fill: 0.03 }),
  halfInCloud: hour({ view: "golden", exposure: 0.92, tint: "#fff0e4", sun: "#ffdcb4", power: 28, side: 58, height: 29, clouds: 0.6, sky: "#ffdcc0", skyPower: 1, haze: 1.75, fill: 0.034 }),
  lateGold: hour({ view: "golden", exposure: 1.15, tint: "#ffecce", sun: "#ffd9a2", power: 28, side: 58, height: 27, sky: "#ffd49a", skyPower: 1.1, haze: 1.75, fill: 0.03 }),
  longShadows: hour({ view: "sunset", exposure: 1.1, tint: "#ffeed8", houseLamp: 0.25, sun: "#ffc68c", power: 31, side: 62, height: 24, sky: "#ffc090", skyPower: 0.9, haze: 2, fill: 0.03 }),
  farTooRed: hour({ view: "sunset", exposure: 1.05, tint: "#ffc8a8", houseLamp: 0.5, sun: "#ff8a5c", power: 32, side: 64, height: 23, sky: "#ff9090", skyPower: 0.9, haze: 2, fill: 0.034 }),
  lastRed: hour({ view: "dusk", exposure: 1.05, tint: "#ffd6cc", houseLamp: 0.125, sun: "#ff9f86", power: 26, side: 52, height: 24, sky: "#c89cff", haze: 1.7, fill: 0.034 }),
  breaksThrough: hour({ view: "sunset", exposure: 0.85, tint: "#f0dcd8", houseLamp: 0.125, sun: "#ffd2a4", power: 32, side: 54, height: 27, clouds: 0.7, sky: "#b8c0dc", skyPower: 1, haze: 1.8, fill: 0.036 }),
  coldMoon: hour({ view: "moon", exposure: 1.4, tint: "#e2f2ff", sun: "#cfe4ff", power: 36, side: 64, height: 30, sky: "#7fb0ff", skyPower: 0.7, haze: 2.6, fill: 0.034 }),
  windyNight: hour({ view: "moon", exposure: 1.1, tint: "#dcd8ff", houseLamp: 0.125, sun: "#c0ccff", power: 28, side: 50, height: 35, clouds: 0.3, sky: "#8c92e8", skyPower: 0.7, haze: 2.1, fill: 0.034 }),
  greyEarlySun: hour({ view: "dawn", exposure: 0.95, tint: "#e4e6f0", houseLamp: 0.125, sun: "#f4e8dc", power: 28, side: -50, height: 30, clouds: 0.35, sky: "#c0cae0", skyPower: 1.3, haze: 1.7, fill: 0.05 }),
  beforeSunrise: hour({ view: "dawn", exposure: 0.95, tint: "#ffd6dc", houseLamp: 0.125, sun: "#ffc2b2", power: 20, side: -54, height: 26, sky: "#e0b8e8", skyPower: 0.9, haze: 2.0 }),
  sunrise: hour({ view: "sunrise", exposure: 1.05, tint: "#ffecd8", houseLamp: 0.5, sun: "#ffd6a6", power: 28, side: -60, height: 25, sky: "#ffd0c0", skyPower: 1, haze: 1.75, fill: 0.034 }),
  morning: hour({ view: "morning", exposure: 1.15, tint: "#fff8ea", sun: "#ffdca2", power: 32, side: -62, height: 32, sky: "#fff0d8", skyPower: 1.2, haze: 2.1, fill: 0.034 }),
} satisfies Record<string, Hour>;
/** Which way the light goes on a straight line: from the right for a `side` above 0, down, and towards the rider. Both are in degrees. */
export function lightWay({ side, height }: Pick<Numbers, "side" | "height">, into = new THREE.Vector3()): THREE.Vector3 {
  const [turn, up] = [THREE.MathUtils.degToRad(side), THREE.MathUtils.degToRad(height)];
  return into.set(-Math.sin(turn) * Math.cos(up), -Math.sin(up), Math.cos(turn) * Math.cos(up));
}
export type HourId = keyof typeof HOURS;

/** What the sun does from a hall on, to go with the story there. */
export interface Beat {
  hall: number;
  hour: HourId;
  /** 0 to 1: a cloud that stands before the sun until the next beat. */
  cover: number;
}
const beat = (hall: number, hour: HourId, cover = 0): Beat => ({ hall, hour, cover });
/** The sun comes in nearly everywhere, and on two rides it is the moon. Clouds come where money goes, and leave with it. A lamp in a window far off between the trees says how late it is. */
export const BEATS: Record<ChapterId | "morning", readonly [Beat, ...Beat[]]> = {
  genesis: [beat(0, "afternoon"), beat(5, "afternoon", 0.5), beat(7, "lateGold")],
  dao: [beat(0, "halfInCloud"), beat(2, "halfInCloud", 0.6), beat(4, "halfInCloud", 0.3), beat(7, "lateGold")],
  kitties: [beat(0, "lateGold"), beat(7, "longShadows")],
  defi: [beat(0, "lateGold"), beat(4, "longShadows"), beat(8, "longShadows", 0.3)],
  jpegs: [beat(0, "longShadows"), beat(4, "longShadows", 0.3), beat(7, "farTooRed")],
  peg: [beat(0, "lastRed"), beat(3, "lastRed", 0.3), beat(6, "lastRed", 0.6), beat(7, "longShadows")],
  merge: [beat(0, "sunrise"), beat(7, "morning")],
  halt: [beat(0, "breaksThrough"), beat(4, "breaksThrough", 0.6), beat(6, "breaksThrough", 0.3), beat(7, "longShadows")],
  weekend: [beat(0, "greyEarlySun", 0.2), beat(1, "greyEarlySun", 0.6), beat(3, "greyEarlySun", 0.3), beat(8, "sunrise")],
  letters: [beat(0, "coldMoon"), beat(6, "windyNight", 0.3), beat(7, "coldMoon")],
  head: [beat(0, "windyNight"), beat(9, "coldMoon")],
  locks: [beat(0, "beforeSunrise"), beat(7, "sunrise")],
  morning: [beat(0, "sunrise"), beat(6, "morning")],
  // A day off the calendar has eight halls, and so has nearly everything that somebody looks up.
  dyor: [beat(0, "afternoon"), beat(7, "lateGold")],
};
export type DaylightChapter = keyof typeof BEATS;
/** The one that a hall is in. */
export const beatIn = (chapter: DaylightChapter, hall: number): Beat => BEATS[chapter].findLast((each) => each.hall <= hall) ?? BEATS[chapter][0];
/** The wall that the sun is behind: 1 is on the right. It stays behind it for a whole ride. */
export const sunnySide = (chapter: DaylightChapter): -1 | 1 => (HOURS[BEATS[chapter][0].hour].side > 0 ? 1 : -1);

/** Here the lamp far off goes dim, as a share of the way, and comes back. */
const DIPS: Partial<Record<DaylightChapter, { at: number; for: number; to: number }>> = { merge: { at: 0.36, for: 0.09, to: 0.2 } };
export function lampLevel(chapter: DaylightChapter, along: number): number {
  const dip = DIPS[chapter];
  return dip ? lerp(dip.to, 1, smoothstep(0.25, 1, Math.abs(along - dip.at) / dip.for)) : 1;
}

const NUMBERS = ["houseLamp", "power", "side", "height", "clouds", "skyPower", "haze", "fill"] as const satisfies readonly (keyof Numbers)[];
const COLORS = ["tint", "sun", "sky"] as const satisfies readonly (keyof Colors)[];
/** The two views of a moment, and how far it is from the first to the second. */
export interface Moment extends Numbers, Colors {
  views: [ViewId, ViewId];
  mix: number;
}
export function momentAt(hour: Hour): Moment {
  const { view, ...rest } = hour;
  const moment: Moment = { ...rest, views: [view, view], mix: 0 };
  for (const name of COLORS) moment[name] = hour[name].clone();
  return moment;
}
export function between(from: Hour, to: Hour, t: number, into: Moment): Moment {
  for (const name of NUMBERS) into[name] = lerp(from[name], to[name], t);
  for (const name of COLORS) into[name].lerpColors(from[name], to[name], t);
  [into.views[0], into.views[1]] = [from.view, to.view];
  into.mix = from.view === to.view ? 0 : t;
  return into;
}
/** Makes `into` the same moment. */
export function copied({ views, mix, ...from }: Moment, into: Moment): Moment {
  for (const name of NUMBERS) into[name] = from[name];
  for (const name of COLORS) into[name].copy(from[name]);
  [into.views[0], into.views[1]] = views;
  into.mix = mix;
  return into;
}
/** What a moment looks like if it stays as it is. Of two views it keeps the one that there is more of. */
export function frozen(moment: Moment): Hour {
  const { views, mix, ...rest } = moment;
  const hour: Hour = { ...rest, view: views[mix < 0.5 ? 0 : 1] };
  for (const name of COLORS) hour[name] = moment[name].clone();
  return hour;
}
