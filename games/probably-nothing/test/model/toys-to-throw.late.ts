import * as THREE from "three";
import { expect, test } from "vitest";
import type { Grip } from "../../src/play/hands.ts";
import { type LooseToy, TOY_RADIUS } from "../../src/play/loose.ts";
import { HIDES_AT_MOST, hides } from "../../src/ride/caught.ts";
import { QUIET_RIDES } from "../../src/ride/looks-of-rides.ts";
import { RIDES } from "../../src/together/rides.ts";
import { HEAD_TOP } from "../../src/world/gm9.ts";
import { line } from "../../src/world/line.ts";
import { Picture } from "./eye.ts";
import { play } from "./play.ts";
import { rideOf, throwAtHim } from "./toys-to-throw.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

const opening = openWorld();

test("half a minute in, at least three kinds of thing that answer have been in the picture, and one of them can be thrown, on a computer and a phone", { timeout: 120_000 }, async () => {
  const world = await opening;
  const found: Record<string, { areEnough: boolean; canBeThrown: boolean }> = {};
  for (const [name, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const ride = await world.ride("genesis");
    const { hands } = ride;
    // Whoever has a finger has put it on the glass once.
    world.point(0, 0.9, "pointerdown");
    world.point(0, 0.9, "pointerup");
    if (!size.isTouched) world.point(0, 0.05);
    const seconds: Record<string, number> = {};
    for (let time = 0; time < 30; time += PICTURE) {
      await world.step(ride, PICTURE);
      const { states, reachOf } = hands as unknown as { states: Map<Grip, unknown>; reachOf(grip: Grip): number };
      const kinds = new Set([...states.keys()].filter((grip) => {
        const at = line.toWorld(hands.pointOf(grip));
        const isInReach = at.distanceTo(hands.camera.position) < (grip.within ?? reachOf.call(hands, grip));
        const { x, y, z } = at.project(hands.camera);
        return grip.enabled && isInReach && Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1;
      }).map(({ id }) => id.split("-")[0]!));
      for (const kind of kinds) seconds[kind] = (seconds[kind] ?? 0) + PICTURE;
    }
    ride.dispose();
    const kinds = Object.entries(seconds).filter(([, long]) => long >= 2).map(([kind]) => kind);
    found[name] = { areEnough: kinds.length >= 3, canBeThrown: kinds.includes("loose") };
  }
  const both = { areEnough: true, canBeThrown: true };
  expect(found).toEqual({ computer: both, phone: both });
});

test("whatever GM-9 wears hides two hundredths of the picture at most, and ends below the driver's eyes", { timeout: 60_000 }, async () => {
  const world = await opening;
  const wrong: string[] = [];
  const worn: Record<string, string[]> = {};
  for (const size of [{ width: 1440, height: 900, isTouched: false }, SCREENS.phone, { width: 844, height: 390, isTouched: true }]) {
    world.startAgain({ size });
    const ride = await world.ride("genesis");
    // Nobody throws anything before the wagon goes, and on a phone the eyes come up only then.
    await world.step(ride, 8);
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

/** Beside the wagon, metres from its middle, and a ride for each. */
const SIDES = [["dao", -1.2], ["kitties", -1], ["defi", 1], ["peg", 1.2]] as const;
test("one that is thrown at him from any side while the wagon goes on gets to him", { timeout: 120_000 }, async () => {
  const world = await opening;
  const missed: string[] = [];
  let i = 0;
  for (const [id, x] of SIDES) {
    world.startAgain({ size: SCREENS.phone });
    const ride = await world.ride(id);
    const { gm9 } = ride.cart.wagon;
    const { knock } = gm9;
    let hits = 0;
    gm9.knock = (from) => (hits++, knock.call(gm9, from));
    await world.step(ride, 5);
    for (const y of [0.05, 0.8]) for (const z of [-2.4, -4.4, -7, -9]) {
      for (let waited = 0; ride.speed < 1 && waited < 60; waited += PICTURE) await world.step(ride, PICTURE);
      expect(ride.speed).toBeGreaterThanOrEqual(1);
      const before = hits;
      const free = ride.looseToys.toys.filter(({ keeper }) => !keeper);
      const toy = free[i++ % Math.min(3, free.length)]!;
      throwAtHim(ride, toy, new THREE.Vector3(x, y, z));
      await world.step(ride, 1.9);
      if (hits === before) missed.push(`${toy.grip.id} from ${x}, ${y}, ${z} on ${id} at ${ride.speed.toFixed(1)} m/s`);
    }
    ride.dispose();
  }
  expect(missed).toEqual([]);
});

test.each(RIDES)("on the ride %s nobody says anything else, or later, because toys are thrown at GM-9 all the way, and he has answered in all three ways unless it is a quiet one", { timeout: 120_000 }, async (id) => {
  const world = await opening;
  const quiet = await rideOf(world, id, null);
  const thrown = await rideOf(world, id, 1.3);
  const isQuiet = [...QUIET_RIDES, "letters"].includes(id);
  expect({ seconds: thrown.seconds, lines: thrown.lines, areHits: thrown.hits > 10, answers: isQuiet ? thrown.answers === 0 : thrown.answers === 3, lost: thrown.lost }).toEqual({ seconds: quiet.seconds, lines: quiet.lines, areHits: true, answers: true, lost: [] });
});

/** Pixels on a phone below which a toy is a dot under a finger, and the seconds that somebody needs to see it, to think of it and to tap it. */
const TAPPED = { pixels: 28, seconds: 2 };
test("whoever has a phone and only looks has one toy of every ordinary ride before the eyes for long enough to tap it", { timeout: 400_000 }, async () => {
  const world = await opening;
  const longest: Record<string, number> = {};
  for (const id of RIDES.filter((ride) => !QUIET_RIDES.includes(ride))) {
    world.startAgain({ size: SCREENS.phone });
    const ride = await world.ride(id);
    const seconds = new Map<LooseToy, number>();
    const eye = new THREE.Vector3();
    await play(world, ride, "only looks", { each: () => {
      // The ride's own camera is on the straight line, and this one is where the line goes.
      const { camera } = world.services.gfx;
      camera.getWorldPosition(eye);
      for (const toy of ride.looseToys.toys) {
        const at = line.toWorld(toy.object.position.clone());
        const pixels = ((TOY_RADIUS * 1.4) / at.distanceTo(eye) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) * SCREENS.phone.height;
        const { x, y, z } = at.project(camera);
        if (pixels >= TAPPED.pixels && z < 1 && Math.abs(x) < 1 && Math.abs(y) < 1) seconds.set(toy, (seconds.get(toy) ?? 0) + PICTURE);
      }
    } });
    ride.dispose();
    longest[id] = Math.max(0, ...seconds.values());
  }
  const tooShort = Object.entries(longest).filter(([, seconds]) => seconds < TAPPED.seconds).map(([ride]) => ride);
  // Head has something to do or a street at each of its stops.
  expect(tooShort).toEqual(["head"]);
});
