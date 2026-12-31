// What GM-9 does, and that he never turns all of himself to anything.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Around, Storyteller } from "../src/ride/storyteller.ts";
import type { Line } from "../src/story/script.ts";
import { Gm9, type Move, type Posing } from "../src/world/gm9.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const LINE: Line = ["gm9", "Two pizzas."];
const NOTHING: Around = { line: null, isBusy: false, isRemark: false, sees: null, isFrightening: false, isApplauding: false, untouchedFor: Infinity, looksTo: { x: 0, y: 0 }, isPaused: false, isQuiet: false, isCloser: false, isGoodbye: false };
let isStill = false;
beforeEach(() => {
  isStill = false;
  paperOnly();
  vi.stubGlobal("matchMedia", () => ({ get matches() { return isStill; } }));
});
afterEach(() => vi.unstubAllGlobals());

/** Each move in turn, and where he looks away. */
function movesOf(seconds: number, around: (time: number) => Partial<Around>, poke?: number): string[] {
  const teller = new Storyteller();
  const moves: string[] = [];
  for (let i = 0; i * DT < seconds; i++) {
    if (poke === i) teller.poke();
    const { move, glance } = teller.update(DT, { ...NOTHING, ...around(i * DT) });
    const now = glance ? `${move}, glances` : move;
    if (now !== moves.at(-1)) moves.push(now);
  }
  return moves;
}
const remark = (time: number): Partial<Around> => (time > 0.5 && time < 4 ? { line: LINE, isBusy: true, isRemark: true, sees: { thing: LINE, at: { side: 1, up: 0 } } } : {});

test("he glances at what he speaks of while he shows it, then looks back, and keeps a straight face afterwards, but not where people lost money", () => {
  const start = ["listens", "explains, glances", "explains", "listens"];
  expect({ usual: movesOf(8, remark), quiet: movesOf(8, (time) => ({ ...remark(time), isQuiet: true })) }).toEqual({ usual: [...start, "deadpan", "listens"], quiet: start });
});

test("what happens around him", () => {
  expect({
    falls: movesOf(1, () => ({ isFrightening: true, line: LINE })),
    pressed: movesOf(3, () => ({}), 10),
    clapped: movesOf(4, (time) => ({ isApplauding: time > 1 })),
    leftAlone: movesOf(45, () => ({})),
    touches: movesOf(90, (time) => ({ untouchedFor: time % 30 })),
    withSettings: movesOf(1, () => ({ isPaused: true })),
    comesByAScene: movesOf(3, () => ({ sees: { thing: "scene", at: { side: -1, up: 0 } } })),
  }).toEqual({ falls: ["covers"], pressed: ["listens", "shrugs", "listens"], clapped: ["listens", "claps", "listens"], leftAlone: ["listens", "sleeps"], touches: ["listens"], withSettings: ["sleeps"], comesByAScene: ["listens, glances", "listens"] });
});

test("whoever only looks about, or is told things, keeps him awake", () => {
  expect({
    looksAbout: movesOf(90, (time) => ({ looksTo: { x: Math.floor(time / 30), y: 0 } })),
    isTold: movesOf(90, (time) => (time % 30 < 3 ? { line: ["helpline", "Quiet, isn't it."], isBusy: true } : {})),
  }).toEqual({ looksAbout: ["listens"], isTold: ["listens"] });
});

test("the block he speaks out of never turns, the other one only a little, and without motion he is there at once", async () => {
  const gm9 = await Gm9.load({ hasReel: true });
  const posing: Posing = { move: "explains", glance: { side: 5, up: 0 }, shows: { side: 1, up: 0 }, isCloser: false, isSpeaking: true };
  const lower = new Set<number>();
  let most = 0;
  for (const move of ["explains", "deadpan", "covers", "shrugs", "sleeps", "claps", "balances", "looksUp"] as Move[]) {
    for (let i = 0; i < 60; i++) {
      gm9.update(DT, { ...posing, move });
      lower.add(gm9.turned.lower);
      most = Math.max(most, gm9.turned.upper);
    }
  }
  isStill = true;
  gm9.update(DT, { ...posing, glance: { side: -1, up: 0 } });
  expect({ lower: [...lower], isUnder25Degrees: most < 0.436, still: gm9.turned.upper }).toEqual({ lower: [-0.3], isUnder25Degrees: true, still: -0.42 });
});
