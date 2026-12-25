// Somebody enormous, and their toys: how big each is, however it is held.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GIANT, type PosedModel } from "../src/collapse/smash/giant.ts";
import type { GiantPart, Poses } from "../src/collapse/smash/smashes.ts";
import { TOYS } from "../src/collapse/smash/toys.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const POSES: { [Part in GiantPart]: readonly Poses[Part][] } = {
  leg: ["stands", "hangs", "squashed", "toeOut", "toeCurled"],
  hand: ["flat", "open", "pinches", "points", "thumbUp"],
  otherHand: ["flat", "open", "pinches", "points", "thumbUp"],
  finger: ["straight", "bent"],
  pigeon: ["stands"],
  ball: ["round"],
  magnet: ["hangs"],
  scoop: ["level", "tipped"],
  lid: ["loose", "taped"],
};
const reach = (object: THREE.Object3D): string => {
  const { min, max } = new THREE.Box3().setFromObject(object, true);
  return (["x", "y", "z"] as const).map((axis) => `${axis} ${min[axis].toFixed(1)} to ${max[axis].toFixed(1)}`).join(", ").replaceAll("-0.0", "0.0");
};

test("every part reaches as far as it should in each of its poses", async () => {
  const reaches: Record<string, string> = {};
  for (const [part, make] of Object.entries({ ...GIANT, ...TOYS })) {
    const model = (await make()) as PosedModel<string>;
    for (const pose of POSES[part as GiantPart]) {
      model.pose(pose);
      reaches[`${part} ${pose}`] = reach(model.object);
    }
  }
  expect(reaches).toMatchInlineSnapshot(`
    {
      "ball round": "x -1.3 to 1.3, y -1.3 to 1.3, z -1.3 to 1.3",
      "finger bent": "x -0.2 to 0.2, y -0.7 to 0.2, z 0.0 to 1.4",
      "finger straight": "x -0.2 to 0.2, y -0.2 to 0.2, z 0.0 to 1.6",
      "hand flat": "x -0.9 to 1.2, y -0.8 to 0.8, z -6.1 to 2.9",
      "hand open": "x -0.9 to 2.1, y -0.8 to 0.8, z -6.1 to 2.9",
      "hand pinches": "x -0.9 to 1.2, y -1.4 to 0.8, z -6.1 to 2.8",
      "hand points": "x -0.9 to 1.2, y -1.4 to 0.8, z -6.1 to 2.9",
      "hand thumbUp": "x -0.9 to 1.4, y -0.9 to 2.4, z -6.1 to 1.8",
      "leg hangs": "x -1.5 to 1.5, y -2.0 to 11.3, z -1.6 to 2.2",
      "leg squashed": "x -1.5 to 1.5, y 0.0 to 11.1, z -1.5 to 3.5",
      "leg stands": "x -1.5 to 1.5, y 0.0 to 11.3, z -1.5 to 3.3",
      "leg toeCurled": "x -1.5 to 1.5, y 0.0 to 11.3, z -1.5 to 3.8",
      "leg toeOut": "x -1.5 to 1.5, y 0.0 to 11.3, z -1.5 to 3.9",
      "lid loose": "x -2.8 to 2.8, y 0.0 to 0.5, z -2.0 to 2.0",
      "lid taped": "x -2.8 to 2.8, y 0.0 to 0.5, z -2.1 to 2.1",
      "magnet hangs": "x -0.8 to 0.8, y 0.0 to 11.0, z -0.2 to 0.2",
      "otherHand flat": "x -1.2 to 0.9, y -0.8 to 0.8, z -6.1 to 2.9",
      "otherHand open": "x -2.1 to 0.9, y -0.8 to 0.8, z -6.1 to 2.9",
      "otherHand pinches": "x -1.2 to 0.9, y -1.4 to 0.8, z -6.1 to 2.8",
      "otherHand points": "x -1.2 to 0.9, y -1.4 to 0.8, z -6.1 to 2.9",
      "otherHand thumbUp": "x -1.4 to 0.9, y -0.9 to 2.4, z -6.1 to 1.8",
      "pigeon stands": "x -0.7 to 0.7, y 0.0 to 2.9, z -1.5 to 1.5",
      "scoop level": "x -2.8 to 2.8, y 0.0 to 1.4, z -3.2 to 0.0",
      "scoop tipped": "x -2.8 to 2.8, y 0.0 to 3.4, z -1.8 to 1.1",
    }
  `);
});

test("a blend starts at one pose, ends at the other, and remembers nothing of what was before", async () => {
  const leg = await GIANT.leg();
  const at = (from: Poses["leg"], to: Poses["leg"], share: number) => (leg.blend(from, to, share), reach(leg.object));
  const held = (pose: Poses["leg"]) => (leg.pose(pose), reach(leg.object));
  const [stands, hangs] = [held("stands"), held("hangs")];
  const half = at("stands", "hangs", 0.5);
  expect([at("stands", "hangs", 1), at("stands", "hangs", 0), at("hangs", "stands", 0.5), half === stands || half === hangs]).toEqual([hangs, stands, half, false]);
});
