import * as THREE from "three";

/** What a graphics card has to do for one picture of something, wherever the eye is: nothing is left out because it is out of sight. */
export interface Costs {
  draws: number;
  triangles: number;
  /** How many of the draws are done once more for a shadow. */
  casters: number;
  /** Triangles of the shadow of the torch, and of that of the sun. */
  torchTriangles: number;
  sunTriangles: number;
  /** Those that shaders have to reckon with, on or not. */
  lights: number;
  /** One name for each shader that has to be there. */
  programs: Set<string>;
  textures: Set<THREE.Texture>;
  geometries: Set<THREE.BufferGeometry>;
  geometryBytes: number;
}
/** One mesh, or many that are drawn at once. */
export interface Part {
  mesh: Drawn;
  /** Of one of them. */
  triangles: number;
  many: number;
  draws: number;
}
type Drawn = THREE.Mesh | THREE.Points | THREE.Line;

const isDrawn = (node: THREE.Object3D): node is Drawn => node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Line;
export const materialsOf = ({ material }: Drawn): THREE.Material[] => [material].flat() as THREE.Material[];
function trianglesOf({ geometry: { index, attributes, drawRange } }: Drawn): number {
  const all = index?.count ?? attributes["position"]?.count ?? 0;
  return Math.max(0, Math.min(all, drawRange.start + drawRange.count) - drawRange.start) / 3;
}
/** Everything that is drawn under something, whether or not it is in the picture. */
export function* partsOf(root: THREE.Object3D): Generator<Part> {
  if (!root.visible) return;
  if (isDrawn(root)) {
    const many = root instanceof THREE.InstancedMesh ? root.count : 1, draws = materialsOf(root).filter(({ visible }) => visible).length;
    if (many > 0 && draws > 0) yield { mesh: root, triangles: root instanceof THREE.Mesh ? trianglesOf(root) : 0, many, draws };
  }
  for (const child of root.children) yield* partsOf(child);
}

/** Whoever draws many at once draws fewer of them for a shadow, and asks which one it is for by its camera. */
const TORCH = new THREE.PerspectiveCamera(), SUN = new THREE.OrthographicCamera();
function shadowOf(mesh: Drawn, light: THREE.Camera): number {
  const nobody = null as unknown as THREE.WebGLRenderer, depth = null as unknown as THREE.Material, itself = mesh as unknown as THREE.Scene;
  mesh.onBeforeShadow(nobody, itself, SUN, light, mesh.geometry, depth, null as unknown as THREE.Group);
  const triangles = trianglesOf(mesh) * (mesh instanceof THREE.InstancedMesh ? mesh.count : 1);
  mesh.onAfterShadow(nobody, itself, SUN, light, mesh.geometry, depth, null as unknown as THREE.Group);
  return triangles;
}

/** What makes a shader another one, as far as this game has it: three asks for more, which is the same everywhere here. */
function programOf(mesh: Drawn, material: THREE.Material): string {
  const { type, defines, vertexColors, alphaTest, side, transparent, alphaToCoverage } = material as THREE.MeshStandardMaterial;
  const { vertexShader = "", fragmentShader = "" } = material as Partial<THREE.ShaderMaterial>;
  const maps = Object.entries(material).flatMap(([name, value]) => (value instanceof THREE.Texture ? [name] : [])).sort();
  const many = mesh instanceof THREE.InstancedMesh ? [mesh.instanceColor ? "many in colours" : "many"] : [];
  const flags = Object.entries({ vertexColors, isCut: alphaTest > 0, isDouble: side === THREE.DoubleSide, isFlipped: side === THREE.BackSide, transparent, alphaToCoverage, takesShadow: mesh.receiveShadow }).flatMap(([name, isOn]) => (isOn ? [name] : []));
  return [type, vertexShader, fragmentShader, JSON.stringify(defines ?? {}), material.customProgramCacheKey(), ...maps, ...many, ...flags].join("|");
}
export function* texturesOf(material: THREE.Material): Generator<THREE.Texture> {
  const { uniforms = {} } = material as Partial<THREE.ShaderMaterial>;
  for (const value of [...Object.values(material), ...Object.values(uniforms).map((uniform) => uniform.value as unknown)]) if (value instanceof THREE.Texture) yield value;
}
/** Numbers that a graphics card keeps for a shape, once however often it is there. */
function* arraysOf(mesh: Drawn): Generator<ArrayLike<number> & { byteLength: number }> {
  const { index, attributes } = mesh.geometry, own = mesh instanceof THREE.InstancedMesh ? [mesh.instanceMatrix, mesh.instanceColor] : [];
  for (const attribute of [index, ...Object.values(attributes), ...own]) if (attribute) yield (attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array) as ArrayLike<number> & { byteLength: number };
}

export function countCosts(root: THREE.Object3D): Costs {
  const costs: Costs = { draws: 0, triangles: 0, casters: 0, torchTriangles: 0, sunTriangles: 0, lights: 0, programs: new Set(), textures: new Set(), geometries: new Set(), geometryBytes: 0 };
  const arrays = new Set<{ byteLength: number }>();
  root.traverseVisible((node) => void (costs.lights += Number(node instanceof THREE.Light)));
  for (const { mesh, triangles, many, draws } of partsOf(root)) {
    costs.draws += draws;
    costs.triangles += triangles * many;
    if (mesh.castShadow && mesh instanceof THREE.Mesh) {
      costs.casters += draws;
      costs.torchTriangles += shadowOf(mesh, TORCH);
      costs.sunTriangles += shadowOf(mesh, SUN);
    }
    for (const material of materialsOf(mesh)) {
      costs.programs.add(programOf(mesh, material));
      for (const texture of texturesOf(material)) costs.textures.add(texture);
    }
    costs.geometries.add(mesh.geometry);
    for (const array of arraysOf(mesh)) arrays.add(array);
  }
  // What is there only for shadows has none of itself between two of them.
  root.traverseVisible((node) => {
    if (!(node instanceof THREE.InstancedMesh && node.count === 0 && node.castShadow)) return;
    const [torch, sun] = [shadowOf(node, TORCH), shadowOf(node, SUN)];
    costs.casters += Number(torch + sun > 0);
    costs.torchTriangles += torch;
    costs.sunTriangles += sun;
  });
  for (const { byteLength } of arrays) costs.geometryBytes += byteLength;
  return costs;
}
