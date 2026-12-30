// Beside the line a thing touches a duck, and isn't stuck in it: anybody who rides by sees where the one ends and the other begins.
import * as THREE from "three";
import { expect, test } from "vitest";
import { ENVELOPE_RIDES, EnvelopeStory } from "../src/envelope/chapters.ts";
import { RIDES } from "../src/together/rides.ts";
import { notOwed, type Shown, scenesOf, seconds } from "./scenes-at-moments.ts";
import { depth, shareOutside, type Solid } from "./solid.ts";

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
