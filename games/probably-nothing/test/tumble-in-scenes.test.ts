// Whoever is hit in a scene has room to rock and to lie down, and gets up as the same duck. Where people lost what they had, nobody falls over.
import * as THREE from "three";
import { expect, test } from "vitest";
import { TIPS_FROM, WAYS } from "../src/life/tumble.ts";
import { QUIET_RIDES } from "../src/ride/looks-of-rides.ts";
import { roomToTumble, saysRoom } from "../src/ride/sights/room-to-tumble.ts";
import { roomOf, surroundingsOf } from "../src/ride/surroundings.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { eachScene } from "./every-scene.ts";
import { openWorld } from "./model/world.ts";
import { roomIn, wrongWith } from "./room-to-tumble.ts";
import { nameOf, scenesIn } from "./scenes-at-moments.ts";

/** Seconds of a scene, which comes round within twelve. */
const MOMENTS = [0.6, 3.4, 6.2, 9];
/** More of them, for whoever writes it down. */
const ALL = Array.from({ length: 24 }, (_, i) => i * 0.525);

test("no duck that rocks or lies is in anybody or anything, under what she stands on, or before the wagon", { timeout: 110_000 }, async () => {
  const wrong: string[] = [];
  let [ducks, fall] = [0, 0];
  await eachScene((scene) => {
    const bad = new Map<string, string>();
    for (const second of MOMENTS) {
      scene.goTo(second);
      for (const [i, { key }] of scene.people.drawn.entries()) {
        const [says] = bad.has(key) ? [] : wrongWith(scene, i, second, roomToTumble(scene.look, key));
        if (says) bad.set(key, `after ${second} s she ${says}`);
      }
    }
    const keys = scene.people.drawn.map(({ key }) => key);
    ducks += keys.length;
    fall += keys.filter((key) => roomToTumble(scene.look, key).free.length).length;
    for (const [key, says] of bad) wrong.push(`${nameOf(scene)}, ${key}: ${says}. Write "${saysRoom(roomIn(scene, key, ALL.map((second) => second + 12)))}" in src/ride/sights/room-to-tumble.ts`);
  });
  expect({ wrong, areMany: ducks > 60, fall: fall / ducks > 0.3 }).toEqual({ wrong: [], areMany: true, fall: true });
});

test("a toy at 8 m/s makes nobody fall where nobody may, at most 0.15 rad there, and elsewhere it does; whoever is told about stays on her feet", { timeout: 110_000 }, async () => {
  const world = await openWorld();
  const most: Record<string, { falls: number; leans: number }> = {};
  let [told, free] = [0, 0];
  for (const look of RIDES as readonly RideId[]) {
    const ride = await world.ride(look);
    const { onDuck } = surroundingsOf(ride);
    const found = (most[look] = { falls: 0, leans: 0 });
    for (const scene of scenesIn(look, ride)) {
      scene.goTo(1);
      ride.ducks.update(1 / 60);
      for (const [i, { key, root, size, turn }] of scene.people.drawn.entries()) for (const way of WAYS.slice(0, 2)) {
        const velocity = new THREE.Vector3(Math.sin(turn + way), 0, Math.cos(turn + way)).multiplyScalar(8);
        onDuck(i, new THREE.Vector3(0, 0.8, 0).applyMatrix4(root), velocity);
        let leans = 0;
        for (let time = 0; time < 2.6; time += 1 / 30) {
          ride.ducks.update(1 / 30);
          const { topple, toppleAside } = ride.people.layer.of(key);
          leans = Math.max(leans, Math.hypot(topple, toppleAside));
        }
        found.leans = Math.max(found.leans, leans);
        found.falls += Number(leans > TIPS_FROM + 0.01);
        if (size <= 0) throw new Error("A duck of no size.");
      }
      // Now somebody tells of it.
      const speaks = Object.create(ride, { speaksOf: { value: scene.sight.pointIn(scene.hall) } }) as typeof ride;
      for (const { key } of scene.people.drawn) {
        free += Number(roomOf(ride, key).free.length > 0);
        told += roomOf(speaks, key).free.length;
      }
    }
    ride.dispose();
  }
  const quiet = QUIET_RIDES.map((look) => most[look]!);
  expect({ quietFalls: quiet.reduce((sum, { falls }) => sum + falls, 0), quietLeans: Math.max(...quiet.map(({ leans }) => leans)) <= 0.151, others: Object.values(most).reduce((sum, { falls }) => sum + falls, 0) > 10, told, free: free > 10 }).toEqual({ quietFalls: 0, quietLeans: true, others: true, told: 0, free: true });
});
