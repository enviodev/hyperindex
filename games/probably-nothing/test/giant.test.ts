// Somebody enormous, and their toys: how big each is, however it is held.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PosedModel } from "../src/collapse/smash/posed-model.ts";
import type { GiantPart, Poses } from "../src/collapse/smash/smashes.ts";
import type { GiantPoses } from "../src/collapse/smash/the-giant.ts";
import { TOYS } from "../src/collapse/smash/toys.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** The giant itself is in `the-giant.test.ts`. */
type Other = Exclude<GiantPart, keyof GiantPoses>;
const POSES: { [Part in Other]: readonly Poses[Part][] } = {
  pigeon: ["stands", "stamped", "wearsCap"],
  ball: ["round"],
  magnet: ["hangs", "holds1", "holds2", "holds3", "holds4", "holds5"],
  cloth: ["hangs"],
  armShadow: ["lies"],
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
  for (const [part, make] of Object.entries({ ...TOYS })) {
    const model = (await make()) as PosedModel<string>;
    for (const pose of POSES[part as Other]) {
      model.pose(pose);
      reaches[`${part} ${pose}`] = reach(model.object);
    }
  }
  expect(reaches).toMatchInlineSnapshot(`
    {
      "armShadow lies": "x -3.2 to 3.2, y 0.1 to 0.1, z -23.0 to 2.6",
      "ball round": "x -1.3 to 1.3, y -1.3 to 1.3, z -1.3 to 1.3",
      "cloth hangs": "x -2.8 to 2.8, y -3.9 to 0.0, z -0.2 to 0.2",
      "crayon whole": "x -0.1 to 0.1, y 0.0 to 1.2, z -0.1 to 0.1",
      "eraser whole": "x -0.4 to 0.4, y -0.2 to 0.2, z 0.0 to 0.2",
      "magnet hangs": "x -8.1 to 8.1, y -2.2 to 3.6, z -1.9 to 0.4",
      "magnet holds1": "x -7.7 to 8.1, y -2.2 to 3.6, z -1.9 to 0.4",
      "magnet holds2": "x -7.7 to 7.5, y -2.2 to 3.6, z -1.8 to 0.5",
      "magnet holds3": "x -7.7 to 7.5, y -2.2 to 3.6, z -1.7 to 0.5",
      "magnet holds4": "x -1.4 to 7.5, y -2.2 to 3.6, z -1.6 to 0.5",
      "magnet holds5": "x -1.4 to 1.7, y -2.0 to 3.6, z -0.4 to 0.5",
      "pigeon stamped": "x -1.1 to 1.1, y 0.0 to 3.1, z -1.7 to 1.5",
      "pigeon stands": "x -1.1 to 1.1, y 0.0 to 3.1, z -1.7 to 1.5",
      "pigeon wearsCap": "x -1.1 to 1.1, y 0.0 to 3.4, z -1.7 to 1.5",
      "pins stand": "x -2.0 to 2.0, y 0.0 to 2.1, z -3.0 to 0.5",
      "pins struck": "x -3.0 to 3.0, y 0.0 to 1.0, z -9.1 to 2.0",
      "removalBox open": "x -0.7 to 0.7, y 0.0 to 0.6, z -0.5 to 0.4",
      "removalBox shut": "x -0.5 to 0.5, y 0.0 to 0.6, z -0.3 to 0.3",
      "removalBox taped": "x -0.5 to 0.5, y 0.0 to 0.6, z -0.3 to 0.3",
    }
  `);
});

test("a blend starts at one pose, ends at the other, and remembers nothing of what was before", async () => {
  const magnet = await TOYS.magnet();
  const at = (from: Poses["magnet"], to: Poses["magnet"], share: number) => (magnet.blend(from, to, share), reach(magnet.object));
  const held = (pose: Poses["magnet"]) => (magnet.pose(pose), reach(magnet.object));
  const [hangs, holds] = [held("hangs"), held("holds5")];
  const half = at("hangs", "holds5", 0.5);
  expect([at("hangs", "holds5", 1), at("hangs", "holds5", 0), at("holds5", "hangs", 0.5), half === hangs || half === holds]).toEqual([holds, hangs, half, false]);
});

test("nothing costs more corners than it is worth", async () => {
  const costs: Record<string, number> = {};
  for (const [part, make] of Object.entries({ ...TOYS })) {
    let triangles = 0;
    (await make()).object.traverse((node) => {
      if (node instanceof THREE.Mesh) triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
    });
    costs[part] = triangles;
  }
  expect(costs).toMatchInlineSnapshot(`
    {
      "armShadow": 2,
      "ball": 1004,
      "cloth": 1504,
      "crayon": 192,
      "eraser": 324,
      "magnet": 3948,
      "pigeon": 592,
      "pins": 5440,
      "removalBox": 122,
    }
  `);
});
