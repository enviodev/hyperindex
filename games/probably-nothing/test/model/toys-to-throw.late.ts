import * as THREE from "three";
import { expect, test } from "vitest";
import type { LooseToy } from "../../src/play/loose.ts";
import { HIDES_AT_MOST, hides } from "../../src/ride/caught.ts";
import { QUIET_RIDES } from "../../src/ride/looks-of-rides.ts";
import { RIDES } from "../../src/together/rides.ts";
import { HEAD_TOP } from "../../src/world/gm9.ts";
import { line } from "../../src/world/line.ts";
import { Picture } from "./eye.ts";
import { rideOf, throwAtHim } from "./toys-to-throw.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

const opening = openWorld();

test("half a minute in, at least three kinds of thing that answer have been in the picture, and one of them can be thrown", { timeout: 60_000 }, async () => {
  const world = await opening;
  world.startAgain({ size: SCREENS.computer });
  const ride = await world.ride("genesis");
  const seconds: Record<string, number> = {};
  for (let time = 0; time < 30; time += PICTURE) {
    await world.step(ride, PICTURE);
    const { hands } = ride;
    const { states } = hands as unknown as { states: Map<LooseToy["grip"], unknown> };
    const kinds = new Set([...states.keys()].filter((grip) => {
      const at = hands.pointOf(grip);
      const { x, y, z } = line.toWorld(at.clone()).project(hands.camera);
      return grip.enabled && ride.z - at.z < (grip.within ?? hands.reach) && Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1;
    }).map(({ id }) => id.split("-")[0]!));
    for (const kind of kinds) seconds[kind] = (seconds[kind] ?? 0) + PICTURE;
  }
  ride.dispose();
  console.log(JSON.stringify(seconds));
  const kinds = Object.entries(seconds).filter(([, long]) => long >= 2).map(([kind]) => kind);
  expect({ areEnough: kinds.length >= 3, canBeThrown: kinds.includes("loose") }).toEqual({ areEnough: true, canBeThrown: true });
});

test("whatever GM-9 wears hides two hundredths of the picture at most, and ends below the driver's eyes", { timeout: 60_000 }, async () => {
  const world = await opening;
  const wrong: string[] = [];
  const worn: Record<string, string[]> = {};
  for (const size of [{ width: 1440, height: 900, isTouched: false }, SCREENS.phone, { width: 844, height: 390, isTouched: true }]) {
    world.startAgain({ size });
    const ride = await world.ride("genesis");
    await world.step(ride, 0.5);
    const { looseToys, camera, cart: { wagon: { gm9 } } } = ride;
    const name = `${size.width}x${size.height}`;
    for (const toy of looseToys.toys) {
      looseToys.give(toy, { isOffered: true, onTaken: () => {} }, gm9.head);
      toy.object.position.set(0, HEAD_TOP, 0);
      toy.object.quaternion.identity();
      toy.object.visible = true;
      ride.scene.updateMatrixWorld(true);
      const parts = new Set<THREE.Object3D>();
      toy.object.traverse((part) => parts.add(part));
      const share = new Picture(ride.scene, world.services.gfx.camera, { height: 300 }).shareOf((mesh) => parts.has(mesh));
      const isWorn = hides(toy, gm9, camera) <= HIDES_AT_MOST;
      if (isWorn) (worn[name] ??= []).push(toy.grip.id);
      if (isWorn && (share > HIDES_AT_MOST || share === 0)) wrong.push(`${toy.grip.id} hides ${(share * 100).toFixed(2)} of a hundred on ${name}`);
      const { max } = new THREE.Box3().setFromObject(toy.object);
      if (isWorn && max.y >= 1.72) wrong.push(`${toy.grip.id} ends ${max.y.toFixed(2)} m up on ${name}`);
      toy.object.visible = false;
    }
    ride.dispose();
  }
  expect({ wrong, worn: Object.values(worn).map(({ length }) => length) }).toEqual({ wrong: [], worn: [5, 3, 5] });
});

test("one that is thrown at him from any side while the wagon goes on gets to him", { timeout: 60_000 }, async () => {
  const world = await opening;
  world.startAgain({ size: SCREENS.phone });
  const ride = await world.ride("dao");
  const { gm9 } = ride.cart.wagon;
  const { knock } = gm9;
  let hits = 0;
  gm9.knock = (from) => (hits++, knock.call(gm9, from));
  const missed: string[] = [];
  let i = 0;
  await world.step(ride, 14);
  for (const x of [-1.2, -1, 1, 1.2]) for (const y of [0.05, 0.8]) for (const z of [-2.4, -4.4]) {
    const before = hits;
    const { toys } = ride.looseToys;
    const toy = toys.filter(({ keeper }) => !keeper)[i++ % 3]!;
    throwAtHim(ride, toy, new THREE.Vector3(x, y, z));
    await world.step(ride, 1.4);
    if (hits === before) missed.push(`${toy.grip.id} from ${x}, ${y}, ${z} at ${ride.speed.toFixed(1)} m/s`);
  }
  ride.dispose();
  expect(missed).toEqual([]);
});

test.each(RIDES)("on the ride %s nobody says anything else, or later, because toys are thrown at GM-9 all the way", { timeout: 120_000 }, async (id) => {
  const world = await opening;
  const quiet = await rideOf(world, id, null);
  const thrown = await rideOf(world, id, 1.3);
  const isQuiet = [...QUIET_RIDES, "letters"].includes(id);
  console.log(`${id}: ${thrown.hits} hits, ${thrown.answers} answers, ${thrown.seconds} s`);
  expect({ seconds: thrown.seconds, lines: thrown.lines, areHits: thrown.hits > 10, answers: isQuiet ? thrown.answers === 0 : thrown.answers <= 3, lost: thrown.lost }).toEqual({ seconds: quiet.seconds, lines: quiet.lines, areHits: true, answers: true, lost: [] });
});
