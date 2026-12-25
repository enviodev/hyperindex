// Whoever points the lamp at a thing that GM-9 has something to say about hears it: nothing hides it, and it is near enough.
import { expect } from "vitest";
import type { ChapterId } from "../../shared/chapters.ts";
import { MORNING, STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { type RideId, savedAtHall } from "./story.ts";

/** Halls before a thing's own from which somebody begins to look at it. */
const FROM = 0.75;
/** Seconds that they go on looking, for the wagon is slow beside some of it, and seconds of quiet between two remarks. */
const [LOOKS_FOR, QUIET] = [30, 6.5];

for (const ride of LOOKED_AT) {
  check(`everything beside the line is spoken of to whoever looks at it in the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    const nowhere = { x: game.size.width / 2, y: game.size.height - 4 };
    const lines = ride === "morning" ? MORNING.ride : STORY[ride as ChapterId].ride;
    const things = new Map<string, { about: "scene" | readonly [number, number, number]; hall: number; starts: string[] }>();
    for (const { hall, about, lines: [first] } of lines) {
      if (hall >= halls || (about !== "scene" && typeof about !== "object")) continue;
      const key = `${hall} ${about}`;
      things.set(key, { about, hall, starts: [...(things.get(key)?.starts ?? []), first![1]] });
    }
    const unheard: string[] = [];
    for (const [key, { about, hall, starts }] of things) {
      const isHeard = (text: string) => starts.some((start) => start.startsWith(text));
      await goToHall(game, Math.max(0, hall - FROM));
      await game.page.evaluate(() => window.wholeLooks!.hold(true));
      await game.move(nowhere);
      await game.until("quiet", ({ saying }) => saying === null, 60);
      await game.step(QUIET);
      await game.page.evaluate(() => window.wholeLooks!.hold(false));
      const before = (await game.state()).said.length;
      let isSaid = false;
      for (let waited = 0; waited < LOOKS_FOR && !isSaid; waited += 0.2) {
        const spot = await game.page.evaluate(({ about, hall }) => window.wholeLooks!.spotOf(about, hall), { about, hall });
        if (spot) await game.move({ x: Math.min(game.size.width - 2, Math.max(1, spot.x)), y: Math.min(game.size.height - 2, Math.max(1, spot.y)) });
        await game.step(0.2);
        isSaid = (await game.state()).said.slice(before).some(({ text }) => isHeard(text));
      }
      if (!isSaid) unheard.push(key);
    }
    expect(unheard).toEqual([]);
  }, { save: savedAtHall(ride as RideId | "morning", 2), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs, hands: ["mouse"] });
}
