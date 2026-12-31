// After the shop has shut, whoever still has a ticket gets paper money for it. No duck comes back to anybody.
import * as THREE from "three";
import { expect, test } from "vitest";
import { eyesBefore, type Shown, scenesOf } from "./scenes-at-moments.ts";
import { shareSeen, type Solid, touches } from "./solid.ts";

/** Halls of the halt in which the shop has shut for good. */
const SHUT_FROM = 5;
/** Metres round a guest in which no duck to buy may be, and that a thing may move between two pictures. */
const [NEAR, JUMP] = [0.4, 0.05];
const LOOP = 8.8;

async function afterTheClosing(): Promise<Shown[]> {
  return (await scenesOf("halt")).filter(({ hall }) => hall >= SHUT_FROM);
}
test("in 100 moments nobody before the shop has a duck from it", async () => {
  const scenes = await afterTheClosing();
  const near: string[] = [];
  for (const scene of scenes)
    for (let i = 0; i < 100; i++) {
      scene.goTo((i / 100) * LOOP * 2);
      const toys = scene.parts().filter(({ name }) => /bird|duck/.test(name));
      const guests = [...scene.ducks(), ...scene.wings()].filter(({ box }) => box.min.y < 0.6);
      for (const toy of toys) for (const guest of guests) if (touches(toy, guest, NEAR)) near.push(`${i}: ${toy.name} and ${guest.name}`);
    }
  expect({ scenes: scenes.length, near }).toEqual({ scenes: 1, near: [] });
}, 60_000);

/** Where the corners of what is drawn are. */
const cornersOf = ({ pieces }: Solid): THREE.Vector3[] => pieces.flatMap(({ skin: { box: { min, max } }, matrix }) => [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z).applyMatrix4(matrix)))));
test("nothing before the shop jumps, not even where it begins again", async () => {
  const jumps = new Map<string, number>();
  for (const scene of await afterTheClosing()) {
    let before = new Map<string, THREE.Vector3[]>();
    for (let frame = 0; frame <= (LOOP + 1) * 60; frame++) {
      scene.goTo(frame / 60);
      const now = new Map([...scene.parts(), ...scene.ducks(), ...scene.wings()].map((one) => [one.name, cornersOf(one)]));
      for (const [name, corners] of now) {
        const metres = Math.max(...(before.get(name) ?? corners).map((corner, i) => corner.distanceTo(corners[i] ?? corner)));
        if (metres > Math.max(JUMP, jumps.get(name) ?? 0)) jumps.set(name, metres);
      }
      before = now;
    }
  }
  expect([...jumps]).toEqual([]);
}, 60_000);

test("one sees the money handed over and kept, and the duck stay where it is", async () => {
  const [scene] = await afterTheClosing();
  const eye = eyesBefore(scene!);
  const isSeen = (name: string, second: number): boolean => {
    scene!.goTo(second);
    const parts = scene!.parts();
    const thing = parts.find((part) => part.name === name)!;
    return shareSeen(thing, [...parts.filter((part) => part !== thing), ...scene!.ducks(), ...scene!.wings()], eye) > 0.5;
  };
  // A scene only goes forwards, so this is in the order of the loop.
  expect({ handedOver: [1.6, 2, 2.4].map((second) => isSeen("price", second)), kept: [4.4, 5.4, 6.4].map((second) => isSeen("price", second)), duck: Array.from({ length: 20 }, (_, i) => isSeen("bird", LOOP + (i / 20) * LOOP)).filter((seen) => !seen).length }).toEqual({ handedOver: [true, true, true], kept: [true, true, true], duck: 0 });
}, 60_000);

test("what is handed over is flat and longer than it is wide, as paper money is and no coin", async () => {
  const [scene] = await afterTheClosing();
  scene!.goTo(2);
  const price = scene!.parts().find(({ name }) => name === "price")!;
  const [thick, wide, long] = price.pieces.reduce((box, { skin }) => box.union(skin.box), new THREE.Box3()).getSize(new THREE.Vector3()).toArray().toSorted((one, other) => one - other);
  expect({ isFlat: thick! < long! / 3, isLong: wide! < long! * 0.8 }).toEqual({ isFlat: true, isLong: true });
}, 60_000);
