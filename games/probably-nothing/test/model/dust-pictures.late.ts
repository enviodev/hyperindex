// How many of those who go on a ride get to see what the dust draws there, and that nobody speaks then. Everybody goes from the very beginning, for what is said in one hall decides when it is quiet in the next. About two minutes.
import * as THREE from "three";
import { expect, test } from "vitest";
import { DUST_PICTURES, dustPictureUniforms } from "../../src/world/dust-pictures.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { MET, PLAYERS } from "./attention.ts";
import { Picture } from "./eye.ts";
import { recordRide } from "./recording.ts";
import { openWorld, PICTURE } from "./world.ts";

const opening = openWorld();
const SEEDS = Number(process.env["SEEDS"] ?? 1);
/** The least share of all runs. In the last ride there is no hall with a hole in which it is quiet for whoever does the work: they reach the last beam while the story is still being told. So the duck is for whoever takes their time. */
const LEAST: Readonly<Record<string, number>> = { head: MET.runs.dust, morning: 0.35 };

test.for(DUST_PICTURES)("$what is seen by enough of those who come through the ride $ride", { timeout: 1_800_000 }, async ({ what, ride: id, hall, at: { x, y, into } }) => {
  const world = await opening, at = new THREE.Vector3(x, y, -hall * HALL_LENGTH - into), runs: { who: string; seed: number; seen: number; begins: number; talks: number }[] = [];
  for (const [who, playing] of Object.entries(PLAYERS)) for (let seed = 1; seed <= SEEDS; seed++) {
    let [looks, found, last, begins, talks, saidAt] = [0, 0, -Infinity, 0, 0, -Infinity], isOn = false;
    await recordRide(world, {
      ...playing, ride: id, seed,
      each({ ride, second }) {
        const isDrawn = dustPictureUniforms.uPictureHole.value >= 0;
        if (isDrawn && !isOn) begins++;
        // The quiet after a line of the story, by src/engine/one-at-a-time.ts.
        if (ride.teller.says === "story") saidAt = second;
        if (isDrawn && second - saidAt < 3.5 - PICTURE) talks++;
        isOn = isDrawn;
        const begun = ride.attention.begun.find((one) => one.id === what);
        if (begun && ride.attention.second < begun.ends && second - last >= 0.2) {
          [last, looks] = [second, looks + 1];
          if (new Picture(ride.scene, ride.hands.camera, { height: 90 }).sees(at)) found++;
        }
        if ((begun && ride.attention.second >= begun.ends) || ride.hallIndex > hall + 1) ride.onDone?.({} as never);
      },
    });
    runs.push({ who, seed, seen: looks > 0 ? found / looks : 0, begins, talks });
  }
  const share = runs.filter(({ seen }) => seen >= MET.seen).length / runs.length;
  expect({ isMet: share >= LEAST[id]!, isCalm: runs.every(({ begins, talks }) => begins <= 1 && talks === 0) }, `Seen in ${share} of them: ${runs.map(({ who, seed, seen }) => `${who} ${seed} ${seen.toFixed(2)}`).join("; ")}`).toEqual({ isMet: true, isCalm: true });
});
