import { expect } from "vitest";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import type { Thing } from "./probe.ts";
import { Player, type RideId, savedAtHall } from "./story.ts";

/** Each quest and the hall that the wagon stands in for it. */
const QUESTS: readonly { id: string; ride: RideId; hall: number }[] = [
  { id: "genesis-blocks", ride: "genesis", hall: 10 },
  { id: "dao-bell", ride: "dao", hall: 12 },
  { id: "kitties-envelope", ride: "kitties", hall: 24 },
  { id: "defi-yams", ride: "defi", hall: 13 },
  { id: "jpegs-stamp", ride: "jpegs", hall: 41 },
  { id: "peg-coin", ride: "peg", hall: 24 },
  { id: "merge-engine", ride: "merge", hall: 23 },
  { id: "halt-duck", ride: "halt", hall: 26 },
  { id: "weekend-dollar", ride: "weekend", hall: 25 },
  { id: "letters-bead", ride: "letters", hall: 13 },
  { id: "head-jack", ride: "head", hall: 20 },
  { id: "locks-whistle", ride: "locks", hall: 19 },
];
/** Seconds that a wagon may stand for somebody who touches nothing, as in scripts/play-jobs.ts. */
const LONGEST_STAND = 60;

async function atQuest(game: WholeGame, id: string): Promise<{ player: Player; lit: Thing }> {
  const player = new Player(game);
  await player.start();
  const seen = await player.until(`the quest "${id}" with something lit to do`, ({ wagon, things }) => wagon?.quest === id && things.some(({ isLit, isInPicture }) => isLit && isInPicture), { seconds: 60 });
  return { player, lit: seen.things.find(({ isLit }) => isLit)! };
}

for (const { id, ride, hall } of QUESTS) {
  check(`the quest ${id}, first wrong and then right`, async (game) => {
    const { player, lit } = await atQuest(game, id);
    const { things } = await game.state();
    // Another one that would go to the same place, if there is one. Otherwise the right one, but not all the way.
    const other = things.find((thing) => !thing.isLit && thing.verb === "carry" && thing.isInPicture && thing.goesTo.some(({ id }) => lit.goesTo.some((place) => place.id === id)));
    if (other) await player.use(other);
    else if (lit.verb === "press") await player.pressBeside();
    else await player.takeAndLetGo(lit.id);
    const afterwards = await player.look(1);
    const done = await player.until(`the end of the quest "${id}"`, ({ wagon }) => wagon?.quest !== id, { seconds: 90, meanwhile: player.goAlong });
    await player.until("the wagon going on", ({ wagon }) => (wagon?.speed ?? 0) > 1, { seconds: 15 });
    expect({ isStillAsked: afterwards.wagon?.quest, wasDoneAlready: afterwards.saved.byHand, byHand: done.saved.byHand }).toEqual({ isStillAsked: id, wasDoneAlready: [], byHand: [id] });
  }, { save: savedAtHall(ride, hall), drawOneOf: 60 });
}

check("a quest left alone with the lever", async (game) => {
  const { player } = await atQuest(game, "dao-bell");
  await player.look(3);
  await game.drag("lever");
  const left = await player.until("the wagon going on", ({ wagon }) => wagon?.quest === null && wagon.speed > 1, { seconds: 15 });
  expect(left.saved.byHand).toEqual([]);
}, { save: savedAtHall("dao", 12), drawOneOf: 60 });

check("a quest that nobody touches rolls on by itself", async (game) => {
  const { player } = await atQuest(game, "dao-bell");
  const { second } = await game.state();
  const left = await player.until("the wagon going on", ({ wagon }) => wagon?.quest === null && wagon.speed > 1, { seconds: 120 });
  expect({ stoodTooLong: left.second - second > LONGEST_STAND ? left.second - second : null, byHand: left.saved.byHand }).toEqual({ stoodTooLong: null, byHand: [] });
}, { save: savedAtHall("dao", 12), drawOneOf: 60 });
