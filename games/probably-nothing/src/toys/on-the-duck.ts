import * as THREE from "three";
import { HEAD } from "./masks/mask-bench.ts";
import { MASK_EYES } from "./toy-model.ts";

/** Of how high she is: the middle of her head, her eyes, and how wide it is. */
const HER_HEAD = { up: 0.8, eyes: 0.82, forward: 0.1, width: 0.5 };
/** So much wider than her head is one that is as wide as yours. */
const LARGER = 1.3;
/** How far out the thinnest masks are where a mouth would be, on your head. */
const FLAT_FRONT = 0.083;

/** Where she stands, how high she is, and how far her beak is out in front, in her own space, in which she looks along +z. */
function stature(duck: THREE.Object3D): { foot: number; tall: number; beak: number } {
  duck.updateWorldMatrix(true, true);
  const toHers = duck.matrixWorld.clone().invert();
  const points: THREE.Vector3[] = [];
  duck.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const position = part.geometry.getAttribute("position");
    const place = toHers.clone().multiply(part.matrixWorld);
    for (let i = 0; i < position.count; i += 3) points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(place));
  });
  const { min, max } = new THREE.Box3().setFromPoints(points);
  const tall = max.y - min.y;
  const beak = points.reduce((most, { y, z }) => (y > min.y + tall * 0.6 ? Math.max(most, z) : most), 0);
  return { foot: min.y, tall, beak };
}

/**
 * The same mask on her, over her face, with the rest of the duck to be seen. Add it to `duck`, and it goes where she goes.
 * It is a copy that shares its shapes with the first. Glasses sit on the beak,
 * and anything else is over it: a beak that sticks out of a ghost is a mouth.
 */
export function wearOnDuck(duck: THREE.Object3D, mask: THREE.Object3D, isGlasses: boolean): THREE.Object3D {
  const { foot, tall, beak } = stature(duck);
  const size = ((tall * HER_HEAD.width) / (HEAD.radius * 2)) * LARGER;
  const hers = mask.clone();
  hers.scale.setScalar(size);
  hers.rotation.set(0, 0, 0);
  const back = isGlasses ? tall * HER_HEAD.forward - HEAD.radius * size * (1 - 1 / LARGER) : beak - FLAT_FRONT * size;
  hers.position.set(0, foot + (isGlasses ? tall * HER_HEAD.eyes - MASK_EYES.y * size : tall * HER_HEAD.up - HEAD.y * size), back);
  hers.userData = { at: hers.position.clone() };
  hers.visible = true;
  return hers;
}
