import * as THREE from "three";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { download } from "../engine/download.ts";
import { litByHalls } from "./hall-light.ts";

export type ModelId =
  | "bananas" | "baseball_01" | "bronze_whale_statue" | "carved_wooden_elephant"
  | "concrete_cat_statue" | "croissant" | "desk_lamp_arm_01" | "hamburger_buns"
  | "horse_statue_01" | "lemon" | "painted_wooden_stool" | "pastic_torch_6v" | "rubber_boots" | "rubber_duck_toy"
  | "standing_chalkboard_01" | "street_rat" | "sweet_potato" | "throw_pillows_01";

/** One drawable piece of a model. */
export interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
}
/** A model, standing on the ground with its middle at the origin. Metres. */
export interface Model {
  parts: Part[];
  size: THREE.Vector3;
}

/** Only for whoever has a model to load: the wooden machine on a page by itself has none. */
async function gltfLoader(): Promise<GLTFLoader> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import("three/addons/loaders/GLTFLoader.js"), import("../engine/meshopt-decoder.js")]);
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}
const models = new Map<string, Promise<Model>>();
/** Tells the loading screen how it's going. */
export const loading = { wanted: 0, done: 0 };

function once<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let entry = cache.get(key);
  if (!entry) {
    loading.wanted++;
    entry = load().finally(() => loading.done++);
    cache.set(key, entry);
    // The line may be back the next time that somebody asks.
    entry.catch(() => cache.delete(key));
  }
  return entry;
}

/** `only` picks some of the meshes, for models that are a set of things. */
export function loadModel(id: ModelId, only?: (material: string) => boolean): Promise<Model> {
  return once(models, only ? `${id}?${only}` : id, async () => {
    const [loader, file] = await Promise.all([gltfLoader(), download(`./assets/models/${id}.glb`)]);
    if (!file.ok) throw new Error(`The model ${id} isn't there (${file.status}).`);
    const { scene } = await loader.parseAsync(await file.arrayBuffer(), "");
    scene.updateMatrixWorld(true);
    const parts: Part[] = [];
    const box = new THREE.Box3();
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      if (only && !only((node.material as THREE.Material).name)) return;
      const geometry = dequantised(node.geometry).applyMatrix4(node.matrixWorld);
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
      const material = node.material as THREE.MeshStandardMaterial;
      redraw(material);
      parts.push({ geometry, material });
    });
    const middle = box.getCenter(new THREE.Vector3());
    for (const { geometry } of parts) geometry.translate(-middle.x, -box.min.y, -middle.z);
    const size = box.getSize(new THREE.Vector3());
    // Loaded here, because what it is made with needs this file.
    if (id === "rubber_duck_toy") parts.push(await (await import("./face.ts")).duckFace(size.y));
    return { parts, size };
  });
}

/** Real things that stand among the drawings are drawn too: their own colours, in fewer shades, and no scratches. */
function redraw(material: THREE.MeshStandardMaterial): void {
  Object.assign(material, { normalMap: null, roughnessMap: null, metalnessMap: null, aoMap: null, metalness: 0, roughness: 0.75, envMapIntensity: 0.5 });
  if (material.map) material.map.anisotropy = 4;
  litByHalls(material);
  const lightByHalls = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    lightByHalls.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `
      #ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D(map, vMapUv, 2.0);
        float shade = max(dot(sampledDiffuseColor.rgb, vec3(0.3, 0.59, 0.11)), 0.001);
        float steps = log2(shade) * 1.6, rung = floor(steps);
        float drawnShade = exp2((rung + smoothstep(0.35, 0.65, steps - rung)) / 1.6);
        vec3 pure = mix(vec3(shade), sampledDiffuseColor.rgb, 1.3);
        diffuseColor *= vec4(max(pure, 0.0) * drawnShade / shade * 1.12, sampledDiffuseColor.a);
      #endif`);
  };
  material.customProgramCacheKey = () => "lit-by-halls|redrawn";
}

/** Meshopt packs positions into small integers, which a matrix can't be applied to. */
function dequantised(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  if (source.index) geometry.setIndex(source.index);
  for (const name of ["position", "normal", "uv", "tangent"]) {
    const from = source.getAttribute(name);
    if (!from) continue;
    const to = new Float32Array(from.count * from.itemSize);
    for (let i = 0; i < from.count; i++) for (let j = 0; j < from.itemSize; j++) to[i * from.itemSize + j] = from.getComponent(i, j);
    geometry.setAttribute(name, new THREE.BufferAttribute(to, from.itemSize));
  }
  return geometry;
}

/** Puts one of a model in the world. */
export async function place(id: ModelId, options: { scale?: number; height?: number; only?: (material: string) => boolean } = {}): Promise<THREE.Group> {
  const model = await loadModel(id, options.only);
  const group = new THREE.Group();
  for (const { geometry, material } of model.parts) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.scale.setScalar(options.height ? options.height / model.size.y : (options.scale ?? 1));
  return group;
}

const SMALLEST = 16;
const WHITE = new THREE.Color("#fff");
/**
 * Many of one model, each in its own colour if it has one. It makes room for more by itself.
 * `extra` is how many numbers each one hands its shader, as the attribute `aExtra`. If none, any are ignored.
 */
export class Crowd {
  readonly group = new THREE.Group();
  readonly meshes: THREE.InstancedMesh[];
  private limit: number;
  private readonly extra: number;
  count = 0;
  /** Those that were added first, whose shadow in the player's lamp can be seen. */
  private inLamplight = Infinity;
  /** The same for its shadow in the sun. */
  private inSunlight = Infinity;
  constructor(model: Pick<Model, "parts">, limit: number, shadows: boolean | "lamp" = true, extra = 0) {
    this.limit = Math.max(SMALLEST, limit);
    this.extra = extra;
    this.meshes = model.parts.map(({ geometry, material }) => {
      // A geometry holds the extra numbers of whoever draws it, so nobody can share one.
      const mesh = new THREE.InstancedMesh(extra ? geometry.clone() : geometry, material, this.limit);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.limit * 3).fill(1), 3);
      if (extra) mesh.geometry.setAttribute("aExtra", new THREE.InstancedBufferAttribute(new Float32Array(this.limit * extra), extra));
      mesh.count = 0;
      mesh.castShadow = mesh.receiveShadow = shadows !== false;
      mesh.frustumCulled = false;
      mesh.onBeforeShadow = (_renderer, _object, _camera, light) => {
        mesh.count = light instanceof THREE.PerspectiveCamera ? Math.min(this.count, this.inLamplight) : shadows === "lamp" ? 0 : Math.min(this.count, this.inSunlight);
      };
      mesh.onAfterShadow = () => void (mesh.count = this.count);
      this.group.add(mesh);
      return mesh;
    });
  }
  begin(): void {
    this.count = 0;
    this.inLamplight = this.inSunlight = Infinity;
  }
  /** Whatever is added from here on is too far away for the lamp to give it a shadow. */
  endOfLamplight(): void {
    this.inLamplight = this.count;
  }
  /** And for the sun. */
  endOfSunlight(): void {
    this.inSunlight = this.count;
  }
  add(matrix: THREE.Matrix4, color = WHITE, extra?: ArrayLike<number>): void {
    if (this.count >= this.limit) this.grow();
    for (const mesh of this.meshes) {
      mesh.setMatrixAt(this.count, matrix);
      mesh.setColorAt(this.count, color);
      if (extra && this.extra) (mesh.geometry.getAttribute("aExtra") as THREE.InstancedBufferAttribute).set(extra, this.count * this.extra);
    }
    this.count++;
  }
  end(): void {
    for (const mesh of this.meshes) {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
      if (this.extra) mesh.geometry.getAttribute("aExtra").needsUpdate = true;
    }
  }
  private grow(): void {
    this.limit *= 2;
    const larger = (from: THREE.BufferAttribute) => {
      const array = new Float32Array(this.limit * from.itemSize);
      array.set(from.array);
      return new THREE.InstancedBufferAttribute(array, from.itemSize);
    };
    for (const mesh of this.meshes) {
      mesh.instanceMatrix = larger(mesh.instanceMatrix);
      mesh.instanceColor = larger(mesh.instanceColor!);
      if (this.extra) mesh.geometry.setAttribute("aExtra", larger(mesh.geometry.getAttribute("aExtra") as THREE.BufferAttribute));
    }
  }
  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.dispose();
      if (this.extra) mesh.geometry.dispose();
    }
  }
}
