// Grandad writes back: eight cards, from "won't work" to "it worked".
import { expect, test } from "vitest";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { RUNNING_GAGS } from "../src/story/running-gags.ts";
import { RIDES } from "../src/together/rides.ts";
import { FROM_GRANDAD } from "../src/world/what-hangs.ts";
import { STYLES } from "../src/world/looks.ts";
import { cardLines, decalCell } from "../src/world/prints.ts";
import { widthOf } from "./model/font-widths.ts";
import { countHalls, planOf } from "./shared/plans.ts";

const cards = RIDES.flatMap((ride, number) => Object.entries(FROM_GRANDAD[LOOKS[ride].style] ?? {}).map(([hall, hanging]) => ({ ride, number, hall: Number(hall), ...hanging })));

test("he writes from the first ride to the last, is never away for more than two, and never in a last hall", () => {
  expect({
    halls: Object.fromEntries(cards.map(({ ride, hall }) => [ride, hall])),
    ends: [cards[0]!.ride, cards.at(-1)!.ride],
    longestAway: Math.max(...cards.slice(1).map(({ number }, i) => number - cards[i]!.number - 1)),
    last: cards.filter(({ ride, hall }) => hall >= countHalls(ride) - 1),
  }).toEqual({ halls: RUNNING_GAGS.grandad.halls, ends: ["genesis", "morning"], longestAway: 2, last: [] });
});

test("one knows him by his paper, his name and the ring of his cup, and no line of his is squeezed", () => {
  const drawn = cards.map(({ print }) => cardLines(print));
  expect({
    signed: new Set(drawn.map((card) => JSON.stringify([card?.small, card?.paper, card?.hasRing]))),
    squeezed: drawn.flatMap((card) => (card?.lines ?? []).filter((line) => widthOf(line, `400 ${card!.size}px "Patrick Hand"`) > card!.widest)),
  }).toEqual({ signed: new Set([JSON.stringify(["love, Grandad", "#f6eedb", true])]), squeezed: [] });
});

test("he writes in this story and in no other: on a trip, or in a tale, his place belongs to the shelves again", () => {
  const isThere = (isAnotherStory: boolean) => cards.filter(({ ride, hall, print }) => {
    const { style } = LOOKS[ride];
    return planOf(style, hall, { kept: STYLES[style].keptBays(hall, isAnotherStory) }).placed.some(({ extra }) => String(extra) === String(decalCell(print)));
  }).length;
  expect([isThere(false), isThere(true)]).toEqual([8, 0]);
});
