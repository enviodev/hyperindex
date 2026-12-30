import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import { lookOfStops } from "../light/look-of-stops.ts";
import { approve, type ApprovedRide, changesIn, readApproved, tell, unapproved } from "./approved.ts";
import { openWorld, type World } from "./world.ts";

// Where every scene is and how large, what paint is round it and how much light, from each stop of each ride on both screens. Whoever means to
// change that says why: `node scripts/approve-look.ts`.

const approved = readApproved();
let world: World;
beforeAll(async () => void (world = await openWorld()), 60_000);

test.each(RIDES)("%s looks as it was approved", async (ride) => {
  expect(unapproved(approved[ride], await lookOfStops(world, ride)).map((one) => tell(ride, one))).toEqual([]);
});

// ---- What the check itself notices ----

const RIDE = "peg", STOP = "scene 3";
type Change = (ride: Ride) => () => void;
const sceneOf = (ride: Ride) => (ride.sights as unknown as { hall: number; group: THREE.Group }[]).find(({ hall }) => hall === 3)!.group;
const steps = (by: number): Change => (ride) => {
  sceneOf(ride).position.x += by;
  return () => {};
};
const grows = (by: number): Change => (ride) => {
  sceneOf(ride).scale.multiplyScalar(1 + by);
  return () => {};
};
/** As far along OKLab's lightness, where the floor has about .72 of it: light goes with the cube. */
const fades = (by: number): Change => (ride) => {
  let color = new THREE.Color();
  ride.tunnel.group.getObjectByName("floor")!.traverse((node) => {
    if (node instanceof THREE.Mesh) ({ color } = node.material as THREE.MeshStandardMaterial);
  });
  const was = color.clone();
  color.multiplyScalar((1 + by / 0.717) ** 3);
  return () => void color.copy(was);
};
/** The lamp of the screen is most of what comes to the eye there. */
const shines = (by: number): Change => (ride) => {
  ride.cart.group.traverse((node) => {
    if (node instanceof THREE.PointLight) node.intensity += ((approved[RIDE]!.stops[STOP]!.light.sum * by) / luminance(node.color)) * NEAR;
  });
  return () => {};
};
const luminance = ({ r, g, b }: THREE.Color): number => r * 0.2126 + g * 0.7152 + b * 0.0722;
/** A light that is this near counts as if it were a little further off. */
const NEAR = 0.35;
/** The most that may change without a word, and what a change is called. */
const LIMITS = [["a step aside", steps, 0.05, 0.5, "scene, right, beside the line"], ["a size", grows, 0.05, 0.4, "scene, right, height"], ["a paint", fades, 0.02, 0.1, "floor, colour"], ["a light", shines, 0.08, 0.6, "light at the eye"]] as const;
test.each(LIMITS)("%s of a fifth more than may be is told, a fifth less isn't, and a large one is for the lead", async (_, change, most, large, called) => {
  const told: [boolean, boolean, boolean][] = [];
  for (const by of [most * 0.8, most * 1.2, large]) {
    const moved = unapproved(approved[RIDE], await lookOfStops(world, RIDE, { only: [STOP], change: change(by) }), [STOP]).map((one) => tell(RIDE, one));
    const named = moved.filter((line) => line.includes(called));
    told.push([moved.length > 0, named.length > 0, named.some((line) => line.endsWith("to be shown to the lead"))]);
  }
  expect(told).toEqual([[false, false, false], [true, true, false], [true, true, true]]);
});
test("small steps are added up from the first look, and only the stop that is meant is written", () => {
  const before = structuredClone(approved[RIDE]!) as ApprovedRide, { first: wide, high } = { first: 2.05, high: 0.8 };
  const { stops, ...air } = before, { changed: _, ...look } = stops[STOP]!;
  const as = (grown: number) => ({ ...air, stops: { ...stops, "scene 1": { ...stops["scene 1"]!, places: {} }, [STOP]: { ...look, computer: { ...look.computer, scenes: { right: { ...look.computer.scenes["right"]!, high: high * grown } } } } } });
  const start: ApprovedRide = { ...before, stops: { ...stops, [STOP]: { ...as(1).stops[STOP]! } } };
  const once = approve(start, as(1.1), STOP, "a little larger"), twice = approve(once, as(1.2), STOP, "and larger still");
  expect({ wide, told: unapproved(once, as(1.2), [STOP]).map((one) => tell(RIDE, one)), changes: [changesIn({ peg: once }), changesIn({ peg: twice })].map((lines) => lines.filter((line) => line.includes(STOP))), first: twice.stops[STOP]!.changed!.first!.computer.scenes["right"]!.high, others: twice.stops["scene 1"] === before.stops["scene 1"], silent: () => approve(start, as(1.1), STOP, " ") })
    .toEqual({ wide: 2.05, told: ["peg scene 3, computer, scene, right, height .88 to .96 (+9%)"], changes: [["peg scene 3: a little larger"], ["peg scene 3, to be shown to the lead: a little larger Then: and larger still"]], first: high, others: true, silent: expect.toSatisfy((act: () => unknown) => { try { act(); return false; } catch { return true; } }) });
});
