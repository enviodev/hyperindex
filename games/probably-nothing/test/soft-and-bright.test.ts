import * as THREE from "three";
import { expect, test } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { HallPlan } from "../src/world/hall-plan.ts";
import { STYLES, type StyleId } from "../src/world/looks.ts";
import { warmUp } from "../src/world/tunnel.ts";

const styles = Object.keys(STYLES) as StyleId[];
const RIDES: Partial<Record<StyleId, string>> = { nursery: "genesis", courthouse: "dao", wool: "kitties", market: "defi", theatre: "jpegs", towers: "peg", winter: "merge", makeBelieve: "halt", bank: "weekend", cutouts: "letters", unfinished: "head", lightsOn: "locks", morning: "morning" };
const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
const halls = Array.from({ length: 44 }, (_, index) => index);

/** From 0 for black to 100 for white, as an eye sees it. */
function lightness(color: THREE.Color): number {
  const luminance = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
  return luminance > 0.008856 ? 116 * Math.cbrt(luminance) - 16 : 903.3 * luminance;
}

test("no paint in any hall is dark, only ink, eyes and holes are", () => {
  const gloomy = styles.flatMap((id) => {
    const style = STYLES[id];
    const placed = halls.flatMap((index) => {
      const plan = new HallPlan({ data: block(46147 + index), index, along: index / 43, open: false, quiet: false, claimed: false, walked: false, sunny: 1, shelved: [{ side: 1, bay: 0 }], kept: style.keptBays(index), taken: [] }, style);
      style.build(plan);
      return plan.placed;
    });
    return [...new Set(placed.filter(({ part, color }) => part !== "sticker" && lightness(color) < 38).map(({ part, color }) => `${id}: ${part} #${color.getHexString()}`))];
  });
  expect(gloomy).toEqual([]);
});

test("a lamp that comes on only ever gets brighter, for nothing here may flash", () => {
  const seen = Array.from({ length: 200 }, (_, i) => warmUp(i / 100));
  expect({ first: seen[0], last: seen.at(-1), dips: seen.filter((level, i) => level < (seen[i - 1] ?? 0)) }).toEqual({ first: 0, last: 1, dips: [] });
});

test("no sign is put up in a hall that has a job in it", () => {
  const inTheWay = styles.flatMap((id) => {
    const ride = RIDES[id];
    if (!ride) return [];
    const claimed = jobsFor(ride).flatMap((make) => {
      const [from, to] = make().claims;
      return halls.filter((hall) => hall >= from && hall <= to);
    });
    return claimed.filter((hall) => STYLES[id].keptBays(hall).length > 0).map((hall) => `${ride} ${hall}`);
  });
  expect(inTheWay).toEqual([]);
});
