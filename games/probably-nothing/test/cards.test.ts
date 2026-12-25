import { describe, expect, test } from "vitest";
import { CARDS } from "../src/collapse/cards.ts";
import { deedsOf } from "../src/collapse/deeds.ts";
import { scoreOf } from "../src/collapse/score.ts";
import { placesOf } from "../src/collapse/wax.ts";
import { RIDES } from "../src/together/lamp-list.ts";
import { decodeCard, encodeCard, type ShownCard } from "../src/together/lamp-code.ts";

const shown = (card: ShownCard["card"]): ShownCard => ({ card, lamp: { name: 3, color: 5, keepsake: 2, ride: 4, hands: 1, answered: true, serial: 9 }, score: 64, cards: 3 });
const all = CARDS.map(({ id }) => id);

describe("the score", () => {
  test("starts at nothing, and is only full with everything there is, the good ending too", () => {
    const work = { rides: ["dao", "kitties"] as const, envelopes: new Set(["kitties"]) };
    const everything = { byHand: ["dao-lever", "kitties-cat"], cards: all, stamps: ["defi", "halt", "weekend", "locks"], oddOnes: [...RIDES], hasAsked: true };
    const of = CARDS.length;
    const scored = [
      { byHand: [], cards: [], stamps: [], oddOnes: [], hasAsked: false },
      { ...everything, cards: all.filter((id) => id !== "stayed-up") },
      { ...everything, byHand: ["dao-lever", "dao-lever"] },
      { ...everything, oddOnes: RIDES.slice(1) },
      { ...everything, cards: [...all, ...all] },
    ].map((save) => scoreOf(deedsOf(save, work)));
    expect(scored.map(({ score, cards }) => [score === 100, score === 0, cards])).toEqual([[false, true, 0], [false, false, of - 1], [false, false, of], [false, false, of], [true, false, of]]);
  });
});

describe("a card's code", () => {
  test("says the same thing again for every card, in 12 letters", () => {
    const codes = all.map((id) => encodeCard(shown(id)));
    expect(codes.map((code) => [code.length, decodeCard(code)])).toEqual(all.map((id) => [12, shown(id)]));
  });
  test("is refused with any one letter changed, or when it says something impossible", () => {
    const code = encodeCard(shown("tin"));
    const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const changed = [...code].flatMap((letter, i) => [...LETTERS].filter((other) => other !== letter).map((other) => code.slice(0, i) + other + code.slice(i + 1)));
    const impossible = [encodeCard({ ...shown("tin"), score: 101 }), encodeCard({ ...shown("tin"), cards: CARDS.length + 1 }), "", `${code}A`];
    expect([...changed, ...impossible].map(decodeCard).filter((card) => card !== null)).toEqual([]);
  });
});

test("letters stand side by side, also those that a font would join", () => {
  // "fi" comes out as one sign that is no wider than its i.
  const widthOf = (text: string) => (text === "fi" ? 4 : [...text].length * 6);
  expect(placesOf("fit", widthOf)).toEqual([0, 6, 12, 18]);
});
