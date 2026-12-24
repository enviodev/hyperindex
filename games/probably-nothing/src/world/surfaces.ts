import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { HALL_LENGTH } from "./hall-light.ts";

export const HALF_WIDTH = 3.3;
const WALL_HEIGHT = 2.3;
const APEX = 4.35;
/** Metres one repeat of a texture covers. It divides a hall evenly, so halls join without a seam. */
const TEXTURE_METRES = HALL_LENGTH / 4;

/** Smooth noise that repeats every hall along z. */
function noise(x: number, y: number, z: number): number {
  const wrap = (cell: number, period: number) => ((cell % period) + period) % period;
  const hash = (a: number, b: number, c: number) => {
    const n = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [fx, fy, fz] = [ease(x - ix), ease(y - iy), ease(z - iz)];
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const [dx, dy, dz] = [i & 1, (i >> 1) & 1, i >> 2];
    sum += hash(ix + dx, iy + dy, wrap(iz + dz, HALL_LENGTH)) * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
  }
  return sum - 0.5;
}

/** The outline of a hall, from one foot of the arch to the other. */
function outline(points: number): THREE.Vector2[] {
  const line: THREE.Vector2[] = [];
  const arch = Math.PI * 0.5 * (HALF_WIDTH + (APEX - WALL_HEIGHT));
  const total = WALL_HEIGHT * 2 + arch;
  for (let i = 0; i <= points; i++) {
    const along = (i / points) * total;
    if (along < WALL_HEIGHT) line.push(new THREE.Vector2(-HALF_WIDTH, along));
    else if (along > WALL_HEIGHT + arch) line.push(new THREE.Vector2(HALF_WIDTH, total - along));
    else {
      const angle = Math.PI * (1 - (along - WALL_HEIGHT) / arch);
      line.push(new THREE.Vector2(Math.cos(angle) * HALF_WIDTH, WALL_HEIGHT + Math.sin(angle) * (APEX - WALL_HEIGHT)));
    }
  }
  return line;
}

/** The same outline as a shape to cut out of a wall, or to fill the end of a tunnel with. */
export function archPath(x: number, scale = 1): THREE.Path {
  return new THREE.Path(outline(40).map((point) => new THREE.Vector2(x + point.x * scale, point.y * scale)));
}

/** Walls and ceiling of one hall. `rough` is how far the rock wanders, in metres. */
export function hallGeometry(rough: number): THREE.BufferGeometry {
  const across = 44;
  const along = 40;
  const line = outline(across);
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  let run = 0;
  for (let i = 0; i <= across; i++) {
    const point = line[i]!;
    if (i > 0) run += point.distanceTo(line[i - 1]!);
    const before = line[Math.max(0, i - 1)]!;
    const after = line[Math.min(across, i + 1)]!;
    // Points inwards.
    const normal = new THREE.Vector2(after.y - before.y, -(after.x - before.x)).normalize();
    for (let j = 0; j <= along; j++) {
      const z = -(j / along) * HALL_LENGTH;
      const bump = (noise(point.x * 0.7 + 5, point.y * 0.7, z / 1) * 1.1 + noise(point.x * 1.7, point.y * 1.7 + 9, z * 2) * 0.55) * rough;
      positions.push(point.x - normal.x * bump, point.y - normal.y * bump, z);
      uvs.push(-z / TEXTURE_METRES, run / TEXTURE_METRES);
    }
  }
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < along; j++) {
      const a = i * (along + 1) + j;
      const b = a + along + 1;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

export function floorGeometry(rough: number, width = HALF_WIDTH * 2 + 0.6, length = HALL_LENGTH): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(width, length, 24, 40);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, 0, -length / 2);
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  const uv = geometry.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < position.count; i++) {
    const [x, z] = [position.getX(i), position.getZ(i)];
    position.setY(i, noise(x * 1.3, 3, z * 2) * rough);
    uv.setXY(i, x / TEXTURE_METRES, -z / TEXTURE_METRES);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** A beam, textured by its own size so the grain never stretches. */
export function beam(width: number, height: number, depth: number, x = 0, y = 0, z = 0, metres = 1.6): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(width, height, depth).toNonIndexed();
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
  const uv = geometry.getAttribute("uv") as THREE.BufferAttribute;
  const longest = Math.max(width, height, depth);
  for (let i = 0; i < position.count; i++) {
    const p = [position.getX(i), position.getY(i), position.getZ(i)] as const;
    const n = [Math.abs(normal.getX(i)), Math.abs(normal.getY(i)), Math.abs(normal.getZ(i))] as const;
    const [a, b] = n[0] > 0.5 ? [1, 2] : n[1] > 0.5 ? [0, 2] : [0, 1];
    const sizes = [width, height, depth];
    // The grain runs along the length.
    const [u, v] = sizes[a!] === longest ? [p[b!]!, p[a!]!] : [p[a!]!, p[b!]!];
    uv.setXY(i, u / metres + x * 0.37, v / metres + z * 0.21);
  }
  geometry.translate(x, y, z);
  return geometry;
}

/** The frame between two halls: posts, a lintel and two braces. */
export function portalGeometry(thickness: number): THREE.BufferGeometry {
  const x = HALF_WIDTH - 0.12;
  const parts = [beam(thickness, 3.2, thickness, -x, 1.6), beam(thickness, 3.2, thickness, x, 1.6), beam(x * 2 + thickness * 1.8, thickness * 1.15, thickness * 1.1, 0, 3.2 + thickness / 2)];
  for (const side of [-1, 1]) {
    const brace = beam(thickness * 0.7, 1.15, thickness * 0.6);
    brace.rotateZ(side * 0.78);
    brace.translate(side * (x - 0.46), 2.78, 0);
    parts.push(brace);
  }
  return mergeGeometries(parts);
}

export function sleepersGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let z = 0.4; z < HALL_LENGTH; z += 0.65) parts.push(beam(1.5, 0.1, 0.2, Math.sin(z * 9) * 0.03, 0.05, -z));
  return mergeGeometries(parts);
}
export const RAIL_TOP = 0.2;
export const GAUGE = 0.9;
export function railsGeometry(length = HALL_LENGTH): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const x = (side * GAUGE) / 2;
    parts.push(beam(0.09, 0.02, length, x, 0.11, -length / 2), beam(0.018, 0.06, length, x, 0.15, -length / 2), beam(0.05, 0.026, length, x, RAIL_TOP - 0.013, -length / 2));
  }
  return mergeGeometries(parts);
}
