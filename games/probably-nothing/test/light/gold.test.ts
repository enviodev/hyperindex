import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import { type HourId, HOURS, lightWay } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { toyMaterial } from "../../src/world/toys.ts";
import { openWorld, SCREENS, type World } from "../model/world.ts";
import { type Dot, LightOnPaper, lstarOf, type Rgb } from "./lens-on-paper.ts";
import { paintAt } from "./paint.ts";
import { SOME_RIDES } from "../shared/some-rides.ts";

// Gold is a paint out of a toy box. As metal it would be the darkest thing in the room, for there is nothing here for it to mirror.

/** Lighter than the wood that it stands on, 0 to 100, in as much light from everywhere as a thing gets that stands in a hall. */
const LIGHTEST_WOOD = 45;
const EVEN = 0.35;
/** From here on the lens lets things glow. In a patch of sun all paint is far above it: the sun is painted there. */
const GLOWS = 0.9;
/** The rest is iron, or a red key: called gold only because it is as smooth. */
const IS_GOLD = ({ r, g, b }: THREE.Color): boolean => r > 0.5 && r > g && g > 0.45 * r && g > 2 * b;

const EYES = 1.55;
let gold: THREE.MeshStandardMaterial;
let world: World;
const golds = new Map<string, Rgb>();
/** Each paint of gold that anything in a hall, in the wagon or in a scene has. */
function look({ scene, sights }: Ride): void {
  const paint = new THREE.Color();
  for (const root of [scene, ...(sights as unknown as readonly { group: THREE.Group }[]).map(({ group }) => group)]) root.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh) || mesh.material !== gold) return;
    for (let one = 0; one < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); one++) for (let corner = 0; corner < mesh.geometry.getAttribute("position")!.count; corner++) {
      paintAt(mesh, one, corner, paint);
      if (IS_GOLD(paint)) golds.set(`#${paint.getHexString()}`, paint.toArray() as unknown as Rgb);
    }
  });
}
/** Under the lamps of a hall, by the hour outside: the brightest channel of any gold, the same if it were metal, and if its paint were ten times as bright, and in a patch of sun, how much brighter it is than with no metal in it. */
const ofHours: { lit: number; asMetal: number; far: number; more: number }[] = [];
beforeAll(async () => {
  world = await openWorld({ size: { ...SCREENS.computer, isStill: true } });
  gold = (await toyMaterial("gold")) as THREE.MeshStandardMaterial;
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id);
    for (const { index } of ride.tunnel.halls) {
      ride.tunnel.update(0, -(index + 0.5) * HALL_LENGTH);
      if (index % 8 === 0) look(ride);
    }
    if (id === "genesis") for (const hour of Object.keys(HOURS) as HourId[]) {
      for (const hall of ride.tunnel.halls) hall.level = 1;
      ride.tunnel.update(0, -HALL_LENGTH);
      ride.daylight.setTime(hour);
      ride.daylight.update(10, -HALL_LENGTH, ride.camera);
      ride.scene.updateMatrixWorld();
      const light = LightOnPaper.of(ride, lightWay(HOURS[hour])), up = new THREE.Vector3(0, 1, 0);
      // Without its shine: how rough it is only says how that is spread.
      const most = (sun: object | null, metalness: number, times = 1) => Math.max(...[...golds.values()].map((color) => Math.max(...light.drawn({ ...dotOf(color.map((part) => part * times) as unknown as Rgb, 1, metalness, -HALL_LENGTH), normal: up }, { sun }))));
      ofHours.push({ lit: most(null, gold.metalness), asMetal: most(null, 0.85), far: most(null, gold.metalness, 10), more: most({}, gold.metalness) / most({}, 0) });
    }
    ride.dispose();
  }
}, 100_000);

function dotOf(paint: Rgb, roughness: number, metalness: number, z = 0): Dot {
  return { paint, at: new THREE.Vector3(0, EYES, z - 2), normal: new THREE.Vector3(0.3, 0.3, 0.9).normalize(), roughness, metalness, eye: new THREE.Vector3(0, EYES, z) };
}
const white: Rgb = [EVEN, EVEN, EVEN];
const darkest = (metalness: number) => {
  const light = LightOnPaper.even(EVEN), all = [...golds.values()].map((paint) => dotOf(paint, gold.roughness, metalness));
  return { low: Math.min(...all.map((dot) => lstarOf(light.seen(dot)))), traced: Math.min(...all.map((dot) => lstarOf(light.seen(dot, { around: white })))) };
};

test("gold is lighter than the wood that it stands on, with and without rays", () => {
  const { low, traced } = darkest(gold.metalness), before = darkest(0.85);
  if (process.env["SHOW"]) console.log(golds.size, { low, traced, before }, [...golds.keys()].join(" "));
  expect({ hasSome: golds.size > 3, isLight: Math.min(low, traced) >= LIGHTEST_WOOD, isLighterThanMetal: low > before.low && traced > before.traced }).toEqual({ hasSome: true, isLight: true, isLighterThanMetal: true });
});
test("it doesn't glow by itself, at any hour that there is", () => {
  const most = (what: "lit" | "asMetal" | "far" | "more") => Math.max(...ofHours.map((hour) => hour[what]));
  if (process.env["SHOW"]) console.log(most("lit"), most("asMetal"), most("far"), most("more"));
  expect({ hours: ofHours.length, glows: most("lit") >= GLOWS, wouldGlow: most("far") >= GLOWS, isMoreInSun: most("more") > 1.01 }).toEqual({ hours: Object.keys(HOURS).length, glows: false, wouldGlow: true, isMoreInSun: false });
});

/** Files that still say how much of a picture a material mirrors, although it has none: three puts the number of the scene in its place. Each belongs to somebody who takes it out, and nothing is added. */
const STILL_SAY_IT: readonly string[] = ["cabin/indexer-toy-parts.ts", "cabin/indexer-toy-wheels.ts", "cabin/power-of-set.ts", "collapse/room-falls.ts", "collapse/smash/the-giant.ts", "collapse/smash/toys.ts", "play/machines/picture-stamp.ts", "play/slip.ts", "ride/den-pages.ts", "ride/machine.ts", "ride/odd-one.ts", "toys/full-set.ts", "toys/soft-toy.ts", "toys/tray.ts", "world/cue-card.ts", "world/wagon.ts", "world/workshop.ts"];
test("no material sets a number that three throws away", () => {
  const sources = import.meta.glob<string>("../../src/**/*.ts", { eager: true, query: "?raw", import: "default" });
  const saying = Object.entries(sources).filter(([, text]) => text.includes("envMapIntensity")).map(([path]) => path.replace("../../src/", "")).sort();
  expect(saying.filter((path) => !STILL_SAY_IT.includes(path))).toEqual([]);
});
