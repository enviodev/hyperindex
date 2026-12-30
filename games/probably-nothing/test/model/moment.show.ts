import { writeFileSync } from "node:fs";
import * as THREE from "three";
import { test } from "vitest";
import { openMisplaced } from "../shared/misplaced.ts";
import { Picture } from "./eye.ts";
import { type Playing, recordRide } from "./recording.ts";
import { paperOf } from "./recording-canvas.ts";
import { openWorld, PICTURE } from "./world.ts";

export interface SeenThing {
  name: string;
  /** Percent of the picture. */
  share: number;
  metres: number;
}
export interface ToldMoment {
  hall: number;
  second: number;
  speed: number;
  line: string | null;
  lit: string[];
  things: SeenThing[];
}

// Run by ../../scripts/show-moment.ts, which prints it.
const { RIDE, SECOND, HOW, INTO } = process.env;
test(`what is seen at second ${SECOND} of the ride ${RIDE}`, async () => {
  const at = Number(SECOND);
  let told: ToldMoment | null = null;
  await recordRide(await openWorld(), {
    ride: RIDE!, ...(JSON.parse(HOW!) as Playing), until: at + PICTURE,
    each: ({ ride, second, hall, line }) => {
      if (told || second < at) return;
      const picture = new Picture(ride.scene, ride.hands.camera, { height: 180 });
      const { nameOf } = openMisplaced(() => ride, (drawn) => paperOf(drawn)?.letterings.map(({ text }) => text) ?? []);
      const found = new Map<string, { pixels: number; metres: number }>();
      for (const { seen } of picture.pixels()) {
        if (!seen) continue;
        const name = nameOf(seen.mesh as Parameters<typeof nameOf>[0], seen.mesh instanceof THREE.InstancedMesh ? seen.instance : -1);
        const known = found.get(name) ?? { pixels: 0, metres: Infinity };
        found.set(name, { pixels: known.pixels + 1, metres: Math.min(known.metres, seen.metres) });
      }
      told = {
        hall, second, speed: ride.speed, line: line && `${line.who}: ${line.text}`, lit: ride.hands.breathing.map(({ id }) => id),
        things: [...found].map(([name, { pixels, metres }]) => ({ name, share: (pixels / picture.width / picture.height) * 100, metres })).sort((one, other) => other.share - one.share),
      };
    },
  });
  if (!told) throw new Error(`The ride ${RIDE} is over before second ${SECOND}.`);
  writeFileSync(INTO!, JSON.stringify(told));
});
