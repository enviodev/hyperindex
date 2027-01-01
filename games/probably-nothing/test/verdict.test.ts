// "So, was it nothing?" Whoever plays hangs up the answer, and neither of the two is the right one.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { NextBox, type Player, type Verdict, VERDICTS } from "../src/play/machines/next-box.ts";
import { LEANS_IN, ROW } from "../src/ride/outside.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group() }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const nobody: Player = { keepsakes: [], read: 0, put: null, verdict: null };
/** The eyes of whoever drives, from the floor under the box. */
const EYES = new THREE.Vector3(-ROW.x, 1.72, -13.45 - ROW.z);
const run = (row: NextBox, seconds: number) => {
  for (let time = 0; time < seconds; time += 1 / 60) row.update(1 / 60);
};
const cm = (metres: number) => Math.round(metres * 100);

/** Everything about a label that could make somebody take that one. */
async function weightOf(verdict: Verdict, read: number): Promise<{ weight: object; side: number }> {
  const heard: string[] = [];
  const sounds = new Proxy({}, { get: (_, name) => (...given: unknown[]) => void heard.push(`${String(name)} ${given.join()}`) }) as MachineSounds;
  const row = new NextBox(sounds, await NextBox.make(), { ...nobody, read });
  row.fill();
  row.showLabels();
  run(row, 2);
  row.ask();
  heard.length = 0;
  const label = row.labels.find(({ id }) => id === `verdict-${verdict}`)!;
  const { x, y, z } = label.object.position;
  const socket = row.sockets.find(({ id }) => id === "verdict")!;
  const size = new THREE.Box3().setFromObject(label.object).getSize(new THREE.Vector3());
  const said: Verdict[] = [];
  row.onVerdict = (one) => said.push(one);
  label.onDrop(socket, new THREE.Vector3());
  run(row, 1);
  const bulb = row.group.getObjectsByProperty("isMesh", true).map((mesh) => ((mesh as THREE.Mesh).material as THREE.MeshStandardMaterial).emissiveIntensity);
  const result = {
    side: Math.sign(x),
    weight: {
      apart: cm(Math.abs(x)), high: cm(y), deep: cm(z), size: size.toArray().map(cm), radius: label.radius, mass: label.mass, toItsPlace: cm(label.object.position.distanceTo(new THREE.Vector3(x, y, z))), heard: [...heard], bulb: cm(Math.max(...bulb)), lines: VERDICTS[verdict].length, begins: VERDICTS[verdict][0], isKept: said.length === 1 && row.said === verdict,
      others: row.labels.filter(({ enabled }) => enabled).length,
    },
  };
  row.dispose();
  return result;
}

test("both labels weigh the same, and which of them is on the left is as good as chance", async () => {
  const [nothing, something, nothingNext, somethingNext] = [await weightOf("nothing", 4), await weightOf("something", 4), await weightOf("nothing", 5), await weightOf("something", 5)];
  expect({ something: something.weight, nothingNext: nothingNext.weight, somethingNext: somethingNext.weight, sides: [nothing.side, something.side, nothingNext.side, somethingNext.side] }).toEqual({
    something: nothing.weight, nothingNext: nothing.weight, somethingNext: nothing.weight, sides: [-1, 1, 1, -1],
  });
  expect(nothing.weight).toMatchObject({ isKept: true, others: 0, heard: ["bell 0.4"] });
});

test("both can be told from each other and taken hold of, on the smallest phone, and nothing stands before them", async () => {
  const row = new NextBox(new Proxy({}, { get: () => () => {} }) as MachineSounds, await NextBox.make(), { ...nobody, keepsakes: ["genesis", "peg", "locks"] });
  row.fill();
  row.showLabels();
  run(row, 2);
  // As many degrees as a driver sees who leans in, on 844 pixels.
  const camera = new THREE.PerspectiveCamera(LEANS_IN.box.least, 390 / 844);
  camera.position.copy(EYES);
  camera.lookAt(0, 0.98, 0.35);
  camera.updateMatrixWorld();
  row.group.updateMatrixWorld(true);
  const onGlass = (object: THREE.Object3D) => {
    const box = new THREE.Box3().setFromObject(object);
    const [low, high] = [box.min, box.max].map((corner) => new THREE.Vector3(corner.x, corner.y, box.max.z).project(camera));
    return { left: ((low!.x + 1) * 390) / 2, right: ((high!.x + 1) * 390) / 2, bottom: ((low!.y + 1) * 844) / 2, top: ((high!.y + 1) * 844) / 2 };
  };
  const labels = row.labels.map(({ object }) => onGlass(object));
  const things = row.offers.filter(({ object }) => object.parent === row.group).map(({ object }) => onGlass(object));
  const isBefore = labels.some((label) => things.some((thing) => thing.right > label.left && thing.left < label.right && thing.top > label.bottom && thing.bottom < label.top));
  const [left, right] = labels as [(typeof labels)[0], (typeof labels)[0]];
  expect({ isBefore, isLarge: labels.every((label) => label.right - label.left > 115 && label.top - label.bottom > 66), isApart: right.left - left.right > 24, isInPicture: left.left > 8 && right.right < 382 }).toEqual({ isBefore: false, isLarge: true, isApart: true, isInPicture: true });
});

test("what was said hangs there for good, and whoever hasn't said it can still do that", async () => {
  const left = async (verdict: Verdict | null) => {
    const row = new NextBox(new Proxy({}, { get: () => () => {} }) as MachineSounds, await NextBox.make(), { ...nobody, verdict });
    row.fill();
    row.hangAsBefore();
    const there = row.labels.filter(({ object }) => object.visible).map(({ id, enabled }) => `${id}${enabled ? ", can be taken" : ""}`);
    row.dispose();
    return { said: row.said, there };
  };
  expect({ nothing: await left("nothing"), something: await left("something"), unsaid: await left(null) }).toEqual({
    nothing: { said: "nothing", there: ["verdict-nothing"] }, something: { said: "something", there: ["verdict-something"] },
    unsaid: { said: null, there: ["verdict-nothing, can be taken", "verdict-something, can be taken"] },
  });
});
