import * as THREE from "three";
import { expect, test } from "vitest";
import { ARCH } from "../src/world/toys.ts";
import { archSolids } from "../src/world/tunnel.ts";

test("a toy thrown through an arch gets through, and one thrown at its foot, its shoulder or its top doesn't", () => {
  const stones = archSolids(ARCH, -13);
  const isStopped = (x: number, y: number) => stones.some(({ half, at, turn }) => {
    const { x: across, y: up } = new THREE.Vector3(x, y, -13).sub(at).applyQuaternion(turn.clone().invert());
    return Math.abs(across) <= half.x && Math.abs(up) <= half.y;
  });
  expect({ middle: isStopped(0, 1.5), beside: isStopped(2.2, 0.5), high: isStopped(0, 2.9), foot: isStopped(2.8, 0.3), shoulder: isStopped(1.95, 2.7), top: isStopped(0, 3.3) }).toEqual({ middle: false, beside: false, high: false, foot: true, shoulder: true, top: true });
});
