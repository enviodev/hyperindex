import { expect, test } from "vitest";
import { DEN_BEATS } from "../../src/ride/good-ending/den-beats.ts";
import { type Watched, watchDen, wrongIn } from "./den.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();

/** Seconds that it took from where the wagon stands, before anybody was asked what it was, by how many cards there were. */
const TOOK: Record<number, number> = { 0: 106.7, 1: 108.5, 10: 114.9 };
const EVENINGS: Record<string, Watched> = {
  "a mouse and no cards": {}, "a mouse and three cards": { cards: 3, helps: "ticket" }, "a mouse and ten cards": { cards: 10, says: "something" },
  "a finger and no cards": { screen: "phone" }, "a finger and ten cards": { screen: "phone", cards: 10, helps: "envelope" },
  "keys, and it was nothing": { isByKeys: true }, "keys, and it was something": { isByKeys: true, says: "something" },
  "less motion": { isStill: true, cards: 1 }, "nobody says what it was": { says: null }, "somebody who only looks": { says: null, onlyLooks: true }, "somebody with a phone who only looks": { says: null, onlyLooks: true, screen: "phone" },
};
test.each(Object.entries(EVENINGS))("the end of the game shows one thing at a time to %s", async (_, evening) => {
  const den = await watchDen(await opening, evening);
  const before = TOOK[evening.cards ?? 0];
  // Whoever says nothing is waited for, and whoever wants less motion has a shorter visit.
  const isAsUsual = before !== undefined && evening.says !== null && !evening.isStill;
  const more = isAsUsual ? den.seconds - before : 0;
  expect({ wrong: wrongIn(den), isLonger: more > (evening.cards === 10 ? -4.5 : 5.2), verdict: den.verdict, put: den.put }).toEqual({
    wrong: [], isLonger: false, verdict: evening.says === undefined ? "nothing" : evening.says, put: evening.onlyLooks ? null : "genesis",
  });
});

/** Somebody who doesn't ask the table. */
const SAYS_MORE: Watched["meddles"] = (ride, beat, since) => {
  if (beat === "board" && since < 1 / 90) void ride.services.talk.say([["gm9", "And one more thing."]]);
};
/** So many seconds of the cards, for one ride. */
const cardsFor = async (holds: number): Promise<string[]> => {
  const cards = DEN_BEATS.cards as { holds: number };
  const was = cards.holds;
  cards.holds = holds;
  try {
    return wrongIn(await watchDen(await opening, { cards: 1 }));
  } finally {
    cards.holds = was;
  }
};
test("whoever says something beside the table is found, and so is what comes a little too soon", async () => {
  const gross = wrongIn(await watchDen(await opening, { meddles: SAYS_MORE }));
  // One card takes 0.7 s more than it holds.
  const [justOver, harmless] = [await cardsFor(2 / 1.2 - 0.7), await cardsFor(2 / 0.8 - 0.7)];
  expect({ gross: gross.length > 0, justOver: justOver.length > 0, harmless }).toEqual({ gross: true, justOver: true, harmless: [] });
});
