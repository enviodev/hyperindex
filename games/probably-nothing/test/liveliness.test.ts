// A duck looks up at whoever comes by: at them and not past them, one at a time, and without a sound.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HEAD } from "../src/life/ducks.ts";
import { DuckLayer, NECK_TURNS } from "../src/life/duck-layer.ts";
import { Liveliness } from "../src/life/liveliness.ts";
import { LINES } from "../src/ride/lines.ts";
import { line } from "../src/world/line.ts";
import { eachScene } from "./every-scene.ts";
import { paperOnly } from "./paper-only.ts";
import { eyesBefore, nameOf, scenesOf, type Shown } from "./scenes-at-moments.ts";

// The one shape that is fetched, for the duck.
vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));
beforeEach(paperOnly);
afterEach(() => {
  vi.unstubAllGlobals();
  line.off();
});

const PICTURES = 30;
/** Degrees between a bill and the driver's eyes: from six metres off nobody can tell the two apart. */
const PAST = 6;
/** Seconds that somebody stands there, and in which a duck has looked at them. */
const [STANDS, MEETS_WITHIN] = [40, 20];
interface Host {
  z: number;
  fast: boolean;
  told?: { untoldScenes: readonly { hall: number; about: string }[] };
  services: { audio: object; gfx: { reducedMotion: boolean } };
}
const hostOf = ({ sight }: Shown): Host => (sight as unknown as { host: Host }).host;
/** Everything that a scene does for whoever stands before it. */
function stand(scene: Shown, seconds: number, each: (time: number) => void): void {
  const { people, sight } = scene;
  const { z } = eyesBefore(scene);
  hostOf(scene).z = z;
  for (let picture = 0; picture < seconds * PICTURES; picture++) {
    people.eyes.set(0, 1.72, z);
    people.begin();
    sight.update(1 / PICTURES);
    people.end();
    each(picture / PICTURES);
    people.layer.update(1 / PICTURES);
  }
}
/** Degrees by which a head looks past the driver, on a line that bends. */
function past(head: THREE.Matrix4, eyes: THREE.Vector3): number {
  const at = new THREE.Vector3(0, HEAD.y, 0).applyMatrix4(head);
  const to = line.toWorld(eyes).sub(line.toWorld(at));
  const bill = new THREE.Vector3(0, 0, 1).transformDirection(head).transformDirection(line.frame(at.z, new THREE.Matrix4()));
  return THREE.MathUtils.radToDeg(bill.angleTo(to));
}

/** Scenes in which everybody has their back to the wagon: further round than a neck turns. */
const LOOKS_AWAY: readonly string[] = ["dao 2 left", "defi 8 right", "jpegs 1 left", "jpegs 7 right", "peg 6 left", "weekend 1 right"];
test("in every scene that has a duck a face turns to the driver within 20 s, right at them, and never two at once", { timeout: 60_000 }, async () => {
  const [wrong, away] = [new Set<string>(), [] as string[]];
  let held = 0;
  await eachScene((scene, ride) => {
    line.lay(LINES[ride] ?? []);
    const { people } = scene;
    let first = Infinity;
    let hasDucks = false;
    stand(scene, STANDS, (time) => {
      hasDucks ||= people.drawn.length > 0;
      const looking = people.drawn.filter(({ key }) => people.layer.of(key).sees > 0.5);
      if (looking.length > 1) wrong.add(`${nameOf(scene)}: ${looking.length} at once`);
      for (const { key, head, toEyes } of looking) {
        const { sees } = people.layer.of(key);
        if (Math.abs(sees - 1) > 0.02 || Math.abs(toEyes) > NECK_TURNS.most) continue;
        first = Math.min(first, time);
        held++;
        const degrees = past(head, people.eyes);
        if (degrees > PAST) wrong.add(`${nameOf(scene)}: ${key} looks past by ${Math.round(degrees)} degrees`);
      }
    });
    if (hasDucks && first === Infinity) away.push(nameOf(scene));
    else if (hasDucks && first > MEETS_WITHIN) wrong.add(`${nameOf(scene)}: only after ${Math.round(first)} s`);
  });
  expect({ wrong: [...wrong], away, areMany: held > 1000 }).toEqual({ wrong: [], away: LOOKS_AWAY, areMany: true });
});

test("nobody looks up while there is something to be told, when the wagon rushes by, or with less motion", async () => {
  const [scene] = await scenesOf("genesis");
  const host = hostOf(scene!);
  const looks = () => {
    let many = 0;
    let last: string | null = null;
    stand(scene!, 20, () => {
      const { looking } = scene!.people.layer;
      many += Number(looking !== null && looking !== last);
      last = looking;
    });
    return many;
  };
  host.told = { untoldScenes: [{ hall: scene!.hall, about: "scene" }] };
  const beforeItIsTold = looks();
  host.told = { untoldScenes: [{ hall: scene!.hall + 4, about: "scene" }] };
  host.fast = true;
  const fast = looks();
  host.fast = false;
  host.services.gfx.reducedMotion = true;
  const still = looks();
  host.services.gfx.reducedMotion = false;
  expect({ beforeItIsTold, fast, still, usual: looks() > 0 }).toEqual({ beforeItIsTold: 0, fast: 0, still: 0, usual: true });
});

test("a scene is heard as if no duck had moved by itself", { timeout: 60_000 }, async () => {
  const heardOf = async () => {
    const heard: string[] = [];
    await eachScene((scene) => {
      hostOf(scene).services.audio = new Proxy({}, { get: (_, sound) => () => void heard.push(`${nameOf(scene)}: ${String(sound)}`) });
      stand(scene, 12, () => {});
    });
    return heard;
  };
  const usual = await heardOf();
  const { update } = Liveliness.prototype;
  Liveliness.prototype.update = () => {};
  const without = await heardOf();
  Liveliness.prototype.update = update;
  expect({ usual, areMany: usual.length > 50 }).toEqual({ usual: without, areMany: true });
});

test("a face that the lamp rests on looks up at once and nods, and where people lost what they had it only looks down afterwards", () => {
  const meets = (isHeavy: boolean, isLitFrom: number) => {
    const layer = new DuckLayer();
    const alive = new Liveliness(layer, "a scene", { isHeavy, breathes: false });
    const duck = { key: "a duck", head: new THREE.Matrix4(), toEyes: 0, isBusy: false };
    const [looks, nods]: [number[], number[]] = [[], []];
    let isLooking = false;
    for (let time = 0; time < 14; time += 1 / PICTURES) {
      alive.update(1 / PICTURES, { ducks: [duck], eyes: new THREE.Vector3(0, 1.7, 5), mayLook: true, isLit: () => time > isLitFrom, isHeardWithin: () => false });
      layer.update(1 / PICTURES);
      if (layer.looking && !isLooking) looks.push(time);
      isLooking = layer.looking !== null;
      nods.push(layer.of("a duck").nods);
    }
    return { isSoon: (looks[1] ?? Infinity) - isLitFrom < 0.6, nods: Number(Math.max(...nods).toFixed(1)) };
  };
  const never = Infinity;
  expect({ lit: meets(false, 6), dark: meets(false, never).nods, heavy: meets(true, never).nods }).toEqual({ lit: { isSoon: true, nods: 0.1 }, dark: 0, heavy: 0.1 });
});

test("in all scenes together one duck looks up at a time, and never one that is busy", () => {
  const layer = new DuckLayer();
  const scenes = ["one", "other"].map((scene) => ({ alive: new Liveliness(layer, scene), ducks: ["busy", "idle"].map((name) => ({ key: `${scene} ${name}`, head: new THREE.Matrix4(), toEyes: name === "busy" ? 0 : 1, isBusy: name === "busy" })) }));
  const looked = new Set<string>();
  let most = 0;
  for (let picture = 0; picture < 60 * PICTURES; picture++) {
    for (const { alive, ducks } of scenes) alive.update(1 / PICTURES, { ducks, eyes: new THREE.Vector3(0, 1.7, 5), mayLook: true, isLit: () => false, isHeardWithin: () => false });
    layer.update(1 / PICTURES);
    const looking = scenes.flatMap(({ ducks }) => ducks.filter(({ key }) => layer.of(key).sees > 0.1));
    for (const { key } of looking) looked.add(key);
    most = Math.max(most, looking.length);
  }
  expect({ looked: [...looked].sort(), most }).toEqual({ looked: ["one idle", "other idle"], most: 1 });
});
