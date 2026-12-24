import * as THREE from "three";
import { smoothstep } from "../engine/math.ts";

const hash = (x: number, z: number) => {
  const value = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return value - Math.floor(value);
};
function noise(x: number, z: number): number {
  const [ix, iz] = [Math.floor(x), Math.floor(z)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [u, v] = [ease(x - ix), ease(z - iz)];
  const [a, b, c, d] = [hash(ix, iz), hash(ix + 1, iz), hash(ix, iz + 1), hash(ix + 1, iz + 1)];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Drifts: big slow ones with small ones on them. */
export const drift = (x: number, z: number) => noise(x * 0.045, z * 0.045) * 3.4 + noise(x * 0.16 + 7, z * 0.16) * 0.8 + noise(x * 0.62, z * 0.62 + 3) * 0.13;

/** A field of snow. `height` says how high it lies at a point. */
export function snowField(material: THREE.Material, area: { x: number; z: number; width: number; depth: number; step: number }, height: (x: number, z: number) => number): THREE.Mesh {
  const columns = Math.round(area.width / area.step);
  const rows = Math.round(area.depth / area.step);
  const geometry = new THREE.PlaneGeometry(area.width, area.depth, columns, rows).rotateX(-Math.PI / 2).translate(area.x, 0, area.z);
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++) {
    const [x, z] = [position.getX(i), position.getZ(i)];
    position.setY(i, height(x, z));
    uv.setXY(i, x / 2.6, z / 2.6);
  }
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = mesh.castShadow = true;
  return mesh;
}
/** Dug out either side of the line. */
export const besideTheLine = (x: number, z: number, edge = 1.7) => {
  const bank = smoothstep(edge, edge + 5.5, Math.abs(x));
  return bank * (0.35 + drift(x, z) * 0.9) + 0.02;
};
