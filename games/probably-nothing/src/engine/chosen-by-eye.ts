import * as THREE from "three";

/** Something that has only what an eye sees drawn. Three asks it right before each picture, with the camera of that picture, and before anything for a shadow is drawn. */
export abstract class ChosenByEye extends THREE.LOD {
  abstract override update(camera: THREE.Camera): void;
  /** All of it, wherever the eye is, for whoever gets everything ready for the graphics card. */
  abstract showAll(): void;
}
