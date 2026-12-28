import { JOKE_TOYS, type JokeToy } from "./joke-toys.ts";
import type { Thing } from "./looks.ts";

const PAINTS = ["#ee8a7a", "#7fc4ae", "#7fb8dc", "#f7cf7a", "#f5b0b8"] as const;
const ownToys = Object.fromEntries((Object.keys(JOKE_TOYS) as JokeToy[]).map((joke): [string, Thing] => [joke, { shape: { joke }, scale: 1.05, colors: PAINTS }])) as Record<JokeToy, Thing>;

/** What a joke may hang on, besides what stands for a kind of record: see `THINGS`. */
export const JOKE_THINGS = {
  ...ownToys,
  swag: { shape: { joke: "swag" }, scale: 1.05, colors: ["#e4cfa4"] },
  cookieJar: { shape: { joke: "cookieJar" }, scale: 1.15, colors: ["#8fc9d8", "#7fc4ae"] },
  basket: { shape: { joke: "basket" }, scale: 1.05, colors: ["#d9a871"] },
  toyHouse: { shape: { joke: "toyHouse" }, scale: 1.15, colors: ["#fff1d6"] },
  beanstalk: { shape: { joke: "beanstalk" }, scale: 0.94, colors: PAINTS },
  bossChair: { shape: { joke: "bossChair" }, scale: 1, colors: PAINTS },
  brokenPot: { shape: { joke: "brokenPot" }, scale: 1.1, colors: ["#7fb8dc"] },
  abacus: { shape: { part: "abacus" }, scale: 1.05 },
  alarmClock: { shape: { part: "alarmClock" }, scale: 1 },
  laptop: { shape: { part: "laptop" }, scale: 1 },
  mug: { shape: { part: "mug" }, scale: 0.72, colors: PAINTS },
  coin: { shape: { part: "coin" }, scale: 1.3, colors: ["#f2bd3c"] },
  dice: { shape: { part: "dice" }, scale: 1.2, colors: PAINTS },
  fan: { shape: { part: "fan" }, scale: 1.05, colors: PAINTS },
  gavel: { shape: { part: "gavel" }, scale: 1.2, colors: ["#a9714a"] },
  jamJar: { shape: { part: "jamJar" }, scale: 1.4, colors: ["#f2bd3c"] },
  padlock: { shape: { part: "padlock" }, scale: 1.25, colors: ["#f0b84a", "#ee8a7a"] },
  paintPot: { shape: { part: "paintPot" }, scale: 1.1, colors: PAINTS },
  pocketWatch: { shape: { part: "pocketWatch" }, scale: 1.1, colors: ["#f0b84a"] },
  rocket: { shape: { part: "rocket" }, scale: 1.1, colors: ["#fff1d6"] },
  scales: { shape: { part: "scales" }, scale: 1.1, colors: ["#f7cf7a"] },
  snowGlobe: { shape: { part: "snowGlobe" }, scale: 1.25, colors: PAINTS },
  stamp: { shape: { part: "stamp" }, scale: 1.35, colors: PAINTS },
  teapot: { shape: { part: "teapot" }, scale: 1.2, colors: PAINTS },
  torch: { shape: { part: "torch" }, scale: 1.3, colors: ["#f7cf4a"] },
  toyBoat: { shape: { part: "toyBoat" }, scale: 1, colors: PAINTS },
  toyCar: { shape: { part: "toyCar" }, scale: 1.1, colors: ["#f7cf4a"] },
  toyTelephone: { shape: { part: "toyTelephone" }, scale: 1.3, colors: ["#7fb8dc", "#7fc4ae"] },
  trumpet: { shape: { part: "trumpet" }, scale: 1.05, colors: ["#f0b84a"] },
  whisk: { shape: { part: "whisk" }, scale: 1.1, colors: PAINTS },
  bananas: { shape: { model: "bananas" }, scale: 1.1 },
  bread: { shape: { model: "hamburger_buns" }, scale: 1.5 },
  croissant: { shape: { model: "croissant" }, scale: 2.4 },
  duck: { shape: { model: "rubber_duck_toy" }, scale: 1.1 },
  elephant: { shape: { model: "carved_wooden_elephant" }, scale: 1.6 },
  yams: { shape: { model: "sweet_potato" }, scale: 3.6, turn: 0.6 },
} as const satisfies Record<string, Thing>;
export type JokeThing = keyof typeof JOKE_THINGS;
export const isJokeThing = (name: string): name is JokeThing => Object.hasOwn(JOKE_THINGS, name);
