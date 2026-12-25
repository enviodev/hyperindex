// Whoever built all of it. How they are held comes from the seconds of an act and nothing else.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type ActId, ACTS, WholeChild } from "../src/ride/whole-child.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const IDS = Object.keys(ACTS) as ActId[];
const often = (act: ActId) => Array.from({ length: Math.ceil((ACTS[act].lasts + 2) * 15) }, (_, i) => i / 15);
const isShown = (part: THREE.Object3D | null): boolean => part === null || (part.visible && isShown(part.parent));
const shownMeshes = ({ object }: WholeChild) => {
  const meshes: THREE.Mesh[] = [];
  object.traverse((part) => part instanceof THREE.Mesh && isShown(part) && meshes.push(part));
  return meshes;
};
const EVERY = 7;
/** Where they are, as one of every few points. */
function points(child: WholeChild): THREE.Vector3[] {
  child.object.updateMatrixWorld(true);
  return shownMeshes(child).flatMap((mesh) => {
    const position = mesh.geometry.getAttribute("position");
    return Array.from({ length: Math.ceil(position.count / EVERY) }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i * EVERY).applyMatrix4(mesh.matrixWorld));
  });
}
const furthest = (one: THREE.Vector3[], other: THREE.Vector3[]) => Math.max(...one.map((at, i) => at.distanceTo(other[i]!)));

test("no more is drawn of them than there is room for, with the sock and without it", async () => {
  const child = await WholeChild.load();
  const drawn = () => {
    const meshes = shownMeshes(child);
    return { calls: meshes.length, isWithinLimit: meshes.reduce((sum, { geometry }) => sum + (geometry.index ?? geometry.getAttribute("position")).count / 3, 0) < 10_500 };
  };
  const withSock = drawn();
  child.hasSock = false;
  expect([withSock, drawn()]).toEqual([{ calls: 7, isWithinLimit: true }, { calls: 7, isWithinLimit: true }]);
});

test("the same seconds are the same picture, whatever was shown before, so an act can be played backwards", async () => {
  const child = await WholeChild.load();
  const at = (act: ActId, seconds: number) => (child.show(act, seconds), points(child));
  const forwards = IDS.map((act) => at(act, ACTS[act].lasts * 0.6));
  expect(IDS.map((_, i) => IDS.length - 1 - i).map((i) => furthest(at(IDS[i]!, ACTS[IDS[i]!].lasts * 0.6), forwards[i]!))).toEqual(IDS.map(() => 0));
});

test("no act starts with a jump from the end of the one before, and none has one in it", async () => {
  const child = await WholeChild.load();
  const jumps: string[] = [];
  let before: { act: ActId; at: THREE.Vector3[] } | null = null;
  for (const act of IDS) {
    for (const seconds of Array.from({ length: Math.ceil(ACTS[act].lasts * 40) + 1 }, (_, i) => Math.min(ACTS[act].lasts, i / 40))) {
      child.show(act, seconds);
      const at = points(child);
      const jumped = before ? furthest(before.at, at) : 0;
      if (jumped > 0.5) jumps.push(`${before!.act} to ${act} at ${seconds.toFixed(2)}: ${jumped.toFixed(2)} m`);
      before = { act, at };
    }
  }
  expect(jumps).toEqual([]);
}, 60_000);

test("nothing of them goes far into the floor, which gives a little", async () => {
  const child = await WholeChild.load();
  const lowest = IDS.map((act) => [act, Math.min(...often(act).map((seconds) => (child.show(act, seconds), points(child).reduce((low, { y }) => Math.min(low, y), Infinity))))] as const);
  expect(lowest.filter(([, low]) => low < -0.15).map(([act, low]) => `${act}: ${low.toFixed(2)} m`)).toEqual([]);
}, 60_000);
