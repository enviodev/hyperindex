import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import type { Sight } from "../../src/ride/sights/sight.ts";
import { STAGE_LEVELS } from "../../src/ride/extras/stage-light.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { hallLamps, STAGE } from "../../src/world/hall-light.ts";
import { line } from "../../src/world/line.ts";
import { openWorld, PICTURE, SCREENS } from "../model/world.ts";
import { type Dot, LightOnPaper, lstarOf } from "./lens-on-paper.ts";
import { paintOf } from "./paint.ts";

// What the story tells of can be made out before any lamp of a hall is lit: from the wagon, where it stops, in what light the sun leaves there.

/** Out of 100. A scene in its own paint has to have the first. A lamp aims at the second, and where the night is part of the story at the third. */
const BRIGHT = { enough: 48, aimedAt: 56, atNight: 52 } as const;
/** Candela. More than the most is a spot on a stage, and not a lamp in a hall. */
const LEVELS = { step: 0.5, most: 6 } as const;
const NIGHT: ReadonlySet<string> = new Set<RideId>(["locks"]);
const EYES = 1.55;

interface Inside {
  sights: readonly (Sight & { group: THREE.Group; point: THREE.Vector3 })[];
  splashes: { isFirst: boolean; lights: THREE.PointLight[]; update(dt: number, daylight: Ride["daylight"], eye: THREE.Vector3): void };
}
interface Scene {
  ride: string;
  name: `${number} ${"left" | "right"}`;
  /** Without a lamp, with the one of the table, and what the rule says that the table should have. */
  before: number;
  lit: number;
  rule: number;
}
const scenes: Scene[] = [];
/** How much its lamp adds to things that it isn't for, in L*, at most. */
const spilt = { onTheOtherWall: 0, threeMetresOn: 0 };
/** How many lamps would be on at one place of the line, at most. */
let together = 0;

const levelOf = (id: string, name: Scene["name"]): number => STAGE_LEVELS[id as RideId]?.[name] ?? 0;
/** The light that a scene is in, seen from where the wagon stops for it, on a line that is straight. */
function lightAt(ride: Ride, id: RideId, z: number): () => LightOnPaper {
  const { splashes } = ride as unknown as Inside;
  for (const hall of ride.tunnel.halls) hall.level = 0;
  ride.tunnel.update(0, z);
  ride.daylight.setTime(id);
  ride.daylight.update(0, z, ride.camera);
  splashes.isFirst = true;
  for (const light of splashes.lights) light.intensity = 0;
  splashes.update(0.01, ride.daylight, new THREE.Vector3(0, EYES, z));
  const points = splashes.lights.filter(({ intensity }) => intensity > 0).map(({ position, color, intensity, distance, decay }) => ({ position: position.toArray(), color: color.toArray().map((part) => part * intensity) as [number, number, number], distance, decay }));
  return () => LightOnPaper.of(ride, new THREE.Vector3(0, -1, 0)).with(points);
}
const ruleFor = (id: string, seen: (level: number) => number): number => {
  if (seen(0) >= BRIGHT.enough) return 0;
  let level: number = LEVELS.step;
  while (level < LEVELS.most && seen(level) < (NIGHT.has(id) ? BRIGHT.atNight : BRIGHT.aimedAt)) level += LEVELS.step;
  return level;
};

beforeAll(async () => {
  const size = { ...SCREENS.computer, isStill: true }, world = await openWorld({ size });
  for (const id of RIDES) {
    world.startAgain({ size });
    const ride = await world.ride(id);
    line.lay([]);
    const stops = ride.stops.filter(({ kind }) => kind === "scene");
    const lamps: number[] = [];
    for (const sight of (ride as unknown as Inside).sights) {
      const { group, point: at, hall } = sight, side = at.x < 0 ? -1 : 1;
      const stop = stops.reduce((nearest, one) => (Math.abs(one.z - at.z - 4.4) < Math.abs(nearest.z - at.z - 4.4) ? one : nearest));
      ride.z = stop.z;
      ride.people.begin();
      sight.update(0.1);
      ride.people.end();
      const now = lightAt(ride, id, stop.z), eye = new THREE.Vector3(0, EYES, stop.z);
      group.visible = true;
      const paint = paintOf(group);
      group.visible = false;
      const dot = (place: THREE.Vector3): Dot => ({ paint, at: place, normal: new THREE.Vector3(eye.x - place.x, 0, eye.z - place.z).normalize(), eye });
      const seen = (level: number, place = at): number => {
        hallLamps.setStage(0, side, at.z, level);
        const found = lstarOf(now().seen(dot(place)));
        hallLamps.setStage(0, side, at.z, 0);
        return found;
      };
      const name: Scene["name"] = `${hall} ${side < 0 ? "left" : "right"}`, level = levelOf(id, name);
      scenes.push({ ride: id, name, before: seen(0), lit: seen(level), rule: ruleFor(id, seen) });
      if (level === 0) continue;
      lamps.push(at.z);
      const adds = (x: number, z: number): number => Math.max(...[0.3, 1.2, 2].map((y) => seen(level, new THREE.Vector3(x, y, z)) - seen(0, new THREE.Vector3(x, y, z))));
      spilt.onTheOtherWall = Math.max(spilt.onTheOtherWall, adds(-side * 1.4, at.z), adds(-side * 2, at.z));
      spilt.threeMetresOn = Math.max(spilt.threeMetresOn, adds(at.x, at.z + 3), adds(at.x, at.z - 3));
    }
    // Ten metres before it, three after it, and what the lamp takes to go out at full speed.
    for (const z of lamps) together = Math.max(together, lamps.filter((other) => Math.abs(other - z) < 13 + 6).length);
    ride.dispose();
  }
}, 200_000);

test("whatever the story tells of is bright enough to be made out from the wagon, on every ride", () => {
  expect({ many: scenes.length > 50, tooDark: scenes.filter(({ lit }) => lit < BRIGHT.enough).map(({ ride, name, lit }) => `${ride} ${name}: ${lit.toFixed(1)}`) }).toEqual({ many: true, tooDark: [] });
});
test("a lamp is as bright as its scene needs, and what was bright has none", () => {
  const wanted: Record<string, Record<string, number>> = {};
  for (const { ride, name, rule } of scenes) if (rule > 0) (wanted[ride] ??= {})[name] = rule;
  expect(STAGE_LEVELS).toEqual(wanted);
});
test("it is for its scene, and no other", () => {
  expect({ other: spilt.onTheOtherWall < 0.05, beside: spilt.threeMetresOn <= 1.5, together: together <= STAGE.most }).toEqual({ other: true, beside: true, together: true });
});

/** Drives up to the first lamp of a ride, and says how bright it was in each picture. */
async function rideUpTo(options: { isStill: boolean; isFast: boolean }): Promise<{ most: number; fastest: number; whenStanding: number; after: number }> {
  const size = { ...SCREENS.computer, isStill: options.isStill }, world = await openWorld({ size });
  world.startAgain({ size });
  const ride = await world.ride("peg"), shares: number[] = [];
  const setStage = hallLamps.setStage;
  let share = 0, whenStanding = 0;
  const wanted = levelOf("peg", "1 right");
  hallLamps.setStage = (which, side, z, level) => {
    if (which === 0) share = level / wanted;
    setStage.call(hallLamps, which, side, z, level);
  };
  if (options.isFast) Object.defineProperty(ride, "fast", { get: () => true });
  const at = ride.sights[0]!.pointIn(1)!.z;
  ride.skipTo(0);
  for (let i = 0; ride.z > at - 12 && i < 60 / PICTURE; i++) {
    if (options.isFast) ride.z -= 6 * PICTURE;
    await world.step(ride, PICTURE);
    shares.push(share);
    if (Math.abs(ride.z - at - 4.4) < 0.5) whenStanding = Math.max(whenStanding, share);
  }
  hallLamps.setStage = setStage;
  ride.dispose();
  return { most: Math.max(...shares), fastest: Math.max(...shares.slice(1).map((now, i) => Math.abs(now - shares[i]!) / PICTURE)), whenStanding, after: shares.at(-1)! };
}
test("it comes on before the wagon stands there, softly, and is out again behind it", { timeout: 60_000 }, async () => {
  const told = [];
  for (const isStill of [false, true]) {
    const { most, fastest, whenStanding, after } = await rideUpTo({ isStill, isFast: false });
    told.push({ isLit: whenStanding > 0.99 && most <= 1, isSoft: fastest <= 1.02, after });
  }
  expect(told).toEqual([{ isLit: true, isSoft: true, after: 0 }, { isLit: true, isSoft: true, after: 0 }]);
});
test("nothing flares up beside a wagon that races past", async () => {
  expect((await rideUpTo({ isStill: false, isFast: true })).most).toBe(0);
});
