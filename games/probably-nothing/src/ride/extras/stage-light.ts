import { smoothstep } from "../../engine/math.ts";
import { hallLamps, STAGE } from "../../world/hall-light.ts";
import type { RideId } from "../../together/rides.ts";
import type { LoadExtra } from "../extras.ts";

/**
 * How bright the lamp over a scene is, in candela, by its hall and its side: the least that brings what is in it to 56 of 100, or as much as looks
 * like a lamp in a hall and no more. Whatever can be made out without one isn't here. test/light/stage-light.test.ts works them out again.
 */
export const STAGE_LEVELS: Partial<Record<RideId, Partial<Record<`${number} ${"left" | "right"}`, number>>>> = {
  genesis: { "1 right": 2.5 },
  dao: { "2 right": 3.5, "7 right": 6 },
  kitties: { "2 right": 6, "7 right": 6 },
  defi: { "6 left": 6, "6 right": 5, "8 left": 6, "8 right": 6 },
  jpegs: { "1 right": 3.5, "2 right": 4.5, "7 right": 4.5, "8 right": 4.5 },
  peg: { "1 right": 3.5, "3 right": 4.5, "7 right": 6 },
  merge: { "2 right": 3, "7 left": 5, "8 left": 4.5 },
  halt: { "1 right": 6, "2 left": 4.5, "4 left": 6, "7 left": 2.5 },
  weekend: { "1 right": 5.5 },
  letters: { "6 right": 4 },
  head: { "5 left": 4, "9 right": 4 },
  // It is still night, and it may stay that.
  locks: { "2 left": 1.5, "6 left": 1 },
  morning: { "4 left": 2 },
};
/** Metres before a scene at which its lamp comes on, and behind it at which it goes out. */
const LIT = { from: 10, until: 3 };
/** Seconds that both take. */
const SECONDS = 1.5;

/** A light on whatever the story tells of. It comes on as the wagon comes up to it, and nobody sees where it hangs. */
export const load: LoadExtra = async (ride, look) => {
  const levels = STAGE_LEVELS[look as RideId];
  if (!levels) return null;
  // The scenes that need one stand far enough apart that never more than two are lit.
  const lamps: { side: -1 | 1; z: number; level: number; share: number }[] = [];
  for (const sight of ride.sights) {
    const { x, z } = sight.pointIn(sight.hall)!, side = x < 0 ? -1 : 1, level = levels[`${sight.hall} ${side < 0 ? "left" : "right"}`];
    if (level !== undefined) lamps.push({ side, z, level, share: 0 });
  }
  return {
    update(dt) {
      for (const [i, lamp] of lamps.entries()) {
        const ahead = ride.z - lamp.z, isNear = ahead < LIT.from && ahead > -LIT.until;
        // Whoever rushes past gets no lamp that comes on and goes out in one breath.
        if (!isNear) lamp.share = Math.max(0, lamp.share - dt / SECONDS);
        else if (!ride.fast) lamp.share = Math.min(1, lamp.share + dt / SECONDS);
        hallLamps.setStage(i % STAGE.most, lamp.side, lamp.z, lamp.level * smoothstep(0, 1, lamp.share));
      }
    },
    dispose() {
      for (let i = 0; i < STAGE.most; i++) hallLamps.setStage(i, 1, 0, 0);
    },
  };
};
