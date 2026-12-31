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
// The paint is tried where hardly anything else of nearly the same colour lies on the floor, or it is mixed with that.
const LIMITS = [["a step aside", STOP, steps, 0.05, 0.5, "scene, right, beside the line"], ["a size", STOP, grows, 0.05, 0.4, "scene, right, height"], ["a paint", "scene 6", fades, 0.02, 0.1, "floor, colour"], ["a light", STOP, shines, 0.08, 0.6, "light at the eye"]] as const;
test.each(LIMITS)("%s of a fifth more than may be is told, a fifth less isn't, and a large one is for the lead", async (_, stop, change, most, large, called) => {
  const told: [boolean, boolean, boolean][] = [];
  for (const by of [most * 0.8, most * 1.2, large]) {
    const moved = unapproved(approved[RIDE], await lookOfStops(world, RIDE, { only: [stop], change: change(by) }), [stop]).map((one) => tell(RIDE, one));
    const named = moved.filter((line) => line.includes(called));
    told.push([moved.length > 0, named.length > 0, named.some((line) => line.endsWith("to be shown to the lead"))]);
  }
  expect(told).toEqual([[false, false, false], [true, true, false], [true, true, true]]);
});
/** Its scene so many times as high, and its light so many times as strong. */
const seenAs = ({ stops, ...air }: ApprovedRide, { high = 1, bright = 1 }: { high?: number; bright?: number }): ApprovedRide => {
  const look = structuredClone(stops[STOP]!);
  look.computer.scenes["right"]!.high *= high;
  look.light.sum *= bright;
  return { ...air, stops: { ...stops, [STOP]: look } };
};
/** That ride as if nobody had ever changed anything on purpose. */
const atFirst = (): ApprovedRide => {
  const { changed: _, gone: __, stops, ...air } = approved[RIDE]!;
  return { ...air, stops: Object.fromEntries(Object.entries(stops).map(([id, { changed: ___, ...look }]) => [id, look])) };
};
const told = (written: ApprovedRide, now: ApprovedRide): string[] => unapproved(written, now).map((one) => tell(RIDE, one));
test("small steps are added up from the first look, and only the stop that is meant is written", () => {
  const start = atFirst(), one = seenAs(start, { high: 1.1 }), other = seenAs(start, { high: 1.2 });
  const once = approve(start, one, STOP, "a little larger"), twice = approve(once, other, STOP, "and larger still");
  expect({ changes: [once, twice].map((ride) => changesIn({ [RIDE]: ride })), first: twice.stops[STOP]!.changed!.first, others: twice.stops["scene 1"] === start.stops["scene 1"], told: [told(start, one).length, told(once, one).length, told(once, other).length] })
    .toEqual({ changes: [["peg scene 3: a little larger"], ["peg scene 3, to be shown to the lead: a little larger Then: and larger still"]], first: start.stops[STOP], others: true, told: [1, 0, 1] });
  expect(() => approve(start, one, STOP, " ")).toThrow("Say in a few words");
});
test("whoever approves of one thing doesn't let another slip by", () => {
  const start = atFirst(), once = approve(start, seenAs(start, { high: 1.1, bright: 1.05 }), STOP, "a little larger"), again = seenAs(start, { high: 1.1, bright: 1.1 });
  const twice = approve(once, again, STOP, "and a brighter lamp");
  expect([told(once, again), told(twice, again)]).toEqual([[expect.stringMatching(/light at the eye.*\(\+10%\), little by little$/)], []]);
});
test("a stop that is taken out leaves its reason", () => {
  const start = atFirst(), { [STOP]: _, ...stops } = start.stops, now = { ...start, stops };
  expect([told(start, now), changesIn({ [RIDE]: approve(start, now, STOP, "nobody looked") }), told(approve(start, now, STOP, "nobody looked"), now)])
    .toEqual([["peg scene 3, nobody stops here any more, to be shown to the lead"], ["peg scene 3, where nobody stops any more: nobody looked"], []]);
});
