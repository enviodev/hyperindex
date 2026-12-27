// Nothing in any of the ten endings flashes, from the moment that it begins until its card.
import { expect } from "vitest";
import { CARDS } from "../../src/collapse/cards.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { ENDINGS } from "./endings.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { flashesIn, QUARTERS, quartersOf } from "./measure.ts";
import { Player } from "./story.ts";

/** Seconds from one picture that is looked at to the next: fast enough to see something go to and fro five times a second. The last of them is the one that is drawn. */
const LOOKS = { every: 0.1, drawn: 1 / 30 };
/** Every ending takes longer than this. Fewer seconds have missed it. */
const SHORTEST = 3;

/** From now on no time goes by in an ending without being looked at. Tells how bright the quarters of the picture were each time. */
function watchFall(game: WholeGame): readonly number[][] {
  const seen: number[][] = [];
  const step = game.step.bind(game);
  const isFalling = () => game.page.evaluate(() => window.wholeProbe?.state().isFalling === true);
  game.step = async (seconds) => {
    let left = seconds;
    while (left > 1e-6 && (await isFalling())) {
      await step(LOOKS.every - LOOKS.drawn);
      seen.push(await quartersOf(await game.glimpse()));
      left -= LOOKS.every;
    }
    if (left > 1e-6) await step(left);
  };
  return seen;
}

for (const { id } of CARDS) {
  const { save, bringDown } = ENDINGS[id];
  check(`nothing flashes in the ending ${id}`, async (game) => {
    const seen = watchFall(game);
    await bringDown(game, new Player(game));
    const flashes = QUARTERS.map((name, quarter) => {
      const brightness = seen.map((quarters) => quarters[quarter]!);
      const most = flashesIn(brightness, LOOKS.every);
      game.log(`${name}: ${most} in a second, ${brightness.map((value) => value.toFixed(2)).join(" ")}`);
      return { name, isCalm: most <= LOOK_LIMITS.flashesInEndings || most };
    });
    expect({ isSeen: seen.length * LOOKS.every > SHORTEST, flashes }).toEqual({ isSeen: true, flashes: QUARTERS.map((name) => ({ name, isCalm: true })) });
  }, { save, drawOneOf: 100_000, sharpness: 0.25 });
}
