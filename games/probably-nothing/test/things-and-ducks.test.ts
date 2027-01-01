// Beside the line a thing touches a duck, and isn't stuck in it: anybody who rides by sees where the one ends and the other begins.
import * as THREE from "three";
import { expect, test } from "vitest";
import { Market } from "../src/ride/rooms/market.ts";
import type { People } from "../src/ride/rooms/people.ts";
import type { RoomHost } from "../src/ride/rooms/room.ts";
import { ENVELOPE_RIDES, EnvelopeStory } from "../src/envelope/chapters.ts";
import { HATCH } from "../src/ride/sights/counter.ts";
import { RIDES } from "../src/together/rides.ts";
import { notOwed, type Shown, scenesOf, seconds, troupeOf } from "./scenes-at-moments.ts";
import { depth, depthAt, eachPoint, shareOutside, type Solid, solidOf } from "./solid.ts";

/** Metres of a thing in a duck, or of a duck in a thing, that nobody sees. */
const ALLOWED = 0.04;
/** Of what has to be seen when a thing belongs in a duck. */
const SHOWS = 0.5;

interface Shared {
  part: string;
  metres: number;
  says: string;
}
/** Every pair of a thing and a duck that share more room than they may, when it is worst. */
function inEachOther(scene: Shown): Shared[] {
  const worst = new Map<string, Shared>();
  for (const second of seconds()) {
    scene.goTo(second);
    const ducks = scene.ducks();
    for (const part of scene.parts())
      for (const duck of ducks) {
        const [one, other] = [depth(part, duck), depth(duck, part)];
        const { metres, at } = one.metres > other.metres ? one : other;
        if (metres <= ALLOWED || metres <= (worst.get(`${part.name} ${duck.name}`)?.metres ?? 0)) continue;
        const [x, y, z] = scene.group.worldToLocal(at.clone()).toArray();
        const away = scene.group.worldToLocal(part.box.getCenter(new THREE.Vector3())).sub(scene.group.worldToLocal(duck.box.getCenter(new THREE.Vector3()))).setY(0).setLength(metres + 0.01);
        worst.set(`${part.name} ${duck.name}`, { part: part.name, metres, says: `${part.name} and ${duck.name}: ${metres.toFixed(3)} m at second ${second.toFixed(1)}, at ${x!.toFixed(2)}, ${y!.toFixed(2)}, ${z!.toFixed(2)} of the scene. Move it by ${away.x.toFixed(2)}, 0, ${away.z.toFixed(2)}` });
      }
  }
  return [...worst.values()];
}
function wrongIn(scene: Shown): { scene: Shown; says: string }[] {
  const shared = inEachOther(scene);
  const named = Object.keys(scene.touches);
  const wrong = shared.filter(({ part }) => !named.includes(part)).map(({ says }) => says);
  // A reason is about one duck. Whoever else is in it has none.
  for (const name of named) {
    const all = shared.filter(({ part }) => part === name);
    if (!all.length) wrong.push(`${name} is no longer inside of a duck, so \`touches\` needn't say so`);
    if (all.length > 1) wrong.push(`${name} is inside of ${all.length} ducks: ${all.map(({ says }) => says).join("; ")}`);
  }
  return wrong.map((says) => ({ scene, says }));
}
test.each(RIDES)("%s: nothing is inside of a duck, unless its scene says why", async (look) => {
  expect(notOwed("ducks", look, (await scenesOf(look)).flatMap(wrongIn))).toEqual([]);
}, 60_000);
/** The front of a hatch: so far before its back, and what is under the shelf is wall. */
const FRONT = { face: 0.2, under: HATCH.hole.bottom - 0.07 };
/** Metres that whoever stands behind a hatch comes out through the wall under it. Those who stand before it have their middle there. */
function throughTheFront(scene: Shown): { scene: Shown; says: string }[] {
  const worst = new Map<string, number>();
  for (const second of seconds()) {
    scene.goTo(second);
    const shop = (scene.sight as unknown as { parts: Record<string, THREE.Object3D> }).parts["shop"]!;
    const front = solidOf(shop)!;
    for (const duck of scene.ducks()) {
      if (shop.worldToLocal(duck.box.getCenter(new THREE.Vector3())).z > FRONT.face) continue;
      eachPoint(duck, (at) => {
        const { x, y, z } = shop.worldToLocal(at.clone());
        if (y < FRONT.under && z > FRONT.face && Math.abs(x) < HATCH.wide / 2 && depthAt(front, at) <= 0) worst.set(duck.name, Math.max(z - FRONT.face, worst.get(duck.name) ?? 0));
      });
    }
  }
  return [...worst].filter(([, metres]) => metres > 0).map(([name, metres]) => ({ scene, says: `${name} comes ${metres.toFixed(2)} m out of the wall under the hatch` }));
}
test("whoever stands in a hatch stands behind its wall", async () => {
  const wrong: string[] = [];
  for (const look of RIDES) wrong.push(...notOwed("ducks", look, (await scenesOf(look)).filter(({ touches }) => /in the hatch/.test(touches["shop"] ?? "")).flatMap(throughTheFront)));
  expect(wrong).toEqual([]);
}, 60_000);
test("nor in the scenes that only the tale of the envelope has", async () => {
  const story = new EnvelopeStory();
  const wrong: string[] = [];
  for (const ride of ENVELOPE_RIDES) wrong.push(...notOwed("ducks", `envelope ${ride}`, (await scenesOf(ride, story.chapter(ride))).flatMap(wrongIn)));
  expect(wrong).toEqual([]);
}, 60_000);
test.each(RIDES)("%s: half of whatever is inside of a duck is seen", async (look) => {
  const hidden: { scene: Shown; says: string }[] = [];
  for (const scene of await scenesOf(look)) {
    scene.goTo(scene.still);
    const ducks: Solid[] = scene.ducks();
    for (const part of scene.parts()) {
      const share = shareOutside(part, ducks);
      if (share < SHOWS) hidden.push({ scene, says: `${(share * 100).toFixed(0)}% of ${part.name}` });
    }
  }
  expect(notOwed("seen", look, hidden)).toEqual([]);
}, 60_000);
test("the gardener of the market has his can and his plant before him, however much of them there is", async () => {
  await scenesOf("defi");
  const market = await Market.load({ scene: new THREE.Scene(), services: { gfx: { quality: "low" } } } as unknown as RoomHost);
  const { people, things } = market as unknown as { people: People; things: Record<string, { group: THREE.Object3D }> };
  const deepest: Record<string, number> = {};
  for (const size of [0.5, 0.8, 1, 1.15])
    for (const second of seconds()) {
      market.show(2, () => market.gardener(0, second, [1, 1], size));
      const [gardener] = troupeOf(people).ducks();
      for (const [name, { group }] of Object.entries(things)) {
        const thing = solidOf(group, name);
        if (thing) deepest[name] = Math.max(deepest[name] ?? 0, depth(thing, gardener!).metres, depth(gardener!, thing).metres);
      }
    }
  expect(Object.entries(deepest).filter(([, metres]) => metres > ALLOWED)).toEqual([]);
}, 60_000);
