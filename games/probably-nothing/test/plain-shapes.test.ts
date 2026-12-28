// Shapes are made in loops over plain numbers. They must be what three's own methods make, to the last bit.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { expect, test } from "vitest";
import { block, metreUv, roundedBox } from "../src/world/toy-shapes.ts";
import { board, put } from "../src/world/workshop.ts";

function slowMetreUv(geometry: THREE.BufferGeometry, metres: number, along: boolean): THREE.BufferGeometry {
  const position = geometry.getAttribute("position");
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const uv: number[] = [];
  for (let i = 0; i < position.count; i += 3) {
    a.fromBufferAttribute(position, i);
    const { x, y, z } = b.fromBufferAttribute(position, i + 1).sub(a).cross(c.fromBufferAttribute(position, i + 2).sub(a));
    const [facesX, facesY, facesZ] = [Math.abs(x), Math.abs(y), Math.abs(z)];
    for (let j = i; j < i + 3; j++) {
      const { x: right, y: up, z: back } = new THREE.Vector3().fromBufferAttribute(position, j);
      const pair = facesX > facesY && facesX > facesZ ? [back, up] : facesY > facesZ ? [back, right] : [right, up];
      uv.push(...(along ? pair.reverse() : pair).map((value) => value / metres));
    }
  }
  return geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
}
const slowBox = (width: number, height: number, depth: number, smooth: number, bevel: number, metres: number, along = false) => slowMetreUv(new RoundedBoxGeometry(width, height, depth, smooth, bevel), metres, along);
const wearing = (geometry: THREE.BufferGeometry, name: string, value: readonly number[]) => geometry.setAttribute(name, new THREE.Float32BufferAttribute(Array.from({ length: geometry.getAttribute("position").count }, () => value).flat(), value.length));
function slowBoard(width: number, height: number, depth: number, along: boolean): THREE.BufferGeometry {
  const geometry = slowBox(width, height, depth, 2, 0.02, 0.9, along);
  const position = geometry.getAttribute("position");
  geometry.setAttribute("aBox", new THREE.Float32BufferAttribute(Array.from({ length: position.count }, (_, i) => [position.getX(i), position.getY(i), position.getZ(i), 0]).flat(), 4));
  return wearing(geometry, "aHalf", [width / 2, height / 2, depth / 2]);
}
/** The bits of every number, so that 0 and -0 are two things. The order counts too: gluing goes by it. */
const bits = (geometry: THREE.BufferGeometry) => Object.entries(geometry.attributes).map(([name, { array, itemSize }]) => [name, itemSize, new Uint32Array(new Float32Array(array).buffer).join()]);

test("boxes, boards, their grain and where they are put are three's to the last bit", () => {
  const torus = () => new THREE.TorusGeometry(0.43, 0.07, 7, 28).toNonIndexed();
  const quick = [
    roundedBox(1.55, 0.11, 0.3, 0.05, 1), roundedBox(1.6, 0.62, 1.6, 0.28, 1.6, 4), block(0.64, 0.64, 1.29, 0.05, 2), board(0.2, 0.05, 2), metreUv(torus(), 0.7),
    put(board(0.1, 0.7, 0.3), 0.31, -1.7, 2.3, { tilt: 0.4, lean: -1.1, turn: 2.7 }), put(torus(), 0, 0, 0),
  ];
  const slow = [
    slowBox(1.55, 0.11, 0.3, 1, 0.05, 1), slowBox(1.6, 0.62, 1.6, 4, 0.28, 1.6), wearing(slowBox(0.64, 0.64, 1.29, 2, 0.05, 1.7), "aHalf", [0.32, 0.32, 0.645]), slowBoard(0.2, 0.05, 2, false), slowMetreUv(torus(), 0.7, false),
    slowBoard(0.1, 0.7, 0.3, true).rotateX(0.4).rotateZ(-1.1).rotateY(2.7).translate(0.31, -1.7, 2.3), torus().rotateX(0).rotateZ(0).rotateY(0).translate(0, 0, 0),
  ];
  expect(quick.map(bits)).toEqual(slow.map(bits));
});
