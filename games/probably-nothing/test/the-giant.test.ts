// The giant: one body at one size, how far each part of it reaches, what it costs, and the wood that it stands in.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type GiantPoses, IN_ROOM, SHADE, shadeAt, THE_GIANT } from "../src/collapse/smash/the-giant.ts";
import type { PosedModel } from "../src/collapse/smash/posed-model.ts";
import { daylightUniforms } from "../src/world/daylight.ts";
import { ForestAllRound } from "../src/world/forest-all-round.ts";
import { line } from "../src/world/line.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => (line.off(), vi.unstubAllGlobals()));

const HAND = ["flat", "open", "pinches", "hooks", "scoops", "fist", "pushes"] as const;
const POSES: { [Part in keyof GiantPoses]: readonly GiantPoses[Part][] } = { foot: ["stands", "toesUp"], rightHand: HAND, leftHand: HAND, rightHandInRoom: HAND, leftHandInRoom: [...HAND, "noThumb", "drawnThumb"], figure: ["over", "low", "stoops"] };
const PARTS = Object.keys(THE_GIANT) as (keyof GiantPoses)[];
const made = async (part: keyof GiantPoses) => (await THE_GIANT[part]()) as PosedModel<string>;

/** The palm and the fingers, or the foot, or the head and shoulders: what somebody sees of a part, without how far it goes on. */
const SEEN: { [Part in keyof GiantPoses]: (at: THREE.Vector3) => boolean } = { foot: ({ y }) => y < 3, rightHand: ({ z }) => z > 0, leftHand: ({ z }) => z > 0, rightHandInRoom: ({ z }) => z > 0, leftHandInRoom: ({ z }) => z > 0, figure: ({ y }) => y > 0 };
function reach(model: PosedModel<string>, isSeen: (at: THREE.Vector3) => boolean): string {
  model.object.updateMatrixWorld(true);
  const [box, at] = [new THREE.Box3(), new THREE.Vector3()];
  model.object.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    for (let i = 0; i < node.geometry.getAttribute("position").count; i++) if (isSeen(node.getVertexPosition(i, at).applyMatrix4(node.matrixWorld))) box.expandByPoint(at);
  });
  const { min, max } = box;
  return (["x", "y", "z"] as const).map((axis) => `${axis} ${min[axis].toFixed(1)} to ${max[axis].toFixed(1)}`).join(", ").replaceAll("-0.0", "0.0");
}

test("every part is as large as the rest of the body in each of its poses", async () => {
  const reaches: Record<string, string> = {};
  for (const part of PARTS) {
    const model = await made(part);
    for (const pose of POSES[part]) (model.pose(pose), (reaches[`${part} ${pose}`] = reach(model, SEEN[part])));
  }
  expect(reaches).toMatchInlineSnapshot(`
    {
      "figure low": "x -6.8 to 6.9, y 0.0 to 6.8, z -3.7 to 4.7",
      "figure over": "x -6.8 to 6.9, y 0.0 to 6.8, z -3.7 to 4.7",
      "figure stoops": "x -6.8 to 6.9, y 0.0 to 4.8, z -3.7 to 4.9",
      "foot stands": "x -1.6 to 1.7, y -0.1 to 3.0, z -1.6 to 5.6",
      "foot toesUp": "x -1.6 to 1.7, y -0.1 to 3.0, z -1.6 to 5.5",
      "leftHand fist": "x -1.9 to 1.8, y -2.4 to 0.9, z 0.0 to 2.8",
      "leftHand flat": "x -2.6 to 1.8, y -1.1 to 0.9, z 0.0 to 5.1",
      "leftHand hooks": "x -2.2 to 2.0, y -1.7 to 1.1, z 0.0 to 4.6",
      "leftHand open": "x -3.5 to 2.4, y -1.1 to 0.9, z 0.0 to 5.1",
      "leftHand pinches": "x -2.0 to 2.0, y -2.2 to 0.9, z 0.0 to 4.1",
      "leftHand pushes": "x -2.2 to 1.8, y -2.3 to 0.9, z 0.0 to 4.6",
      "leftHand scoops": "x -2.3 to 1.8, y -1.6 to 0.9, z 0.0 to 4.8",
      "leftHandInRoom drawnThumb": "x -1.7 to 1.0, y -0.6 to 0.5, z 0.0 to 2.8",
      "leftHandInRoom fist": "x -1.0 to 1.0, y -1.3 to 0.5, z 0.0 to 1.5",
      "leftHandInRoom flat": "x -1.4 to 1.0, y -0.6 to 0.5, z 0.0 to 2.8",
      "leftHandInRoom hooks": "x -1.2 to 1.1, y -1.0 to 0.6, z 0.0 to 2.5",
      "leftHandInRoom noThumb": "x -1.1 to 1.0, y -0.5 to 0.5, z 0.0 to 2.8",
      "leftHandInRoom open": "x -1.9 to 1.3, y -0.6 to 0.5, z 0.0 to 2.8",
      "leftHandInRoom pinches": "x -1.1 to 1.1, y -1.2 to 0.5, z 0.0 to 2.3",
      "leftHandInRoom pushes": "x -1.2 to 1.0, y -1.2 to 0.5, z 0.0 to 2.6",
      "leftHandInRoom scoops": "x -1.3 to 1.0, y -0.9 to 0.5, z 0.0 to 2.6",
      "rightHand fist": "x -1.8 to 1.9, y -2.4 to 0.9, z 0.0 to 2.8",
      "rightHand flat": "x -1.8 to 2.6, y -1.1 to 0.9, z 0.0 to 5.1",
      "rightHand hooks": "x -2.0 to 2.2, y -1.7 to 1.1, z 0.0 to 4.6",
      "rightHand open": "x -2.4 to 3.5, y -1.0 to 0.9, z 0.0 to 5.1",
      "rightHand pinches": "x -2.0 to 2.0, y -2.2 to 0.9, z 0.0 to 4.1",
      "rightHand pushes": "x -1.8 to 2.2, y -2.3 to 0.9, z 0.0 to 4.6",
      "rightHand scoops": "x -1.8 to 2.3, y -1.5 to 0.9, z 0.0 to 4.8",
      "rightHandInRoom fist": "x -1.0 to 1.0, y -1.3 to 0.5, z 0.0 to 1.5",
      "rightHandInRoom flat": "x -1.0 to 1.5, y -0.6 to 0.5, z 0.0 to 2.8",
      "rightHandInRoom hooks": "x -1.1 to 1.2, y -1.0 to 0.6, z 0.0 to 2.5",
      "rightHandInRoom open": "x -1.3 to 1.9, y -0.6 to 0.5, z 0.0 to 2.8",
      "rightHandInRoom pinches": "x -1.1 to 1.1, y -1.2 to 0.5, z 0.0 to 2.3",
      "rightHandInRoom pushes": "x -1.0 to 1.2, y -1.2 to 0.5, z 0.0 to 2.6",
      "rightHandInRoom scoops": "x -1.0 to 1.3, y -0.9 to 0.5, z 0.0 to 2.6",
    }
  `);
}, 60000);

test("there are two sizes and no third, no part costs more than it may, and thumb and forefinger meet at what a hand carries", async () => {
  const seen: Record<string, object> = {};
  for (const part of PARTS) {
    const model = await made(part);
    let [triangles, draws] = [0, 0];
    model.object.traverse((node) => {
      if (node instanceof THREE.Mesh) [triangles, draws] = [triangles + node.geometry.index!.count / 3, draws + 1];
    });
    const size = model.object.scale.x;
    let gap: number | null = null;
    if (part.includes("Hand")) {
      model.pose("pinches");
      model.object.updateMatrixWorld(true);
      const at = model.carries.getWorldPosition(new THREE.Vector3());
      const tip = (name: string) => {
        const corner = new THREE.Vector3();
        let near = Infinity;
        model.object.traverse((node) => {
          if (!(node instanceof THREE.SkinnedMesh)) return;
          const bone = node.skeleton.bones.indexOf(boneOf(model, name));
          const [index, weight] = [node.geometry.getAttribute("skinIndex"), node.geometry.getAttribute("skinWeight")];
          for (let i = 0; i < index.count; i++) if (index.getX(i) === bone && weight.getX(i) > 0.5) near = Math.min(near, node.getVertexPosition(i, corner).applyMatrix4(node.matrixWorld).distanceTo(at));
        });
        return near / size;
      };
      gap = Math.max(tip("fore3"), tip("thumb3"));
    }
    seen[part] = { size: size === 1 ? "of the giant" : size === IN_ROOM ? "in the room" : size, draws, isCheap: triangles < 12000, ...(gap === null ? {} : { holds: gap < 0.15 }) };
  }
  const hand = { draws: 1, isCheap: true, holds: true };
  expect(seen).toEqual({
    foot: { size: "of the giant", draws: 1, isCheap: true }, rightHand: { size: "of the giant", ...hand }, leftHand: { size: "of the giant", ...hand },
    rightHandInRoom: { size: "in the room", ...hand }, leftHandInRoom: { size: "in the room", ...hand }, figure: { size: "of the giant", draws: 2, isCheap: true },
  });
}, 60000);
/** The bones are in the order in which they were made. */
const boneOf = (model: PosedModel<string>, name: string): THREE.Bone => {
  const found: THREE.Bone[] = [];
  model.object.traverse((node) => void (node instanceof THREE.Bone && node.name === name && found.push(node)));
  return found[0]!;
};

test("its shade comes once and evenly, before it does, and goes the same way", () => {
  const seen = Array.from({ length: 101 }, (_, i) => shadeAt(i / 10, 2, 6));
  const steps = seen.slice(1).map((value, i) => value - seen[i]!);
  const turns = steps.filter((step, i) => i > 0 && step * steps[i - 1]! < 0).length;
  expect({ before: seen[20], there: shadeAt(2 + SHADE.comes, 2, 6), stays: shadeAt(5, 2, 6), gone: shadeAt(6 + SHADE.goes, 2, 6), turns, isEven: Math.max(...steps.map(Math.abs)) < 0.12 }).toEqual({ before: 0, there: 1, stays: 1, gone: 0, turns: 0, isEven: true });
});

test.each([["level and round a bend", 90, 0], ["uphill", 0, 6], ["downhill and round a bend", -60, -6]])("%s, the ground of the wood is level and never comes over the rails", (_, turn, climb) => {
  line.lay([{ halls: 40, turn, climb }]);
  const z = -90;
  const forest = new ForestAllRound({ ...daylightUniforms }, false);
  forest.placeAt(z, 2);
  const rails = Array.from({ length: 30 }, (_, i) => line.at(z + 10 - i * 2).position.y);
  const { x, z: across } = line.at(z).position;
  const { position, rotation } = forest.object;
  forest.dispose();
  expect({ isBent: forest.object.userData["unbent"] !== true, isLevel: rotation.x === 0 && rotation.z === 0, isRoundWagon: Math.hypot(position.x - x, position.z - across) < 1e-6, isUnderRails: position.y < Math.min(...rails) - 2 }).toEqual({ isBent: false, isLevel: true, isRoundWagon: true, isUnderRails: true });
});
