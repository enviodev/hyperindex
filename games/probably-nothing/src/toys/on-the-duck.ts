import * as THREE from "three";
import { HEAD } from "./masks/mask-bench.ts";

/** The middle of her head, in the space of whatever she stands in. Hers is the highest quarter of her. */
function headOf(duck: THREE.Object3D): THREE.Vector3 {
  duck.updateMatrix();
  const points: THREE.Vector3[] = [];
  for (const part of duck.children) {
    if (!(part instanceof THREE.Mesh)) continue;
    const position = part.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i += 3) points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(duck.matrix));
  }
  const [low, high] = [Math.min(...points.map(({ y }) => y)), Math.max(...points.map(({ y }) => y))];
  const at = (share: number) => low + (high - low) * share;
  return new THREE.Box3().setFromPoints(points.filter(({ y }) => y > at(0.84))).getCenter(new THREE.Vector3()).setY(at(0.74));
}

/**
 * The same mask on her, as large as it is on you, which is a good deal too large. `duck` is what `place` made.
 * It is a copy that shares its shapes with the first, and goes into whatever she stands in.
 */
export function wearOnDuck(duck: THREE.Object3D, mask: THREE.Object3D, size: number): THREE.Object3D {
  const middle = headOf(duck);
  const hers = mask.clone();
  hers.scale.setScalar(size);
  hers.rotation.set(0, 0, 0);
  hers.position.set(middle.x, middle.y - HEAD.y * size, middle.z);
  hers.userData = { at: hers.position.clone() };
  hers.visible = true;
  return hers;
}
