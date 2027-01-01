import * as THREE from "three";
import { ForTheEye } from "../world/chosen-pieces.ts";

/** Seconds between two looks: it is a lot of work. */
const EVERY = 0.25;
/** Metres before the middle of a thing within which whatever stands there is taken for a part of it. */
const PART_OF_IT = 1;

/** Glass, light and dust hide nothing. */
const hides = (object: THREE.Object3D): object is THREE.Mesh => object instanceof THREE.Mesh && ![object.material].flat().every((material: THREE.Material) => material.transparent || material instanceof THREE.ShaderMaterial);

/** Whether anything stands between somebody's eyes and a thing. All of it is asked where things were made, before the line is bent. */
export class PlainSight {
  private readonly scene: THREE.Object3D;
  private readonly hidesNothing: ReadonlySet<THREE.Object3D>;
  private readonly ray = new THREE.Raycaster();
  private last = { at: new THREE.Vector3(Infinity), isSeen: false, age: Infinity };

  constructor(scene: THREE.Object3D, hidesNothing: readonly THREE.Object3D[]) {
    [this.scene, this.hidesNothing] = [scene, new Set(hidesNothing)];
  }
  update(dt: number): void {
    this.last.age += dt;
  }
  /** One look at its middle and one at its top: one of them has to arrive. A point has only the one. */
  sees(eye: THREE.Vector3, at: THREE.Vector3, radius: number): boolean {
    if (this.last.age < EVERY && this.last.at.equals(at)) return this.last.isSeen;
    const isSeen = (radius > 0 ? [0, radius * 0.8] : [0]).some((up) => this.arrives(eye, at.clone().setY(at.y + up)));
    this.last = { at: at.clone(), isSeen, age: 0 };
    return isSeen;
  }
  private arrives(eye: THREE.Vector3, at: THREE.Vector3): boolean {
    const { ray } = this;
    const to = at.clone().sub(eye);
    ray.far = to.length() - PART_OF_IT;
    ray.set(eye, to.normalize());
    return ray.far <= 0 || !this.isHit(this.scene);
  }
  private isHit(object: THREE.Object3D): boolean {
    if (!(object instanceof ForTheEye ? object.isThere : object.visible) || this.hidesNothing.has(object)) return false;
    if (hides(object) && this.hits(object)) return true;
    return object.children.some((child) => this.isHit(child));
  }
  private hits(mesh: THREE.Mesh): boolean {
    if (!(mesh instanceof THREE.InstancedMesh)) return this.ray.intersectObject(mesh, false).length > 0;
    // Three works out how far a crowd reaches once and for all, and these move. Whoever draws them has their own use for it.
    const { boundingSphere } = mesh;
    mesh.computeBoundingSphere();
    const isHit = this.ray.intersectObject(mesh, false).length > 0;
    mesh.boundingSphere = boundingSphere;
    return isHit;
  }
}
