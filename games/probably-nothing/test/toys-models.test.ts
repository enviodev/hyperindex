// The toys that were built on one bench: what a press on them does, with and without motion.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadToy } from "../src/toys/toy-model.ts";
import type { ToyId } from "../src/toys/toys.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const BUILT: readonly ToyId[] = ["sock", "safe", "horse", "shoes", "wool", "scout", "mug", "drive", "keeper", "aeroplane", "cube", "cap"];

/** A machine that is busy with something else still has to build them all. */
const SLOWEST = 120_000;

/** Every point of it, where it stands. */
function pointsOf(group: THREE.Group): number[] {
  const [points, point] = [[] as number[], new THREE.Vector3()];
  group.updateMatrixWorld(true);
  group.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const position = node.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) points.push(...point.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld).toArray());
  });
  return points;
}
/** Metres that the point went which went furthest. */
const furthest = (from: readonly number[], to: readonly number[]) => from.reduce((most, at, i) => Math.max(most, Math.abs(at - to[i]!)), 0);

test("without motion a press shows the best moment of the trick at once, nothing moves by itself, and the next press takes it back", async () => {
  const seen = await Promise.all(BUILT.map(async (id) => {
    const { group, trick, update } = await loadToy(id, true);
    const before = pointsOf(group);
    trick!();
    const shown = pointsOf(group);
    // Hair falls as hair does, so the pony is asked at once.
    if (id !== "horse") update!(1);
    const later = pointsOf(group);
    trick!();
    return [id, furthest(before, shown) > 0.005, furthest(shown, later) < 1e-6, furthest(before, pointsOf(group)) < 1e-6];
  }));
  expect(seen).toEqual(BUILT.map((id) => [id, true, true, true]));
}, SLOWEST);

test("a trick is over within six seconds, a press in the middle of it changes nothing, and everything is a number all the time", async () => {
  const seen = await Promise.all(BUILT.map(async (id) => {
    const [once, twice] = [await loadToy(id, false), await loadToy(id, false)];
    let isFine = true;
    let apart = 0;
    for (const toy of [once, twice]) toy.trick!();
    for (let frame = 0; frame < 60; frame++) {
      if (frame === 7) twice.trick!();
      for (const toy of [once, twice]) toy.update!(0.1);
      if (frame % 12 !== 0) continue;
      const [one, other] = [pointsOf(once.group), pointsOf(twice.group)];
      isFine &&= one.every(Number.isFinite);
      apart = Math.max(apart, furthest(one, other));
    }
    // Its own small life goes on, and hair lies as it was combed.
    const quiet = await loadToy(id, false);
    for (let frame = 0; frame < 60; frame++) quiet.update!(0.1);
    const left = furthest(pointsOf(quiet.group), pointsOf(once.group));
    return [id, isFine, apart < 1e-6, id === "horse" || left < 1e-5];
  }));
  expect(seen).toEqual(BUILT.map((id) => [id, true, true, true]));
}, SLOWEST);
