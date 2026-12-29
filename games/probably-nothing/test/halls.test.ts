import { Vector3 } from "three";
import { describe, expect, test } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { bayZ, HallPlan, type HallSite, SHELF_TOPS, SHELF_X, TAG, tagBefore } from "../src/world/hall-plan.ts";
import { SOLD, STYLES, type StyleId } from "../src/world/looks.ts";
import { decalCell } from "../src/world/prints.ts";
import { RULER_THICK, SHELF_DEEP, shelfSag, SHELF_THICK } from "../src/world/toys.ts";

const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
function build(styleId: StyleId, index: number, more: Partial<HallSite> = {}): HallPlan {
  const style = STYLES[styleId];
  const plan = new HallPlan({ data: block(46147 + index), index, along: index / 40, open: false, quiet: false, claimed: false, walked: false, sunny: 1, shelved: [{ side: 1, bay: 0 }], kept: style.keptBays(index), taken: [], ...more }, style);
  style.build(plan);
  return plan;
}
const styles = Object.keys(STYLES) as StyleId[];

test("a sign on a shelf stands before the very thing that it is about, and nothing else is next to that", () => {
  const signs = Object.entries(SOLD) as [keyof typeof SOLD, (typeof SOLD)[keyof typeof SOLD]][];
  const cells = new Map(signs.map(([sign]) => [String(decalCell(sign)), sign]));
  const seen = new Set<string>();
  const wrong = styles.flatMap((style) => Array.from({ length: 40 }, (_, index) => build(style, index)).flatMap(({ placed, start }) => placed.flatMap(({ extra, matrix }) => {
    const sign = cells.get(String(extra));
    if (!sign) return [];
    seen.add(sign);
    const at = new Vector3().setFromMatrixPosition(matrix);
    const behind = placed.filter(({ part, matrix: other }) => {
      const it = new Vector3().setFromMatrixPosition(other);
      return !/shelf|Shelf|dowel|sticker|Sticker/.test(part) && Math.abs(it.x - at.x) < SHELF_DEEP && Math.abs(it.z - at.z) < 0.25 && it.y > at.y && it.y < at.y + 0.6;
    }).map(({ part }) => part);
    return String(behind) === SOLD[sign] ? [] : [`${style} ${Math.round(-start / HALL_LENGTH)}: ${sign} is before ${behind.join(", ") || "nothing"}`];
  })));
  expect({ wrong, neverShown: signs.map(([sign]) => sign).filter((sign) => !seen.has(sign)) }).toEqual({ wrong: [], neverShown: [] });
});

test("a sign on a shelf never hangs before the thing that the joke of the hall is about, which has the first place, nor behind the arch", () => {
  const cells = new Set(Object.keys(SOLD).map((sign) => String(decalCell(sign as keyof typeof SOLD))));
  const shelved = [{ side: 1, bay: 2 }, { side: -1, bay: 1 }, { side: 1, bay: 3 }, { side: -1, bay: 0 }] as const;
  const wrong = styles.flatMap((style) => Array.from({ length: 40 }, (_, index) => build(style, index, { shelved })).flatMap(({ placed, start }, index) => placed.filter(({ extra }) => cells.has(String(extra))).flatMap(({ matrix }) => {
    const { x, z } = new Vector3().setFromMatrixPosition(matrix);
    const isAt = (bay: number, side: number) => Math.sign(x) === side && Math.abs(start - z - bayZ(bay)) < 0.8;
    return isAt(2, 1) || isAt(0, 1) || isAt(0, -1) ? [`${style} ${index}`] : [];
  })));
  expect(wrong).toEqual([]);
});

test("the board beside the thing that somebody looks for is full of toys, and the thing has its own to itself", () => {
  const on = (free?: 1 | 2) => {
    const { placed, start } = build("market", 3, { shelved: [{ side: 1, bay: 2, ...(free && { free }) }] });
    const heights = placed.filter(({ part }) => !/shelf|dowel|sticker/i.test(part)).map(({ matrix }) => new Vector3().setFromMatrixPosition(matrix)).filter(({ x, z }) => Math.abs(x - SHELF_X) < 0.15 && Math.abs(start - z - bayZ(2)) < 0.6).map(({ y }) => y);
    return SHELF_TOPS.slice(1, 3).map((top) => heights.filter((y) => Math.abs(y - top) < 0.15).length);
  };
  expect([on(), on(1), on(2)]).toEqual([[0, 0], [4, 0], [0, 4]]);
});

describe.each(styles)("%s", (style) => {
  test("builds a block the same way every time", () => {
    expect(build(style, 3).placed).toEqual(build(style, 3).placed);
  });
  test("has holes in most halls, each inside its own hall", () => {
    const halls = Array.from({ length: 40 }, (_, index) => build(style, index).openings);
    const astray = halls.flat().filter(({ hall, z, width }) => z + width / 2 > -hall * HALL_LENGTH + 0.01 || z - width / 2 < -(hall + 1) * HALL_LENGTH - 0.01);
    expect({ enough: halls.filter((openings) => openings.length > 0).length >= 25, tooMany: halls.filter((openings) => openings.length > 8).length, astray }).toEqual({ enough: true, tooMany: 0, astray: [] });
  });
  test("lets the sun into two halls of three, or more", () => {
    const sunlit = Array.from({ length: 40 }, (_, index) => build(style, index).openings).filter((openings) => openings.some(({ side }) => side !== -1));
    expect(sunlit.length).toBeGreaterThanOrEqual(27);
  });
  test("lets in more sun in the hall of every four that blazes, and less in the calm one", () => {
    const areas = { calm: 0, ordinary: 0, blazing: 0 };
    for (let index = 0; index < 160; index++) {
      const { sunshine, openings } = build(style, index);
      for (const { side, width, height } of openings) if (side !== -1) areas[sunshine] += (width * height) / (sunshine === "ordinary" ? 2 : 1);
    }
    expect(Object.entries(areas).sort(([, a], [, b]) => a - b).map(([sunshine]) => sunshine)).toEqual(["calm", "ordinary", "blazing"]);
  });
  test("has room for whatever is planted, away from the shelves and the holes", () => {
    const { keptBays } = STYLES[style];
    const spoiled = Array.from({ length: 40 }, (_, index) => index)
      .filter((index) => keptBays(index).length > 0)
      .filter((index) => build(style, index).openings.some(({ side, z, y }) => y < 2.6 && keptBays(index).slice(0, 1).some((bay) => bay.side === side && Math.abs(-index * HALL_LENGTH - z - bayZ(bay.bay)) < 0.6)));
    expect(spoiled).toEqual([]);
  });
  test("has nothing hanging in the air over a board that sags or leans", () => {
    const boards = { shelf: () => SHELF_THICK / 2, saggingShelf: (along: number) => SHELF_THICK / 2 - shelfSag(along), ruler: () => RULER_THICK / 2 } as const;
    const inTheAir = Array.from({ length: 40 }, (_, index) => build(style, index).placed).flatMap((placed, hall) =>
      placed.flatMap(({ part: board, matrix }) => {
        if (!(board in boards)) return [];
        const toBoard = matrix.clone().invert();
        const isLong = board === "ruler";
        return placed.flatMap(({ part, matrix }) => {
          const { x, y, z } = new Vector3().setFromMatrixPosition(matrix).applyMatrix4(toBoard);
          // A cube lies on the floor before it, and is measured from its middle.
          if (part in boards || /sticker|dowel|looseCube/.test(part) || Math.abs(x) > (isLong ? 2 : 0.6) || Math.abs(z) > 0.3 || y < -0.1 || y > 0.2) return [];
          const above = y - boards[board as keyof typeof boards](x);
          return Math.abs(above) > 0.012 ? [{ hall, part, board, above }] : [];
        });
      }),
    );
    expect(inTheAir).toEqual([]);
  });
  test("leaves the floor beside the track to whoever claims the hall", () => {
    const floor = new Set(["floor", "rug", "feltFloor", "paperFloor", "runner", "denimRunner", "track", "yarnRails", "sleepers", "sticker"]);
    const inTheWay = Array.from({ length: 40 }, (_, index) => build(style, index, { claimed: true }).placed)
      .flat()
      .filter(({ part, matrix }) => !floor.has(part) && Math.abs(matrix.elements[12]!) < 1.6 && matrix.elements[13]! < 2.6 && !/arch|paper\d|knitBand/i.test(part))
      .map(({ part }) => part);
    expect(inTheWay).toEqual([]);
  });
});

test("the bank's walls are dark, so the sun has a way into every hall of it, and not behind a counter", () => {
  const dark = Array.from({ length: 40 }, (_, index) => build("bank", index, { taken: [{ side: -1, bay: 2 }, { side: 1, bay: 2 }] })).filter(({ openings, site }) => !openings.some(({ side, z }) => side === 0 || (side === site.sunny && Math.abs(z + site.index * HALL_LENGTH + bayZ(2)) > 1)));
  expect(dark.map(({ site }) => site.index)).toEqual([]);
});

test("no word on a tag is inside of its shelf, or under the bulb beside it", () => {
  const front = SHELF_X - SHELF_DEEP / 2;
  const wrong = ([-1, 1] as const).flatMap((side) => [-0.06, 0, 0.06].flatMap((lean) => {
    const { tag, bulb } = tagBefore(front, side, 1, 0, lean);
    const deepest = Math.max(...[-1, 1].flatMap((right) => [-1, 1].map((up) => side * new Vector3((right * TAG.width) / 2, (up * TAG.height) / 2, 0).applyMatrix4(tag).x)));
    const { y } = new Vector3().setFromMatrixPosition(bulb).applyMatrix4(tag.clone().invert());
    return deepest < front && y - TAG.bulb > TAG.height / 2 - 0.02 ? [] : [{ side, lean, deepest, y }];
  }));
  expect(wrong).toEqual([]);
});

test("nothing that is written on a wall, a shelf or an arch is there twice in the whole game", () => {
  const cells = styles.flatMap((style) => Array.from({ length: 11 }, (_, index) => build(style, index).placed.filter(({ part }) => part.toLowerCase().endsWith("sticker")).map(({ extra }) => extra.join()))).flat();
  const wordless = new Set((["paper", "ruled", "tape", "crack", "scuff", "crumbs", "ring", "paws", "star", "plaster", "bluePlaster"] as const).map((decal) => decalCell(decal).join()));
  const written = cells.filter((cell) => !wordless.has(cell));
  expect({ twice: written.filter((cell, i) => written.indexOf(cell) !== i), areMany: written.length > 70 }).toEqual({ twice: [], areMany: true });
});
