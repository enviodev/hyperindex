import * as THREE from "three";
import type { PackedKind } from "./packed-hall.ts";

// Whatever is painted first hides what comes after it, which is then not worked out at all. Three goes by materials and not by distance, and a kind of piece is drawn
// for all halls at once. But halls are alike: what is small stands near the rails, and what is large is a wall or a floor behind it.

/** How high the line from the eye runs along a hall. */
const EYE_HEIGHT = 1.7;
/** Stuck to something else, and a little in front of it: it can only be hidden by what isn't its own ground. */
const STUCK_ON = 100;

/** The less, the sooner: how far from the line of the eye half of a kind is, and how large each of them is. */
export function paintOrder({ geometry, material }: Pick<THREE.Mesh<THREE.BufferGeometry, THREE.Material>, "geometry" | "material">, all: readonly PackedKind[]): number {
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const away: number[] = [];
  let radii = 0;
  for (const { matrices, count } of all) for (let i = 0; i < count; i++) {
    sphere.copy(geometry.boundingSphere!).applyMatrix4(matrix.fromArray(matrices, i * 16));
    away.push(Math.hypot(sphere.center.x, sphere.center.y - EYE_HEIGHT));
    radii += sphere.radius;
  }
  away.sort((one, other) => one - other);
  return away[away.length >> 1]! + radii / away.length + (material.polygonOffset ? STUCK_ON : 0);
}
/** Between 0.1 and 0.9: the wagon, hands, ducks and scenes are painted at 0, cards at 0.95, and the wood outside from 7 on. */
export function ranked<Kind>(orders: ReadonlyMap<Kind, number>): Map<Kind, number> {
  const kinds = [...orders].sort(([, one], [, other]) => one - other);
  return new Map(kinds.map(([kind], rank) => [kind, 0.1 + (0.8 * rank) / kinds.length]));
}

const sphere = new THREE.Sphere();
const matrix = new THREE.Matrix4();
