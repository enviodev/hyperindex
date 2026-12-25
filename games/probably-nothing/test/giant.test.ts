// Somebody enormous, and their toys: how big each is, however it is held.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GIANT, type PosedModel } from "../src/collapse/smash/giant.ts";
import type { GiantPart, Poses } from "../src/collapse/smash/smashes.ts";
import type { GiantPoses } from "../src/collapse/smash/the-giant.ts";
import { TOYS } from "../src/collapse/smash/toys.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** The giant itself is in `the-giant.test.ts`. */
type Other = Exclude<GiantPart, keyof GiantPoses>;
const POSES: { [Part in Other]: readonly Poses[Part][] } = {
  leg: ["stands", "hangs", "squashed", "toeOut", "toeCurled"],
  hand: ["flat", "open", "pinches", "points", "thumbUp"],
  otherHand: ["flat", "open", "pinches", "points", "thumbUp"],
  roomHand: ["flat", "open", "pinches", "points", "thumbUp"],
  mendedHand: ["whole", "noThumb", "drawn", "thumbUp"],
  pigeon: ["stands", "stamped", "wearsCap"],
  ball: ["round"],
  magnet: ["hangs"],
  scoop: ["level", "tippedABit", "tippedHalf", "tipped"],
  eraser: ["whole"],
  crayon: ["whole"],
  removalBox: ["open", "shut", "taped"],
  pins: ["stand", "struck"],
};
const reach = (object: THREE.Object3D): string => {
  const { min, max } = new THREE.Box3().setFromObject(object, true);
  return (["x", "y", "z"] as const).map((axis) => `${axis} ${min[axis].toFixed(1)} to ${max[axis].toFixed(1)}`).join(", ").replaceAll("-0.0", "0.0");
};

test("every part reaches as far as it should in each of its poses", async () => {
  const reaches: Record<string, string> = {};
  for (const [part, make] of Object.entries({ ...GIANT, ...TOYS })) {
    const model = (await make()) as PosedModel<string>;
    for (const pose of POSES[part as Other]) {
      model.pose(pose);
      reaches[`${part} ${pose}`] = reach(model.object);
    }
  }
  expect(reaches).toMatchInlineSnapshot(`
    {
      "ball round": "x -1.3 to 1.3, y -1.3 to 1.3, z -1.3 to 1.3",
      "crayon whole": "x 0.0 to 0.0, y 0.0 to 0.7, z 0.0 to 0.0",
      "eraser whole": "x -0.3 to 0.3, y -0.2 to 0.2, z 0.0 to 0.2",
      "hand flat": "x -1.2 to 1.6, y -1.2 to 1.2, z -6.1 to 2.7",
      "hand open": "x -1.2 to 1.9, y -1.2 to 1.2, z -6.1 to 2.8",
      "hand pinches": "x -1.2 to 1.2, y -1.2 to 1.2, z -6.1 to 2.6",
      "hand points": "x -1.2 to 1.2, y -1.2 to 1.2, z -6.1 to 2.6",
      "hand thumbUp": "x -1.2 to 1.2, y -1.2 to 2.0, z -6.1 to 1.7",
      "leg hangs": "x -2.4 to 2.4, y -2.4 to 15.4, z -2.4 to 2.7",
      "leg squashed": "x -2.4 to 2.4, y 0.0 to 15.2, z -2.4 to 4.9",
      "leg stands": "x -2.4 to 2.4, y 0.0 to 15.4, z -2.4 to 4.6",
      "leg toeCurled": "x -2.4 to 2.4, y 0.0 to 15.4, z -2.4 to 5.3",
      "leg toeOut": "x -2.4 to 2.4, y 0.0 to 15.4, z -2.4 to 5.4",
      "magnet hangs": "x -0.8 to 0.8, y 0.0 to 11.0, z -0.4 to 0.4",
      "mendedHand drawn": "x -0.5 to 0.3, y -0.3 to 0.3, z -1.7 to 0.8",
      "mendedHand noThumb": "x -0.4 to 0.3, y -0.3 to 0.3, z -1.7 to 0.8",
      "mendedHand thumbUp": "x -0.6 to 0.3, y -0.3 to 0.3, z -1.7 to 0.5",
      "mendedHand whole": "x -0.5 to 0.3, y -0.3 to 0.3, z -1.7 to 0.8",
      "otherHand flat": "x -1.6 to 1.2, y -1.2 to 1.2, z -6.1 to 2.7",
      "otherHand open": "x -1.9 to 1.2, y -1.2 to 1.2, z -6.1 to 2.8",
      "otherHand pinches": "x -1.2 to 1.2, y -1.2 to 1.2, z -6.1 to 2.6",
      "otherHand points": "x -1.2 to 1.2, y -1.2 to 1.2, z -6.1 to 2.6",
      "otherHand thumbUp": "x -1.2 to 1.2, y -1.2 to 2.0, z -6.1 to 1.7",
      "pigeon stamped": "x -1.1 to 1.1, y 0.0 to 3.1, z -1.7 to 1.5",
      "pigeon stands": "x -1.1 to 1.1, y 0.0 to 3.1, z -1.7 to 1.5",
      "pigeon wearsCap": "x -1.1 to 1.1, y 0.0 to 3.4, z -1.7 to 1.5",
      "pins stand": "x -2.0 to 2.0, y 0.0 to 2.1, z -3.0 to 0.5",
      "pins struck": "x -9.3 to 9.0, y 0.0 to 1.0, z -13.1 to 4.4",
      "removalBox open": "x -0.7 to 0.7, y 0.0 to 0.6, z -0.5 to 0.4",
      "removalBox shut": "x -0.5 to 0.5, y 0.0 to 0.6, z -0.3 to 0.3",
      "removalBox taped": "x -0.5 to 0.5, y 0.0 to 0.6, z -0.3 to 0.3",
      "roomHand flat": "x -0.3 to 0.4, y -0.3 to 0.3, z -1.7 to 0.8",
      "roomHand open": "x -0.3 to 0.5, y -0.3 to 0.3, z -1.7 to 0.8",
      "roomHand pinches": "x -0.3 to 0.3, y -0.3 to 0.3, z -1.7 to 0.7",
      "roomHand points": "x -0.3 to 0.3, y -0.3 to 0.3, z -1.7 to 0.7",
      "roomHand thumbUp": "x -0.3 to 0.3, y -0.3 to 0.6, z -1.7 to 0.5",
      "scoop level": "x -2.9 to 2.9, y -1.2 to 1.5, z -3.3 to 0.0",
      "scoop tipped": "x -2.9 to 2.9, y -1.2 to 3.5, z -3.2 to 0.7",
      "scoop tippedABit": "x -2.9 to 2.9, y -1.2 to 2.4, z -3.2 to 0.1",
      "scoop tippedHalf": "x -2.9 to 2.9, y -1.2 to 3.1, z -3.2 to 0.2",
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

test("nothing costs more corners than it is worth", async () => {
  const costs: Record<string, number> = {};
  for (const [part, make] of Object.entries({ ...GIANT, ...TOYS })) {
    let triangles = 0;
    (await make()).object.traverse((node) => {
      if (node instanceof THREE.Mesh) triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
    });
    costs[part] = triangles;
  }
  expect(costs).toMatchInlineSnapshot(`
    {
      "ball": 1116,
      "crayon": 192,
      "eraser": 324,
      "hand": 3048,
      "leg": 2298,
      "magnet": 1528,
      "mendedHand": 3140,
      "otherHand": 2852,
      "pigeon": 592,
      "pins": 5440,
      "removalBox": 122,
      "roomHand": 3048,
      "scoop": 834,
    }
  `);
});
