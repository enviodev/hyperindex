import { expect } from "vitest";
import { jobsFor } from "../../src/play/jobs/index.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import type { Thing } from "./probe.ts";
import { Player, RIDES, savedAtHall } from "./story.ts";

/** Each quest, and the last hall that is kept clear for it, as the game itself has them. */
const QUESTS = RIDES.flatMap((ride) => jobsFor(ride).map((make) => {
  const { id, claims } = make();
  return { id, ride, hall: claims[1] };
}));
const { ride: BELL_RIDE, hall: BELL_HALL } = QUESTS.find(({ id }) => id === "dao-bell")!;
/** Seconds in which the duck has done it for somebody who touches nothing, as in scripts/play-jobs.ts. */
const LONGEST_HELP = 130;

/** The duck is lit on the first ride until the quest begins. */
async function atQuest(game: WholeGame, id: string): Promise<{ player: Player; lit: Thing }> {
  const player = new Player(game);
  await player.start();
  const seen = await player.rideUntil(`the quest "${id}" with something lit to do`, ({ wagon, things }) => wagon?.quest === id && things.some(({ id, isLit, isInPicture }) => id !== "duck" && isLit && isInPicture));
  return { player, lit: seen.things.find(({ id, isLit }) => id !== "duck" && isLit)! };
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
    await player.rideUntil("the wagon going on", ({ wagon }) => (wagon?.speed ?? 0) > 1, 25);
    expect({ isStillAsked: afterwards.wagon?.quest, wasDoneAlready: afterwards.saved.byHand, byHand: done.saved.byHand }).toEqual({ isStillAsked: id, wasDoneAlready: [], byHand: [id] });
  }, { save: savedAtHall(ride, hall), drawOneOf: 60 });
}

check("a quest left alone with GO", async (game) => {
  const { player } = await atQuest(game, "dao-bell");
  await player.look(3);
  await game.press("go");
  const left = await player.until("the wagon going on", ({ wagon }) => wagon?.quest === null && wagon.speed > 1, { seconds: 15 });
  expect(left.saved.byHand).toEqual([]);
}, { save: savedAtHall(BELL_RIDE, BELL_HALL), drawOneOf: 60 });

check("a quest that nobody touches is done for them, and the wagon stands until they say GO", async (game) => {
  const { player } = await atQuest(game, "dao-bell");
  const done = await player.until("the end of the quest", ({ wagon }) => wagon?.quest === null, { seconds: LONGEST_HELP });
  const later = await player.look(20);
  expect({ byHand: done.saved.byHand, rolled: done.wagon!.toGo - later.wagon!.toGo }).toEqual({ byHand: [], rolled: 0 });
}, { save: savedAtHall(BELL_RIDE, BELL_HALL), drawOneOf: 60 });
