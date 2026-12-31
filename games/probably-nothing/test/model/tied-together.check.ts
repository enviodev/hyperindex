// Single lines that tie one part of the game to another. Each part has checks of its own, and none of those knows whether anybody has tied it on.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { LooseToy } from "../../src/play/loose.ts";
import { nameOf } from "../../src/play/names-for-readers.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Save } from "../../src/save.ts";
import { HEAD_TOP } from "../../src/world/gm9.ts";
import { paperOf } from "./recording-canvas.ts";
import { openWorld, PICTURE } from "./world.ts";

const opening = openWorld();
/** What a ride keeps to itself. */
const inside = (ride: Ride) => ride as unknown as {
  pause(): void;
  resume(): void;
  people: { drawn: unknown[]; layer: { wants(key: string, by: string, pose: { topple?: number; toppleAside?: number }): void } };
  aboard: { oddOne: { isStill(): boolean } };
  tunnel: { mended: number[]; sight: { all: { chooseForSun(cone: unknown): void }[]; update(camera: THREE.Camera): void; changed(): void } };
};
const wordsOn = (ride: Ride) => paperOf(ride.cart.screen.canvas)!.letterings.map(({ text }) => text);

test("whoever moves the light with the keys on a ride is told what it is on", async () => {
  const world = await opening;
  world.startAgain({});
  const ride = await world.ride("genesis");
  await world.step(ride, 6);
  const [things, wrong] = [new Set<string>(), new Set<string>()];
  for (const [key, seconds] of [["KeyA", 1], ["KeyF", 1], ["KeyD", 2], ["KeyR", 0.6], ["KeyA", 2]] as const) {
    dispatchEvent(Object.assign(new Event("keydown"), { code: key }));
    await world.step(ride, seconds, () => {
      const id = ride.hands.hovered?.id;
      if (!id) return;
      things.add(id);
      if (!document.querySelector("#spoken")!.textContent!.toLowerCase().includes(`${nameOf(id)!.toLowerCase()}. e `)) wrong.add(id);
    });
    dispatchEvent(Object.assign(new Event("keyup"), { code: key }));
  }
  ride.dispose();
  expect({ isOnThings: things.size > 0, wrong: [...wrong] }).toEqual({ isOnThings: true, wrong: [] });
});

test("a hall that the player has brought down is mended on the ride, and no other is", async () => {
  const world = await opening;
  const mended: Record<string, number[]> = {};
  for (const [name, cards] of Object.entries({ before: [], after: ["cats", "yams"] } satisfies Record<string, Save["data"]["cards"]>)) {
    world.startAgain({ save: { cards } });
    const ride = await world.ride("kitties");
    mended[name] = [...inside(ride).tunnel.mended];
    ride.dispose();
  }
  expect(mended).toEqual({ before: [], after: [5] });
});

test("the den sounds like a den, and not like the last hall", { timeout: 60_000 }, async () => {
  const world = await opening;
  world.startAgain({});
  const ride = await world.ride("morning");
  ride.skipTo(ride.tunnel.halls.length - 1);
  for (let i = 0; i < 60 / PICTURE && ride.z >= ride.tunnel.endZ; i++) await world.step(ride, PICTURE);
  await world.step(ride, 1);
  const last = world.sounds.filter(({ name }) => name === "setRoom").at(-1)?.given[0];
  const isInside = ride.z < ride.tunnel.endZ;
  ride.dispose();
  expect({ isInside, last }).toEqual({ isInside: true, last: "den" });
});

test("the year is back on the television once the settings are shut", async () => {
  const world = await opening;
  world.startAgain({});
  const ride = await world.ride("genesis");
  await world.step(ride, 4);
  const before = wordsOn(ride);
  inside(ride).pause();
  await world.step(ride, 1);
  const during = wordsOn(ride);
  inside(ride).resume();
  await world.step(ride, 1);
  const after = wordsOn(ride);
  ride.dispose();
  expect({ hasYear: before.some((text) => /^20\d\d$/.test(text)), isAnother: during.join() !== before.join(), after }).toEqual({ hasYear: true, isAnother: true, after: before });
});

test("when another hall comes into sight, what the sun shines on waits for the next picture", async () => {
  const world = await opening;
  world.startAgain({});
  const ride = await world.ride("dao");
  await world.step(ride, PICTURE);
  const { tunnel: { sight } } = inside(ride);
  const { camera } = ride;
  for (let i = 0; i < 3; i++) sight.update(camera);
  let chosen = 0;
  for (const pieces of sight.all) {
    const { chooseForSun } = pieces;
    pieces.chooseForSun = (cone) => (chosen++, chooseForSun.call(pieces, cone));
  }
  sight.changed();
  const inPictures = [0, 1, 2].map(() => {
    const before = chosen;
    sight.update(camera);
    return chosen - before;
  });
  const all = sight.all.length;
  ride.dispose();
  expect(inPictures).toEqual([0, all, 0]);
});

test("whoever asks for less motion in the middle of a ride has it from then on, from the ducks, from GM-9 and from the odd one", async () => {
  const world = await opening;
  world.startAgain({ save: { caught: { looks: 0, drops: 0 } } });
  const ride = await world.ride("genesis");
  const { gfx } = world.services;
  const { people, aboard: { oddOne } } = inside(ride);
  await world.step(ride, 1);
  let rocks = 0;
  const { wants } = people.layer;
  people.layer.wants = (key, by, pose) => ((pose.topple || pose.toppleAside) && rocks++, wants.call(people.layer, key, by, pose));
  for (let i = 0; i < 30 / PICTURE && people.drawn.length === 0; i++) await world.step(ride, PICTURE);
  const seen: Record<string, unknown> = {};
  for (const isStill of [false, true]) {
    gfx.reducedMotion = isStill;
    rocks = 0;
    ride.ducks.touch(0);
    await world.step(ride, 0.7);
    seen[isStill ? "less" : "more"] = { rocks: rocks > 0, odd: oddOne.isStill() };
  }
  const [toy] = ride.looseToys.toys as [LooseToy];
  toy.object.position.set(0, 1, ride.z - 1);
  ride.caught!.hit(toy, 5, -1);
  await world.step(ride, PICTURE);
  const isOnAtOnce = toy.object.parent === ride.cart.wagon.gm9.head && Math.abs(toy.object.position.y - HEAD_TOP) < 0.01;
  ride.dispose();
  expect({ ...seen, isOnAtOnce }).toEqual({ more: { rocks: true, odd: false }, less: { rocks: false, odd: true }, isOnAtOnce: true });
});
