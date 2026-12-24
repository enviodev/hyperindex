import { describe, expect, test } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { HallPlan, type HallSite } from "../src/world/hall-plan.ts";
import { STYLES, type StyleId } from "../src/world/looks.ts";

const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
function build(styleId: StyleId, index: number, more: Partial<HallSite> = {}): HallPlan {
  const style = STYLES[styleId];
  const plan = new HallPlan({ data: block(46147 + index), index, along: index / 40, open: false, claimed: false, shelved: [{ side: 1, bay: 0 }], taken: [], ...more }, style);
  style.build(plan);
  return plan;
}
const styles = Object.keys(STYLES) as StyleId[];

describe.each(styles)("%s", (style) => {
  test("builds a block the same way every time", () => {
    expect(build(style, 3).placed).toEqual(build(style, 3).placed);
  });
  test("has holes in most halls, each inside its own hall", () => {
    const halls = Array.from({ length: 40 }, (_, index) => build(style, index).openings);
    const astray = halls.flat().filter(({ hall, z, width }) => z + width / 2 > -hall * HALL_LENGTH + 0.01 || z - width / 2 < -(hall + 1) * HALL_LENGTH - 0.01);
    expect({ enough: halls.filter((openings) => openings.length > 0).length >= 25, tooMany: halls.filter((openings) => openings.length > 4).length, astray }).toEqual({ enough: true, tooMany: 0, astray: [] });
  });
  test("leaves the floor beside the track to whoever claims the hall", () => {
    const floor = new Set(["floor", "rug", "feltFloor", "paperFloor", "runner", "denimRunner", "track", "yarnRails", "sleepers", "sticker"]);
    const inTheWay = Array.from({ length: 40 }, (_, index) => build(style, index, { claimed: true }).placed)
      .flat()
      .filter(({ part, matrix }) => !floor.has(part) && Math.abs(matrix.elements[12]!) < 1.6 && matrix.elements[13]! < 2.6 && !/arch|paper\d/i.test(part))
      .map(({ part }) => part);
    expect(inTheWay).toEqual([]);
  });
});
