import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { lerp, smoothstep } from "../engine/math.ts";

export type ViewId = "golden" | "sunset" | "dusk" | "blue" | "moon" | "dawn" | "sunrise" | "morning";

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

export const HOURS = {
  afternoon: hour({ view: "golden", exposure: 1, tint: "#fff4e0", curtain: "#ffd9a0", room: "#6b3a1c", sun: "#ffc680", power: 19.5, side: 62, height: 33, sky: "#ffe0b0", skyPower: 1, haze: 1.45, fill: 0.0448 }),
  halfInCloud: hour({ view: "golden", exposure: 0.86, tint: "#fff0e4", curtain: "#ffd0a0", room: "#5e3522", sun: "#ffb46c", power: 18, side: 58, height: 28, clouds: 0.6, sky: "#ffdcc0", skyPower: 1, fill: 0.0448 }),
  lateGold: hour({ view: "golden", exposure: 1.3, tint: "#ffe9c4", curtain: "#ffcc80", room: "#74401a", sun: "#ffb24e", power: 25.5, side: 58, height: 27, sky: "#ffd490", skyPower: 1.1, haze: 1.2, fill: 0.0504 }),
  longShadows: hour({ view: "sunset", exposure: 1.1, tint: "#ffdcb8", curtain: "#ffae62", room: "#5e2c18", gardenLamps: 0.3, windows: 0.25, sun: "#ff9040", power: 21, side: 55, height: 22, sky: "#ffc090", skyPower: 0.9, haze: 1.2, fill: 0.042 }),
  farTooRed: hour({ view: "sunset", exposure: 1.05, tint: "#ff9c86", curtain: "#ff7450", room: "#541c1c", gardenLamps: 0.85, windows: 0.5, sun: "#ff5a30", power: 14, side: 53, height: 21, sky: "#ff9090", skyPower: 0.9, haze: 1.25, fill: 0.0392 }),
  lastRed: hour({ view: "dusk", exposure: 0.95, tint: "#ffa8a8", curtain: "#ff7a78", room: "#451a30", gardenLamps: 1, windows: 0.75, sun: "#ff6a5c", power: 9, side: 52, height: 24, sky: "#ff94c0", haze: 1.25 }),
  oneWindow: hour({ view: "blue", exposure: 1.5, tint: "#ffffff", curtain: "#8ea8ff", room: "#1c2450", windows: 0.125, sun: "#96b2ff", power: 4.5, side: 50, height: 33, sky: "#7fa0ff", haze: 1.3 }),
  firstStars: hour({ view: "blue", exposure: 1.2, tint: "#e4ecff", curtain: "#86a4ff", room: "#1a2452", windows: 0.625, gardenLamps: 0.12, sun: "#a8c4ff", power: 5.4, side: 48, height: 37, sky: "#7a9cff", haze: 1.35 }),
  cloudedMoon: hour({ view: "moon", exposure: 1.2, tint: "#e6e4ff", curtain: "#93a8f0", room: "#1c2248", windows: 0.125, sun: "#aebdf4", power: 5.7, side: 50, height: 36, clouds: 0.65, sky: "#8090ee", skyPower: 0.65, haze: 1.4 }),
  greyBeforeDawn: hour({ view: "dawn", exposure: 0.7, tint: "#cfdcff", curtain: "#aebcde", room: "#2c3044", windows: 0.125, sun: "#b9c8ee", power: 4.5, side: -50, height: 32, sky: "#aab8e0", haze: 1.35 }),
  coldMoon: hour({ view: "moon", exposure: 1.3, tint: "#e2f2ff", curtain: "#a4c8ff", room: "#152448", sun: "#bcdcff", power: 6.9, side: 44, height: 40, sky: "#7fb0ff", skyPower: 0.6, haze: 1.5 }),
  windyNight: hour({ view: "moon", exposure: 0.9, tint: "#dcd8ff", curtain: "#8c98e0", room: "#1e2044", gateLamp: 1, windows: 0.125, sun: "#a4b2f0", power: 4.5, side: 50, height: 36, clouds: 0.4, sky: "#8c92e8", skyPower: 0.65, haze: 0.95 }),
  beforeSunrise: hour({ view: "dawn", exposure: 0.95, tint: "#ffd6dc", curtain: "#ffb6b0", room: "#40283a", gardenLamps: 0.12, windows: 0.125, sun: "#ffb0a4", power: 6.6, side: -54, height: 26, sky: "#e0b8e8", skyPower: 0.8, haze: 1 }),
  sunrise: hour({ view: "sunrise", exposure: 1.05, tint: "#ffecd8", curtain: "#ffc48a", room: "#5e3320", windows: 0.5, smoke: 0.8, sun: "#ffad5c", power: 19.5, side: -60, height: 25, sky: "#ffd0b0", skyPower: 1, haze: 1.25, fill: 0.0448 }),
  morning: hour({ view: "morning", exposure: 1.15, tint: "#fff8ea", curtain: "#fff0d0", room: "#7a5230", smoke: 1, sun: "#ffe0ac", power: 22.5, side: -62, height: 34, sky: "#fff0d8", skyPower: 1.2, haze: 1.05, fill: 0.056 }),
} satisfies Record<string, Hour>;
export type HourId = keyof typeof HOURS;

interface Passage {
  from: HourId;
  to: HourId;
  /** The lamps go dim here, as a share of the way, and come back. */
  dip?: { at: number; for: number; to: number };
}
/** One evening, one night and one morning. The house stays where it is, and says how everybody felt that year. */
export const PASSAGES: Record<ChapterId | "morning", Passage> = {
  genesis: { from: "afternoon", to: "afternoon" },
  dao: { from: "halfInCloud", to: "halfInCloud" },
  kitties: { from: "lateGold", to: "lateGold" },
  defi: { from: "lateGold", to: "longShadows" },
  jpegs: { from: "farTooRed", to: "lastRed" },
  peg: { from: "oneWindow", to: "oneWindow" },
  merge: { from: "firstStars", to: "firstStars", dip: { at: 0.36, for: 0.09, to: 0.2 } },
  halt: { from: "cloudedMoon", to: "cloudedMoon" },
  weekend: { from: "greyBeforeDawn", to: "greyBeforeDawn" },
  letters: { from: "coldMoon", to: "coldMoon" },
  head: { from: "windyNight", to: "windyNight" },
  locks: { from: "beforeSunrise", to: "beforeSunrise" },
  morning: { from: "sunrise", to: "morning" },
  dyor: { from: "afternoon", to: "lateGold" },
};
export type DaylightChapter = keyof typeof PASSAGES;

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
