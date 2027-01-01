import * as THREE from "three";
import { expect, test } from "vitest";
import type { Hands } from "../../src/play/hands.ts";
import type { NextBox } from "../../src/play/machines/next-box.ts";
import { type BeatId, DEN_BEATS } from "../../src/ride/good-ending/den-beats.ts";
import { line } from "../../src/world/line.ts";
import { saidAfterLeaving, type Watched, watchDen, wrongIn } from "./den.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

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

/** Metres from the middle of a letter on a label to its top. */
const HALF_A_LETTER = 0.044;
/** Where their thing is when somebody who knows the end of the game presses GO: in the hand, let go of, or on its way through the hole. */
const PRESSES_GO: Record<string, (hands: Hands, nextBox: NextBox) => boolean> = {
  "in the hand": ({ held }) => held?.id === "first-genesis",
  "let go of": (hands) => hands.isOnItsWay(hands.find("first-genesis")!),
  "on its way through the hole": (hands, { offers, isFilled }) => !isFilled && !offers[0]!.enabled && !hands.isOnItsWay(hands.find("first-genesis")!),
};
test.each(Object.entries(PRESSES_GO))("whoever goes on with their thing %s has one thing in the box, and it is the one that is kept", async (_, isThere) => {
  const kept: unknown[] = [];
  for (const putBefore of ["genesis", "letters"] as const) {
    let hasPressed = false;
    const { put, inBox } = await watchDen(await opening, {
      look: PICTURE, putBefore,
      meddles: (ride, beat) => {
        if (hasPressed || beat !== "ownBox" || !isThere(ride.hands, (ride.ending as unknown as { nextBox: NextBox }).nextBox)) return;
        hasPressed = true;
        ride.onLever!();
      },
    });
    kept.push({ hasPressed, isTheOne: inBox.join() === `first-${put}` });
  }
  expect(kept).toEqual([{ hasPressed: true, isTheOne: true }, { hasPressed: true, isTheOne: true }]);
});
test("whoever leaves it to GM-9 the next time keeps what they put in the first time", async () => {
  const { put, inBox } = await watchDen(await opening, { look: PICTURE, putBefore: "letters", onlyLooks: true, says: null });
  expect({ put, inBox }).toEqual({ put: "letters", inBox: ["first-letters"] });
});

test.each(["computer", "phone"] as const)("whoever comes back sees what they said on their box, large enough to read, and then has the den to themselves: %s", async (screen) => {
  const world = await opening;
  world.startAgain({ size: SCREENS[screen], save: { finished: true, cards: ["stayed-up"], completed: ["genesis"], keepsakes: ["genesis"], put: "genesis", verdict: "something" } });
  const ride = await world.ride("morning");
  ride.hasBeenOutside = true;
  ride.skipTo(6);
  const { nextBox } = ride.ending as unknown as { nextBox: NextBox };
  const label = nextBox.labels.find(({ id }) => id === "verdict-something")!;
  let [best, isOver] = [0, false];
  ride.onDone = () => (isOver = true);
  for (let s = 0; !isOver && s < 60; s += PICTURE) {
    await world.step(ride, PICTURE);
    if (!label.object.visible) continue;
    const { camera } = world.services.gfx;
    const [low, high] = [-1, 1].map((side) => line.toWorld(label.object.localToWorld(new THREE.Vector3(0, side * HALF_A_LETTER, 0))).project(camera));
    if (Math.max(Math.abs(high!.x), Math.abs(high!.y)) < 0.8) best = Math.max(best, ((high!.y - low!.y) * SCREENS[screen].height) / 2);
  }
  const leansBack = ride.camera.fov > 45;
  ride.dispose();
  expect({ isRead: best >= 12, leansBack, isOver }).toEqual({ isRead: true, leansBack: true, isOver: true });
});

test.each(Object.keys(DEN_BEATS) as BeatId[])("whoever leaves the den in the beat %s hears no more of it in their room", async (beat) => {
  expect(await saidAfterLeaving(await opening, beat)).toEqual([]);
});
