import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// The shapes that toys are put together from.

/** Gives a whole part a colour that the instance's doesn't change. */
export function painted(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const { r, g, b } = new THREE.Color(color);
  return withConstant(geometry, "aOwn", [r, g, b, 0]);
}
const tinted = (geometry: THREE.BufferGeometry) => withConstant(geometry, "aOwn", [0, 0, 0, 1]);
/** The same numbers for every point. */
export function withConstant(geometry: THREE.BufferGeometry, name: string, value: readonly number[]): THREE.BufferGeometry {
  const array = new Float32Array(geometry.getAttribute("position").count * value.length);
  if (array.length > 0) array.set(value);
  for (let filled = value.length; filled < array.length; filled *= 2) array.copyWithin(filled, 0, filled);
  return geometry.setAttribute(name, new THREE.BufferAttribute(array, value.length));
}
/** Puts parts together that were made in different ways. */
export function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  return mergeGeometries(
    parts.map((part) => {
      const geometry = part.index ? part.toNonIndexed() : part;
      if (!geometry.getAttribute("aOwn")) tinted(geometry);
      for (const name of Object.keys(geometry.attributes)) if (!["position", "normal", "uv", "aOwn"].includes(name)) geometry.deleteAttribute(name);
      geometry.clearGroups();
      return geometry;
    }),
  );
}

// A ride makes hundreds of shapes while somebody waits for it, so what is done to every point is done on plain numbers.
// Three's way has a method and a vector for each of them, and takes several times as long.

/** UVs in metres, from whichever side each face is on. `along` turns the grain to run up instead. */
export function metreUv(source: THREE.BufferGeometry, metres: number, along = false): THREE.BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source;
  const { array } = geometry.getAttribute("position");
  const uv = new Float32Array((array.length / 3) * 2);
  for (let i = 0, to = 0; i < array.length; i += 9) {
    const x = array[i]!, y = array[i + 1]!, z = array[i + 2]!;
    const ax = array[i + 3]! - x, ay = array[i + 4]! - y, az = array[i + 5]! - z;
    const bx = array[i + 6]! - x, by = array[i + 7]! - y, bz = array[i + 8]! - z;
    const facesX = Math.abs(ay * bz - az * by), facesY = Math.abs(az * bx - ax * bz), facesZ = Math.abs(ax * by - ay * bx);
    const [across, up] = facesX > facesY && facesX > facesZ ? [2, 1] : facesY > facesZ ? [2, 0] : [0, 1];
    const [u, v] = along ? [up, across] : [across, up];
    for (let point = i; point < i + 9; point += 3) {
      uv[to++] = array[point + u]! / metres;
      uv[to++] = array[point + v]! / metres;
    }
  }
  return geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}
/** The triangles of a box of one metre that is cut into so many squares each way. */
const squaredBoxes = new Map<number, Float32Array>();
/** Three's RoundedBoxGeometry to the last bit, without the UVs, which `metreUv` replaces. */
export function roundedCorners(width: number, height: number, depth: number, smooth: number, radius: number): THREE.BufferGeometry {
  const squares = smooth * 2 + 1;
  let from = squaredBoxes.get(squares);
  if (!from) squaredBoxes.set(squares, (from = new THREE.BoxGeometry(1, 1, 1, squares, squares, squares).toNonIndexed().getAttribute("position").array as Float32Array));
  const round = Math.min(width / 2, height / 2, depth / 2, radius);
  const [flatX, flatY, flatZ, halfSquare] = [width * 0.5 - round, height * 0.5 - round, depth * 0.5 - round, 0.5 / squares];
  const [position, normal] = [new Float32Array(from.length), new Float32Array(from.length)];
  for (let i = 0; i < from.length; i += 3) {
    const x = from[i]!, y = from[i + 1]!, z = from[i + 2]!;
    const sideX = Math.sign(x), sideY = Math.sign(y), sideZ = Math.sign(z);
    const outX = x - sideX * halfSquare, outY = y - sideY * halfSquare, outZ = z - sideZ * halfSquare;
    const shorter = 1 / (Math.sqrt(outX * outX + outY * outY + outZ * outZ) || 1);
    position[i] = flatX * sideX + outX * shorter * round;
    position[i + 1] = flatY * sideY + outY * shorter * round;
    position[i + 2] = flatZ * sideZ + outZ * shorter * round;
    normal[i] = outX * shorter;
    normal[i + 1] = outY * shorter;
    normal[i + 2] = outZ * shorter;
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(position, 3)).setAttribute("normal", new THREE.BufferAttribute(normal, 3));
}

export function roundedBox(width: number, height: number, depth: number, bevel = 0.04, metres = 1.7, smooth = 1): THREE.BufferGeometry {
  return metreUv(roundedCorners(width, height, depth, smooth, Math.min(bevel, width / 2.01, height / 2.01, depth / 2.01)), metres);
}
/** A box for the paint to wear off. */
export const block = (width: number, height: number, depth: number, bevel = 0.04, smooth = 1) => withConstant(roundedBox(width, height, depth, bevel, 1.7, smooth), "aHalf", [width / 2, height / 2, depth / 2]);
/** The same box with sharp corners, for where a round one is no more than a pixel. A ninth of the triangles. Null for whatever isn't a box. */
export function plainBlock(rounded: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const half = rounded.getAttribute("aHalf");
  rounded.computeBoundingBox();
  const [size, middle] = [rounded.boundingBox!.getSize(new THREE.Vector3()), rounded.boundingBox!.getCenter(new THREE.Vector3())];
  if (!half || Math.max(Math.abs(size.x - half.getX(0) * 2), Math.abs(size.y - half.getY(0) * 2), Math.abs(size.z - half.getZ(0) * 2)) > 1e-3) return null;
  return withConstant(metreUv(new THREE.BoxGeometry(size.x, size.y, size.z).translate(middle.x, middle.y, middle.z), 1.7), "aHalf", [half.getX(0), half.getY(0), half.getZ(0)]);
}

// ---- Bits of small toys ----

/** Metres. Nobody sees the corners of a part that is smaller, and a coin with twenty round crumbs had eight thousand triangles. */
const CRUMB = 0.06;
export const ball = (radius: number, x: number, y: number, z: number, [wide, tall, deep]: readonly [number, number, number] = [1, 1, 1]) => new THREE.SphereGeometry(radius, ...(radius < CRUMB ? [9, 6] : [16, 11])).scale(wide, tall, deep).translate(x, y, z);
export const HAND_INK = "#2a1a1c";
export const stitched = (parts: THREE.BufferGeometry[]) => metreUv(merged(parts), 0.8);
export const softBox = (width: number, height: number, depth: number, x: number, y: number, z: number, bevel = Math.min(width, height, depth) * 0.3) => roundedBox(width, height, depth, bevel, 1, Math.min(width, height, depth) < CRUMB ? 1 : 2).translate(x, y, z);
export const disc = (radius: number, thick: number, x: number, y: number, z: number) => new THREE.CylinderGeometry(radius, radius * 1.06, thick, 22).rotateX(Math.PI / 2).translate(x, y, z);
export const upright = (radius: number, height: number, x: number, y: number, z: number, top = radius) => new THREE.CylinderGeometry(top, radius, height, 18).translate(x, y, z);
export const hoop = (radius: number, thick: number, x: number, y: number, z: number) => new THREE.TorusGeometry(radius, thick, 8, 22).translate(x, y, z);
export const lying = (radius: number, thick: number, y: number) => new THREE.TorusGeometry(radius, thick, 9, 22).rotateX(Math.PI / 2).translate(0, y, 0);
export const evenly = (count: number, make: (turn: number, i: number) => THREE.BufferGeometry) => Array.from({ length: count }, (_, i) => make((i / count) * Math.PI * 2, i));
