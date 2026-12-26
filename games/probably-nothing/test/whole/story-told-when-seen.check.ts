// Whoever rides from stop to stop hears about each scene there, with the scene in the picture.
import { expect } from "vitest";
import type { ChapterId } from "../../shared/chapters.ts";
import { MORNING, STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { type RideId, savedAtHall } from "./story.ts";

/** Halls before that of a scene from which somebody sets out. */
const FROM = 1;
/** Seconds that they ride and stand until something is said about it. There may be a stop with words of its own on the way. */
const WAITS = 70;

for (const ride of LOOKED_AT) {
  check(`every scene beside the line is spoken of to whoever stops there in the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    const lines = (ride === "morning" ? MORNING.ride : STORY[ride as ChapterId].ride).filter(({ hall, about }) => hall < halls && (about === "scene" || typeof about === "object"));
    const [unheard, unseen]: [string[], string[]] = [[], []];
    for (const { hall, about, lines: [first] } of lines) {
      const isHeard = (text: string) => first![1].startsWith(text);
      await goToHall(game, Math.max(0, hall - FROM));
      const before = (await game.state()).said.length;
      let isSaid = false;
      for (let waited = 0; waited < WAITS && !isSaid; waited += 0.5) {
        const { wagon, things, saying } = await game.state();
        if (wagon!.speed === 0 && !saying && things.some(({ id, isLit }) => id === "go" && isLit)) await game.press("go");
        await game.step(0.5);
        isSaid = (await game.state()).said.slice(before).some(({ text }) => isHeard(text));
      }
      const key = `${hall}: ${first![1]}`;
      if (!isSaid) unheard.push(key);
      else if (!(await game.page.evaluate(({ about, hall }) => window.wholeLooks!.spotOf(about as "scene", hall), { about, hall }))) unseen.push(key);
    }
    expect({ unheard, unseen }).toEqual({ unheard: [], unseen: [] });
  }, { save: savedAtHall(ride as RideId | "morning", 2), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs, hands: ["mouse"] });
}
