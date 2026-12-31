import { expect, test } from "vitest";
import { watchDen, wrongIn } from "./den.ts";
import { openWorld, PICTURE } from "./world.ts";

test("the end of the game shows one thing at a time, in the order of its table, and what the player says of it is kept", async () => {
  const den = await watchDen(await openWorld(), { look: PICTURE, cards: 1, helps: "jar" });
  expect({ wrong: wrongIn(den), beats: den.beats.map(({ id }) => id), verdict: den.verdict, put: den.put }).toEqual({
    wrong: [], verdict: "nothing", put: "genesis",
    beats: ["arrives", "asked", "answered", "friend", "ownBox", "so", "giant", "sun", "helped", "board", "cards", "row", "question", "verdict", "said"],
  });
});
