import { writeFileSync } from "node:fs";
import * as THREE from "three";
import { test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import type { SaveData } from "../../src/save.ts";
import { Picture } from "../model/eye.ts";
import { openWorld } from "../model/world.ts";
import { GRID, LETTERS, MOMENTS, RESTS, type ToldMoment } from "./moments.ts";
import { onto } from "./look-around.ts";

/** Pixels of the picture that is worked out. The letters are as high as in one of 720. */
const HIGH = 360;
/** Metres. A browser doesn't tell of anything further away. */
const FURTHEST = 100;
/** Its pixels around a place that count as right beside it: at an edge, either side of that is right. */
const BESIDE = [-2, -1, 0, 1, 2];

// Run by ./looks-as-worked-out.check.ts.
test("what the model sees at each moment", async () => {
  const world = await openWorld();
  const told: ToldMoment[] = [];
  let boarded = null as { id: string; ride: Ride } | null;
  for (const { ride: id, halls } of MOMENTS) {
    // The browser rides on from one place to the next, and whatever was being said there goes on.
    if (boarded?.id !== id) {
      boarded?.ride.dispose();
      world.startAgain({ save: onto(id).save as Partial<SaveData> });
      boarded = { id, ride: await world.ride(id) };
      await world.step(boarded.ride, 1);
    }
    const { ride } = boarded;
    ride.brakes.delete("test");
    ride.skipTo(halls);
    await world.step(ride, 1 / 30);
    ride.brakes.set("test", 0);
    world.point(RESTS.x, RESTS.y);
    await world.step(ride, RESTS.seconds);
    const { camera } = ride.hands;
    const picture = new Picture(ride.scene, camera, { height: HIGH });
    const { talk } = world.services;
    told.push({
      eye: { at: camera.position.toArray(), ahead: camera.getWorldDirection(new THREE.Vector3()).toArray(), high: camera.fov },
      lit: ride.hands.breathing.map(({ id }) => id).sort(),
      saying: talk.busy ? (talk.line?.[1] ?? null) : null,
      metres: GRID.map(({ x, y }) => {
        const beside = BESIDE.flatMap((right) => BESIDE.map((down) => picture.at(((x + 1) / 2) * picture.width + right, ((1 - y) / 2) * picture.height + down)?.metres ?? Infinity));
        const [least, most] = [Math.min(...beside), Math.max(...beside)];
        return least === Infinity ? null : ([least, Math.min(most, FURTHEST)] as const);
      }),
      words: [...new Set(picture.letterings.filter(({ high, share, facing }) => high * (720 / HIGH) >= LETTERS && share === 1 && facing > 0.3).map(({ text }) => text.trim()))].sort(),
    });
  }
  writeFileSync(process.env["INTO"]!, JSON.stringify(told));
});
