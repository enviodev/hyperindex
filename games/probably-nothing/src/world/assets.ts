import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { litByHalls } from "./hall-light.ts";

export type ModelId =
  | "portable_searchlight" | "vintage_radio_transceiver" | "Television_01"
  | "hanging_industrial_lamp" | "steel_frame_shelves_01" | "worn_metal_rack" | "cardboard_box_01" | "wooden_crate_01"
  | "old_military_crate" | "vintage_wooden_drawer_01" | "power_box_01" | "modular_industrial_pipes_01" | "exterior_aircon_unit" | "portable_generator"
  | "book_encyclopedia_set_01" | "concrete_cat_statue" | "bronze_whale_statue" | "fancy_picture_frame_02" | "sweet_potato" | "lemon" | "croissant"
  | "bananas" | "hamburger_buns" | "CashRegister_01" | "vintage_suitcase" | "mantel_clock_01" | "classic_laptop" | "garden_gnome" | "rubber_duck_toy"
  | "street_rat" | "WetFloorSign_01" | "metal_toolbox"
  | "metal_office_desk" | "desk_lamp_arm_01" | "barrel_stove" | "korean_public_payphone_01" | "standing_chalkboard_01" | "wall_clock" | "GreenChair_01"
  | "rubber_boots" | "binder_notebook"
  | "pastic_torch_6v" | "stationery_supplies" | "alarm_clock_01" | "modern_ceiling_lamp_01" | "lightbulb_01" | "baseball_01" | "plastic_crate_03"
  | "carved_wooden_elephant" | "horse_statue_01" | "chess_set" | "tea_set_01" | "wicker_basket_01" | "gamepad" | "Ukulele_01" | "cassette_player"
  | "vintage_day_bed" | "throw_pillows_01" | "painted_wooden_nightstand" | "painted_wooden_stool" | "wooden_display_shelves_01";
export type SurfaceId = "dark_rock_02" | "concrete_wall_006" | "factory_brick" | "gravel_floor_02" | "weathered_planks" | "rusty_metal_04" | "green_metal_rust" | "snow_02" | "wooden_planks"
  | "PaintedWood008A" | "plywood" | "laminate_floor_02" | "Cardboard004" | "Fabric048" | "Fabric085" | "Fabric034" | "Carpet016" | "Paper003" | "fabric_pattern_07"
  | "curly_teddy_natural" | "curly_teddy_checkered" | "velour_velvet" | "Fabric077" | "Fabric080";
export type SkyId = "qwantani_moonrise_puresky" | "snowy_hillside";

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

const gltf = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const textures = new THREE.TextureLoader();
const models = new Map<string, Promise<Model>>();
const surfaces = new Map<string, Promise<THREE.MeshStandardMaterial>>();
const skies = new Map<string, Promise<THREE.DataTexture>>();
/** Tells the loading screen how it's going. */
export const loading = { wanted: 0, done: 0 };

function once<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let entry = cache.get(key);
  if (!entry) {
    loading.wanted++;
    entry = load().finally(() => loading.done++);
    cache.set(key, entry);
  }
  return entry;
}

/** `only` picks some of the meshes, for models that are a set of things. */
export function loadModel(id: ModelId, only?: (material: string) => boolean): Promise<Model> {
  return once(models, only ? `${id}?${only}` : id, async () => {
    const { scene } = await gltf.loadAsync(`./assets/models/${id}.glb`);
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
      material.envMapIntensity = 0.5;
      for (const map of [material.map, material.normalMap, material.roughnessMap]) if (map) map.anisotropy = 4;
      litByHalls(material);
      parts.push({ geometry, material });
    });
    const middle = box.getCenter(new THREE.Vector3());
    for (const { geometry } of parts) geometry.translate(-middle.x, -box.min.y, -middle.z);
    return { parts, size: box.getSize(new THREE.Vector3()) };
  });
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
  constructor(model: Pick<Model, "parts">, limit: number, shadows = true, extra = 0) {
    this.limit = Math.max(SMALLEST, limit);
    this.extra = extra;
    this.meshes = model.parts.map(({ geometry, material }) => {
      // A geometry holds the extra numbers of whoever draws it, so nobody can share one.
      const mesh = new THREE.InstancedMesh(extra ? geometry.clone() : geometry, material, this.limit);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.limit * 3).fill(1), 3);
      if (extra) mesh.geometry.setAttribute("aExtra", new THREE.InstancedBufferAttribute(new Float32Array(this.limit * extra), extra));
      mesh.count = 0;
      mesh.castShadow = mesh.receiveShadow = shadows;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    });
  }
  begin(): void {
    this.count = 0;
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

export interface SurfaceMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  arm: THREE.Texture;
}
const surfaceMaps = new Map<string, Promise<SurfaceMaps>>();
export function loadSurfaceMaps(id: SurfaceId): Promise<SurfaceMaps> {
  return once(surfaceMaps, id, async () => {
    const [map, normalMap, arm] = await Promise.all(["color", "normal", "arm"].map((name) => textures.loadAsync(`./assets/surfaces/${id}-${name}.webp`)));
    for (const texture of [map!, normalMap!, arm!]) {
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = 8;
    }
    map!.colorSpace = THREE.SRGBColorSpace;
    return { map: map!, normalMap: normalMap!, arm: arm! };
  });
}
/** A tiling surface. One repeat of it is a metre of UV, so geometry decides the scale. */
export function loadSurface(id: SurfaceId): Promise<THREE.MeshStandardMaterial> {
  return once(surfaces, id, async () => {
    const { map, normalMap, arm } = await loadSurfaceMaps(id);
    const material = new THREE.MeshStandardMaterial({ map, normalMap, roughnessMap: arm, metalnessMap: arm, aoMap: arm, metalness: 1, envMapIntensity: 0.5 });
    litByHalls(material);
    return material;
  });
}

export function loadSky(id: SkyId): Promise<THREE.DataTexture> {
  return once(skies, id, async () => {
    const texture = await new HDRLoader().loadAsync(`./assets/skies/${id}.hdr`);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    return texture;
  });
}
