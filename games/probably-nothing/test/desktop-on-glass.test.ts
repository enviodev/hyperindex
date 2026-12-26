import { afterAll, describe, expect, it, vi } from "vitest";
import { layoutOf } from "../src/desktop/layout.ts";
import { paintOnGlass } from "../src/desktop/picture.ts";

/** Takes every order of a canvas and draws nothing. Whoever draws without end is stopped, or the test would never end. */
const paper = () => {
  let orders = 0;
  const context: object = new Proxy({}, {
    get: (_, name) => (name === "measureText" ? () => ({ width: 10 }) : (): unknown => {
      if (++orders > 200_000) throw new Error("draws without end");
      return context;
    }),
    set: () => true,
  });
  return context as CanvasRenderingContext2D;
};

describe("the first screen on the television's glass", () => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: paper }) });
  vi.stubGlobal("DOMMatrix", class { scale = () => this; scaleSelf = () => this; });
  afterAll(() => vi.unstubAllGlobals());
  it.each([[1024, 768], [1280, 720], [390, 844]])("is drawn to its end at %i by %i, where nothing lies beyond the screen", (width, height) => {
    const onShow = { entrance: null, about: "about", promise: "promise", day: { number: "", rest: "" }, isBack: true, isSilent: false };
    expect(() => paintOnGlass(paper(), layoutOf(width, height, { isBack: true }), onShow, 1)).not.toThrow();
  });
});
