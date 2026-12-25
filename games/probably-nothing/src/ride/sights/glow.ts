import * as THREE from "three";
import { litByHalls } from "../../world/hall-light.ts";

/** A pane or a bulb that shines by itself. Its material is its own. */
export type Glow = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
const GLOWS = "glows";
export function glowing(geometry: THREE.BufferGeometry, color: string): Glow {
  const material = new THREE.MeshStandardMaterial({ color, emissive: color, roughness: 0.6 });
  litByHalls(material);
  material.userData[GLOWS] = true;
  return new THREE.Mesh(geometry, material);
}
/** 0 is out, and 1 is a lamp in the evening. */
export const shine = ({ material }: Glow, level: number): void => void (material.emissiveIntensity = level);
export function scrapGlows(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh && !Array.isArray(node.material) && node.material.userData[GLOWS]) node.material.dispose();
  });
}
