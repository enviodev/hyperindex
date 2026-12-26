import * as THREE from "three";

export interface RoomThing {
  object: THREE.Object3D;
  box: THREE.Box3;
  middle: THREE.Vector3;
}
const isLit = (node: THREE.Object3D): boolean => node instanceof THREE.Mesh && !(node instanceof THREE.InstancedMesh) && node.material instanceof THREE.MeshStandardMaterial;

/** What somebody could pick up in the room, where it stands now. Its walls, its light and the dust in the air are none of that, and nor is whatever is in `except`. */
export function thingsIn(scene: THREE.Scene, except: readonly THREE.Object3D[]): RoomThing[] {
  const stays = new Set(except);
  scene.updateMatrixWorld();
  return scene.children.flatMap((object) => {
    if (!object.visible || stays.has(object)) return [];
    let hasShape = false;
    object.traverseVisible((node) => void (hasShape ||= isLit(node)));
    if (!hasShape) return [];
    // A leaf that has been torn off a calendar is still down there, out of sight, and would make it as tall as the wall.
    const box = new THREE.Box3();
    object.traverseVisible((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const shape = node instanceof THREE.InstancedMesh || node instanceof THREE.SkinnedMesh ? node : node.geometry;
      shape.computeBoundingBox();
      box.union(shape.boundingBox!.clone().applyMatrix4(node.matrixWorld));
    });
    return [{ object, box, middle: box.getCenter(new THREE.Vector3()) }];
  });
}
