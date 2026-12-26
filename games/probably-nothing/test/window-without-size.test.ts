// A frame in a closed tab panel, or in anything with display: none, has a window without a size.
import { afterAll, expect, test, vi } from "vitest";
import { layoutOf } from "../src/desktop/layout.ts";
import { paint } from "../src/desktop/picture.ts";

afterAll(() => vi.unstubAllGlobals());

/** More strokes than any window needs. */
const ENDLESS = 300_000;

test("the first screen is drawn to its end in a window of any size, also of none", () => {
  let strokes = 0;
  const context: object = new Proxy({}, {
    get: (_, name) => {
      if (name === "measureText") return () => ({ width: 50 });
      if (name === "stroke") return () => { if (++strokes > ENDLESS) throw new Error("It never ends."); };
      return () => context;
    },
    set: () => true,
  });
  const canvas = () => ({ style: {}, getContext: () => context }) as unknown as HTMLCanvasElement;
  vi.stubGlobal("document", { createElement: canvas }).stubGlobal("devicePixelRatio", 1).stubGlobal("DOMMatrix", class { scale() { return this; } });
  const ends = Object.fromEntries([[0, 0], [0, 600], [600, 0], [1, 600], [1280, 720]].map(([width, height]) => {
    strokes = 0;
    try {
      paint(canvas(), layoutOf(width!, height!), { entrance: null, isBack: false, isSilent: true, about: "a", promise: "b", day: { number: "", rest: "" } }, false);
      return [`${width}x${height}`, "ends"];
    } catch (error) {
      return [`${width}x${height}`, String(error)];
    }
  }));
  expect(ends).toEqual({ "0x0": "ends", "0x600": "ends", "600x0": "ends", "1x600": "ends", "1280x720": "ends" });
});
