import * as THREE from "three";
import { shownMeshes } from "../model/eye.ts";

/** The first thing in `scene` with this name. */
export function named(scene: THREE.Object3D, name: string): THREE.Object3D {
  const found = scene.getObjectByName(name);
  if (!found) throw new Error(`There is no "${name}" in the room`);
  return found;
}
export const meshesOf = (object: THREE.Object3D): THREE.Mesh[] => [...shownMeshes(object, false)].map(({ mesh }) => mesh);
/** Its corners as they are now, without what is hidden. */
export function pointsOf(object: THREE.Object3D): THREE.Vector3[] {
  object.updateWorldMatrix(true, true);
  return meshesOf(object).flatMap(({ geometry, matrixWorld }) => {
    const position = geometry.getAttribute("position");
    return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(matrixWorld));
  });
}
export const boxOf = (object: THREE.Object3D): THREE.Box3 => new THREE.Box3().setFromPoints(pointsOf(object));
/** Whether any part of the surface of `object` goes through `box`. */
export function goesThrough(object: THREE.Object3D, box: THREE.Box3): boolean {
  object.updateWorldMatrix(true, true);
  const triangle = new THREE.Triangle();
  return meshesOf(object).some(({ geometry, matrixWorld }) => {
    const { index } = geometry, position = geometry.getAttribute("position");
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox!.clone().applyMatrix4(matrixWorld).intersectsBox(box)) return false;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      for (const [k, corner] of [triangle.a, triangle.b, triangle.c].entries()) corner.fromBufferAttribute(position, index?.getX(i + k) ?? i + k).applyMatrix4(matrixWorld);
      if (box.intersectsTriangle(triangle)) return true;
    }
    return false;
  });
}
export const trianglesOf = (object: THREE.Object3D): number => meshesOf(object).reduce((sum, { geometry }) => sum + (geometry.index?.count ?? geometry.getAttribute("position").count) / 3, 0);
