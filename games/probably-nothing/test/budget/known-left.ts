/**
 * Materials that nobody tells to go when their ride is over. They take no room on the graphics card, whose shapes and pictures all go: three keeps
 * a line about each, and that the shader is still wanted. Those without a word beside them are copies that movingMaterial makes in
 * src/engine/raytrace-surface.ts for a material that somebody else disposes of. The files that make them belong to others. The list may only get shorter.
 */
export const KNOWN_LEFT: readonly string[] = [
  "MeshBasicMaterial of armShadow",
  "MeshBasicMaterial of behind", // the wall behind the mirror, src/toys/mirror-models.ts
  "MeshBasicMaterial of dressing-up board", // the bulbs of the mirror, src/toys/mirror-models.ts
  "MeshBasicMaterial of without a name (CircleGeometry, 30 points)",
  "MeshStandardMaterial of gold frame",
  "MeshStandardMaterial of without a name (BufferGeometry, 12 points)",
  "MeshStandardMaterial of without a name (BufferGeometry, 18 points)",
  "MeshStandardMaterial of without a name (BufferGeometry, 4986 points)", // the toasted buns that are wheels, src/world/wagon.ts
  "MeshStandardMaterial of without a name (BufferGeometry, 6 points)",
  "MeshStandardMaterial of without a name (BufferGeometry, 96 points)",
  "MeshStandardMaterial of without a name (PlaneGeometry, 4 points)",
];
