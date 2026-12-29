// Whoever only rides along, and does what there is to do, hears about every scene, with the scene in the picture at every sentence, and about none before the job that comes first.
import { expect } from "vitest";
import type { ChapterId } from "../../shared/chapters.ts";
import { MORNING, STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { boardRide, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { Player } from "./story.ts";

/** Seconds that a ride takes at most. */
const RIDE = 260;

for (const ride of LOOKED_AT) {
  check(`nobody who rides along misses a scene in the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    const player = new Player(game);
    const scenes = (ride === "morning" ? MORNING.ride : STORY[ride as ChapterId].ride).filter(({ hall, about }) => hall < halls && (about === "scene" || typeof about === "object"));
    const unheard = new Map(scenes.map((scene) => [scene.lines[0]![1], scene]));
    const unseen: string[] = [];
    const tooEarly: string[] = [];
    let state = await game.state();
    let count = 0;
    let last: string | null = null;
    for (let seconds = 0; seconds < RIDE && state.place === "ride" && unheard.size > 0; seconds += 0.5) {
      if (state.wagon?.quest || state.buttons.some(({ text }) => text === "mask fox")) await player.goAlong(state);
      await game.step(0.5);
      state = await game.state();
      const now = state.saying?.text ?? null;
      if (now !== null && now !== last && state.wagon?.wasInPictureWhenSpokenOf === false) unseen.push(now);
      last = now;
      const said = state.said.slice(count).map(({ text }) => text);
      count = state.said.length;
      for (const [first, { hall, about }] of [...unheard]) {
        if (!said.some((text) => first.startsWith(text))) continue;
        unheard.delete(first);
        if ((state.wagon?.waitsInHall ?? Infinity) < hall) tooEarly.push(first);
        if (!(await game.page.evaluate(({ about, hall }) => window.wholeLooks!.spotOf(about as "scene", hall), { about, hall }))) unseen.push(first);
      }
    }
    expect({ unheard: [...unheard.keys()], unseen, tooEarly }).toEqual({ unheard: [], unseen: [], tooEarly: [] });
  }, { ...onto(ride), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs, hands: ["mouse", "touch"] });
}
