// Whoever moves a duck from outside of its scene moves that one, for as long as nobody goes before them.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DuckLayer, type Mover } from "../src/life/duck-layer.ts";
import type { Drawn, People } from "../src/ride/rooms/people.ts";
import { loadPeople, loadSights } from "../src/ride/sights/index.ts";
import { DUCKS } from "../src/ride/sights/scene.ts";
import type { Sight, SightHost } from "../src/ride/sights/sight.ts";
import { TouchedDucks } from "../src/ride/touched-ducks.ts";
import type { Grip } from "../src/play/hands.ts";
import { RIDES } from "../src/together/rides.ts";
import { paperOnly } from "./paper-only.ts";

// The one shape that is fetched, for the duck.
vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const PICTURE = 1 / 60;
test("the highest who wants a duck has it, the others are gone within half a second, and breath goes on under all but a fall and the story, which leaves a squeeze alone", () => {
  /** Each mover wants a stretch of its own, so that the sum says who has the duck. */
  const WANTS: Record<Mover, number> = { breath: 1, look: 10, whistle: 100, touch: 1000, fall: 10_000, story: 100_000 };
  const after = (movers: readonly Mover[], then: readonly Mover[]) => {
    const layer = new DuckLayer();
    const say = (who: readonly Mover[]) => (who.forEach((mover) => layer.wants("a duck", mover, { stretch: WANTS[mover] })), layer.update(PICTURE));
    say(movers);
    for (let i = 0; i < 60; i++) say(then);
    return Math.round(layer.of("a duck").stretch);
  };
  expect({
    alone: after([], ["look"]),
    looksAndBreathes: after(["breath", "look"], ["breath", "look"]),
    isWhistledAt: after(["breath", "look"], ["breath", "look", "whistle"]),
    isTouched: after(["breath", "whistle"], ["breath", "whistle", "touch"]),
    falls: after(["breath", "touch"], ["breath", "touch", "fall"]),
    isTheStory: after(["breath", "fall"], ["breath", "look", "whistle", "touch", "fall", "story"]),
    isTouchedInTheStory: after(["breath", "story"], ["breath", "story", "touch"]),
    getsItBack: after(["fall", "breath"], ["breath"]),
    nobody: after(["look", "breath"], []),
    anotherDuck: ((layer) => (layer.wants("a duck", "touch", { stretch: 1 }), layer.update(PICTURE), layer.of("another").stretch))(new DuckLayer()),
  }).toEqual({ alone: 10, looksAndBreathes: 11, isWhistledAt: 101, isTouched: 1001, falls: 10_000, isTheStory: 100_000, isTouchedInTheStory: 101_000, getsItBack: 1, nobody: 0, anotherDuck: 0 });
});

/** All scenes of a ride, with everything that they ask of it. */
async function along(look: (typeof RIDES)[number], reducedMotion = false) {
  const people = await loadPeople(look, "low");
  const ride = { people, brakes: new Map<string, number>(), scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, glanceAt: null, speaksOf: null, tunnel: { falls: null }, hands: { add() {}, remove() {} }, services: { input: { held: new Set() }, audio: new Proxy({}, { get: () => () => {} }), talk: { busy: false }, gfx: { quality: "low", reducedMotion } } };
  const sights = await loadSights(look, ride as unknown as SightHost);
  const show = (which: readonly Sight[], dt: number): readonly Drawn[] => {
    people.eyes.set(0, 1.72, ride.z);
    people.begin();
    for (const sight of which) sight.update(dt);
    people.end();
    return people.drawn;
  };
  return { ride, people, sights, show };
}
const MOMENTS = 50;
const looksOf = (drawn: readonly Drawn[]) => Object.fromEntries(drawn.map(({ key, duck, root, head }) => [key, [duck, ...root.elements, ...head.elements].join()]));

test("a duck is the same one, at the same place, whichever other scenes are in sight", { timeout: 60_000 }, async () => {
  const wrong = new Set<string>();
  let [compared, together] = [0, 0];
  for (const look of RIDES) {
    const { ride, people, sights, show } = await along(look);
    const kinds = new Map<string, string>();
    const places = sights.map((sight) => (sight as unknown as { group: THREE.Group }).group.position.z);
    const [first, last] = [Math.max(...places) + 9, Math.min(...places)];
    for (let i = 0; i < MOMENTS; i++) {
      ride.z = first + ((last - first) * i) / (MOMENTS - 1);
      show(sights, 0.4);
      people.layer.update(0.4);
      const all = looksOf(show(sights, 0));
      if (Object.keys(all).length !== people.drawn.length) wrong.add(`${look}: two ducks have one name`);
      for (const { key, duck } of people.drawn) if ((kinds.get(key) ?? kinds.set(key, duck).get(key)) !== duck) wrong.add(`${key} of ${look} is somebody else now`);
      const alone = sights.map((sight) => looksOf(show([sight], 0)));
      together += Number(alone.filter((scene) => Object.keys(scene).length > 0).length > 1);
      for (const [key, how] of alone.flatMap((scene) => Object.entries(scene))) {
        compared++;
        if (all[key] !== how) wrong.add(`${key} of ${look}`);
      }
    }
    for (const sight of sights) sight.dispose();
  }
  expect({ wrong: [...wrong], isEnough: compared > 1000 && together > 50 }).toEqual({ wrong: [], isEnough: true });
});

/** A row of ducks of two scenes, that somebody can touch. */
async function twoScenes(isStill: boolean): Promise<{ people: People; near: () => Grip[]; draw: (scenes: readonly string[]) => void }> {
  const people = await loadPeople("genesis", "low");
  const grips: Grip[] = [];
  const ducks = new TouchedDucks({ z: 5, scene: new THREE.Scene(), people, isStill, audio: { squeak() {} }, answer() {}, hands: { add: (grip) => void grips.push(grip), remove() {} } });
  return {
    people,
    near: () => grips,
    draw(scenes) {
      people.begin();
      for (const [i, scene] of scenes.entries()) {
        people.enter(scene);
        for (const x of [-1, 1]) people.draw({ x, z: -i, size: 1, color: DUCKS.hodler });
      }
      people.end();
      ducks.update(0.05);
    },
  };
}
test("a squeeze stays with the duck that was touched when another scene goes out of sight, and with less motion it is there, too", async () => {
  const squeezed = async (isStill: boolean) => {
    const { people, near, draw } = await twoScenes(isStill);
    draw(["1 right", "2 left"]);
    (near()[2] as Extract<Grip, { verb: "press" }>).onPress();
    const seen: string[][] = [];
    for (const scenes of [["1 right", "2 left"], ["2 left"], ["2 left"], ["3 right", "2 left"]]) {
      draw(scenes);
      seen.push(people.drawn.filter(({ key }) => people.layer.of(key).stretch !== 0).map(({ key }) => key));
    }
    return seen;
  };
  expect({ usual: await squeezed(false), still: await squeezed(true) }).toEqual({ usual: [["2 left 0"], ["2 left 0"], ["2 left 0"], ["2 left 0"]], still: [["2 left 0"], ["2 left 0"], ["2 left 0"], ["2 left 0"]] });
});

test("for whoever wants less motion no duck moves at all", { timeout: 60_000 }, async () => {
  const moving = new Set<string>();
  for (const look of RIDES) {
    const { ride, people, sights, show } = await along(look, true);
    for (const sight of sights) {
      ride.z = (sight as unknown as { group: THREE.Group }).group.position.z + 5;
      const before = looksOf(show([sight], PICTURE));
      for (let i = 0; i < 10; i++) {
        const now = looksOf(show([sight], 1.7));
        people.layer.update(1.7);
        for (const [key, how] of Object.entries(now)) if (before[key] !== how) moving.add(`${key} of ${look}`);
      }
      sight.dispose();
    }
  }
  expect([...moving]).toEqual([]);
});
