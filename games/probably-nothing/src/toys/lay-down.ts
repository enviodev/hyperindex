import * as THREE from "three";

/** As it was made, and on its lowest point: a mask is made as high as the eyes that look through it. */
export function layDown(toy: THREE.Object3D, spot: THREE.Object3D): void {
  toy.removeFromParent();
  toy.position.setScalar(0);
  toy.quaternion.identity();
  toy.scale.setScalar(1);
  toy.position.y = -new THREE.Box3().setFromObject(toy).min.y;
  spot.add(toy);
}
