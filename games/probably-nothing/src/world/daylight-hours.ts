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
  /** Where the sun or the moon stands in the pictures, in degrees. */
  sunAt: THREE.Vector2;
}
const seenIn = (gain: number, tint: string, contrast: number, color: number, glowColor: string, glow: number, side: number, up: number): Look => ({ gain: new THREE.Color(tint).multiplyScalar(gain), contrast, color, glowColor: new THREE.Color(glowColor), glow, sunAt: new THREE.Vector2(side, up) });
export const VIEWS: Record<ViewId, Look> = {
  golden: seenIn(1.35, "#ffe2b4", 1.05, 1.05, "#ffb45e", 2, 56, 17),
  sunset: seenIn(0.95, "#ffb482", 0.95, 1, "#ff8238", 2.2, 60, 7),
  dusk: seenIn(0.55, "#e8a8c4", 0.75, 0.8, "#ff7a86", 0.5, 58, 4),
  moon: seenIn(0.36, "#92b2ff", 0.8, 0.4, "#a9c4ff", 0.1, 52, 32),
  dawn: seenIn(0.6, "#e6c8dc", 0.68, 0.7, "#ff9d95", 0.8, -58, 5),
  sunrise: seenIn(1.15, "#ffd0a4", 1, 1, "#ff9f55", 2.2, -60, 9),
  morning: seenIn(1.6, "#fff4e0", 1.05, 1.1, "#ffe7bd", 0.6, -118, 34),
};

interface Numbers {
  /** How bright the paper of the window's curtains is, and whatever else the sky lights in the room. */
  bright: number;
  /** How many of the windows of the house are lit, as a share. An eighth is one. */
  windows: number;
  /** The strings of lamps in the garden, and the one at the gate that swings. */
  gardenLamps: number;
  gateLamp: number;
  /** From the chimney. */
  smoke: number;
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
  curtain: THREE.Color;
  /** What is in the room itself, against the light. */
  room: THREE.Color;
  sun: THREE.Color;
  sky: THREE.Color;
}
/** What the light of one moment is like. Every number and colour can be anywhere between two of these. */
export interface Hour extends Numbers, Colors {
  /** The picture of the garden. Two of them cross over. */
  view: ViewId;
}
const hour = (options: { view: ViewId; exposure: number } & Partial<Numbers> & Pick<Numbers, "power" | "side" | "height"> & Record<keyof Colors, string>): Hour => {
  const { tint, curtain, room, sun, sky, exposure, ...numbers } = options;
  const [low, high] = [new THREE.Color(room), new THREE.Color(tint).multiplyScalar(exposure)];
  return { bright: exposure, windows: 0, gardenLamps: 0, gateLamp: 0, smoke: 0, clouds: 0, skyPower: 0.8, haze: 1.1, fill: 0.0364, ...numbers, tint: high, room: low, curtain: new THREE.Color(curtain), sun: new THREE.Color(sun), sky: new THREE.Color(sky) };
};

// The light itself is pale: a room is lit by what it is thrown back from, and would be orange all over. The gold is at
// the edges of the patches, and in `sky`.
export const HOURS = {
  afternoon: hour({ view: "golden", exposure: 1, tint: "#fff4e0", curtain: "#ffe2b4", room: "#5e3a22", sun: "#ffe4bc", power: 28, side: 62, height: 33, sky: "#ffe0b0", skyPower: 1, haze: 1.3, fill: 0.03 }),
  halfInCloud: hour({ view: "golden", exposure: 0.92, tint: "#fff0e4", curtain: "#ffdcb8", room: "#56352a", sun: "#ffdcb4", power: 28, side: 58, height: 29, clouds: 0.6, sky: "#ffdcc0", skyPower: 1, haze: 1.25, fill: 0.034 }),
  lateGold: hour({ view: "golden", exposure: 1.15, tint: "#ffecce", curtain: "#ffd89c", room: "#643c20", sun: "#ffd9a2", power: 28, side: 58, height: 27, sky: "#ffd49a", skyPower: 1.1, haze: 1.2, fill: 0.03 }),
  longShadows: hour({ view: "sunset", exposure: 1.1, tint: "#ffdcb8", curtain: "#ffbe80", room: "#58301e", gardenLamps: 0.3, windows: 0.25, sun: "#ffc68c", power: 28, side: 62, height: 24, sky: "#ffc090", skyPower: 0.9, haze: 1.2, fill: 0.03 }),
  farTooRed: hour({ view: "sunset", exposure: 1.05, tint: "#ff9c86", curtain: "#ff7450", room: "#541c1c", gardenLamps: 0.85, windows: 0.5, sun: "#ff8a5c", power: 32, side: 64, height: 23, sky: "#ff9090", skyPower: 0.9, haze: 1.25, fill: 0.034 }),
  lastRed: hour({ view: "dusk", exposure: 1.05, tint: "#ffb4ae", curtain: "#ff8a86", room: "#451a30", gardenLamps: 0.5, windows: 0.125, sun: "#ff9f86", power: 26, side: 52, height: 24, sky: "#c89cff", haze: 1.3, fill: 0.034 }),
  breaksThrough: hour({ view: "sunset", exposure: 0.85, tint: "#f0dcd8", curtain: "#ffcfa6", room: "#40302e", windows: 0.125, sun: "#ffd2a4", power: 32, side: 54, height: 27, clouds: 0.86, sky: "#b8c0dc", skyPower: 1, haze: 1.35, fill: 0.036 }),
  coldMoon: hour({ view: "moon", exposure: 1.4, tint: "#e2f2ff", curtain: "#a4c8ff", room: "#152448", sun: "#cfe4ff", power: 30, side: 74, height: 40, sky: "#7fb0ff", skyPower: 0.7, haze: 1.5, fill: 0.034 }),
  windyNight: hour({ view: "moon", exposure: 1.1, tint: "#dcd8ff", curtain: "#8c98e0", room: "#1e2044", gateLamp: 1, windows: 0.125, sun: "#c0ccff", power: 17, side: 50, height: 35, clouds: 0.5, sky: "#8c92e8", skyPower: 0.7, haze: 1.35, fill: 0.034 }),
  greyEarlySun: hour({ view: "dawn", exposure: 0.95, tint: "#e4e6f0", curtain: "#d8dcea", room: "#34363f", windows: 0.125, sun: "#f4e8dc", power: 22, side: -50, height: 30, clouds: 0.35, sky: "#c0cae0", skyPower: 1.3, haze: 1.4, fill: 0.05 }),
  beforeSunrise: hour({ view: "dawn", exposure: 0.95, tint: "#ffd6dc", curtain: "#ffb6b0", room: "#40283a", gardenLamps: 0.12, windows: 0.125, sun: "#ffc2b2", power: 12, side: -54, height: 26, sky: "#e0b8e8", skyPower: 0.9, haze: 1.2 }),
  sunrise: hour({ view: "sunrise", exposure: 1.05, tint: "#ffecd8", curtain: "#ffd0a0", room: "#5a3626", windows: 0.5, smoke: 0.8, sun: "#ffd6a6", power: 28, side: -60, height: 25, sky: "#ffd0c0", skyPower: 1, haze: 1.25, fill: 0.034 }),
  morning: hour({ view: "morning", exposure: 1.15, tint: "#fff8ea", curtain: "#fff0d0", room: "#6e503a", smoke: 1, sun: "#ffeccc", power: 28, side: -62, height: 34, sky: "#fff0d8", skyPower: 1.2, haze: 0.55, fill: 0.045 }),
} satisfies Record<string, Hour>;
export type HourId = keyof typeof HOURS;

interface Passage {
  from: HourId;
  to: HourId;
  /** The lamps go dim here, as a share of the way, and come back. */
  dip?: { at: number; for: number; to: number };
}
/** The sun comes in nearly everywhere, and twice it is the moon. The house stays where it is, and says how everybody felt that year. */
export const PASSAGES: Record<ChapterId | "morning", Passage> = {
  genesis: { from: "afternoon", to: "afternoon" },
  dao: { from: "halfInCloud", to: "halfInCloud" },
  kitties: { from: "lateGold", to: "lateGold" },
  defi: { from: "lateGold", to: "longShadows" },
  jpegs: { from: "longShadows", to: "farTooRed" },
  peg: { from: "lastRed", to: "lastRed" },
  merge: { from: "sunrise", to: "sunrise", dip: { at: 0.36, for: 0.09, to: 0.2 } },
  halt: { from: "breaksThrough", to: "breaksThrough" },
  weekend: { from: "greyEarlySun", to: "greyEarlySun" },
  letters: { from: "coldMoon", to: "coldMoon" },
  head: { from: "windyNight", to: "windyNight" },
  locks: { from: "beforeSunrise", to: "beforeSunrise" },
  morning: { from: "sunrise", to: "morning" },
  dyor: { from: "afternoon", to: "lateGold" },
};
export type DaylightChapter = keyof typeof PASSAGES;
/** The wall that the sun is behind: 1 is on the right. It stays behind it for a whole ride. */
export const sunnySide = (chapter: DaylightChapter): -1 | 1 => (HOURS[PASSAGES[chapter].from].side > 0 ? 1 : -1);

const NUMBERS = ["bright", "windows", "gardenLamps", "gateLamp", "smoke", "power", "side", "height", "clouds", "skyPower", "haze", "fill"] as const satisfies readonly (keyof Numbers)[];
const COLORS = ["tint", "curtain", "room", "sun", "sky"] as const satisfies readonly (keyof Colors)[];
/** The two pictures of a moment, and how far it is from the first to the second. */
export interface Moment extends Numbers, Colors {
  views: [ViewId, ViewId];
  mix: number;
  /** What a passage does to all of its lamps. */
  lampLevel: number;
}
export function momentAt(hour: Hour): Moment {
  const { view, ...rest } = hour;
  const moment: Moment = { ...rest, views: [view, view], mix: 0, lampLevel: 1 };
  for (const name of COLORS) moment[name] = hour[name].clone();
  return moment;
}
export function between(from: Hour, to: Hour, t: number, into: Moment): Moment {
  for (const name of NUMBERS) into[name] = lerp(from[name], to[name], t);
  for (const name of COLORS) into[name].lerpColors(from[name], to[name], t);
  into.views = [from.view, to.view];
  into.mix = from.view === to.view ? 0 : t;
  into.lampLevel = 1;
  return into;
}
/** `along` is 0 at the start of a chapter's ride and 1 at its end. */
export function momentOf(chapter: DaylightChapter, along: number, into: Moment): Moment {
  const { from, to, dip } = PASSAGES[chapter];
  between(HOURS[from], HOURS[to], smoothstep(0, 1, along), into);
  if (dip) into.lampLevel = lerp(dip.to, 1, smoothstep(0.25, 1, Math.abs(along - dip.at) / dip.for));
  return into;
}
/** What a moment looks like if it stays as it is. Of two pictures it keeps the one that can be seen best. */
export function frozen(moment: Moment): Hour {
  const { views, mix, lampLevel: _, ...rest } = moment;
  const hour: Hour = { ...rest, view: views[mix < 0.5 ? 0 : 1] };
  for (const name of COLORS) hour[name] = moment[name].clone();
  return hour;
}
