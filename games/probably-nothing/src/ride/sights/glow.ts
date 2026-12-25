import * as THREE from "three";
import { litByHalls } from "../../world/hall-light.ts";

const OWN = "belongsToAScene";
/** A pane or a bulb that shines by itself, as bright as it is told to. */
export class Glow {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  constructor(geometry: THREE.BufferGeometry, color: string) {
    const material = new THREE.MeshStandardMaterial({ color, emissive: color, roughness: 0.6 });
    litByHalls(material);
    material.userData[OWN] = true;
    this.mesh = new THREE.Mesh(geometry, material);
  }
}
/** 0 is out, and 1 is a lamp in the evening. */
export const shine = (mesh: Glow["mesh"], level: number): void => void (mesh.material.emissiveIntensity = level);
/** What scenes make for themselves alone goes with them. */
export const hallsLight = {
  scrap(root: THREE.Object3D): void {
    root.traverse((node) => {
      if (node instanceof THREE.Mesh && !Array.isArray(node.material) && node.material.userData[OWN]) node.material.dispose();
    });
  },
};
