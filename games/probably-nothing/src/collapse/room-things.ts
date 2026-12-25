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
    const box = new THREE.Box3().setFromObject(object);
    return [{ object, box, middle: box.getCenter(new THREE.Vector3()) }];
  });
}
