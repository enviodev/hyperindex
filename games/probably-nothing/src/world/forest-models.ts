import * as THREE from "three";
import type { Quality } from "../engine/gfx.ts";
import { clamp, lerp } from "../engine/math.ts";
import { type Moment, VIEWS } from "./daylight-hours.ts";
import { type Garden, type Growth, type Hole, ENDLESS, plantAround, type Planted, type Site, type Things, trianglesOf } from "./forest-plants.ts";
import { CELLS, PICTURE_SIZE } from "./forest-pictures.ts";
import { line, LINE_GLSL, lineUniforms } from "./line.ts";

/** What a quality shows: how many holes have plants, how many of the nearest have all of them, and the most triangles. */
interface Tier {
  holes: number;
  near: number;
  triangles: number;
}
const TIERS: Record<Quality, Tier> = {
  low: { holes: 5, near: 2, triangles: 8000 },
  medium: { holes: 8, near: 4, triangles: 13000 },
  high: { holes: 9, near: 5, triangles: 15000 },
};
/** Metres of line that are planted, behind the cart and ahead of it, and up to where a hole has its small things. */
const BEHIND = 4;
const AHEAD = 45;
const CLOSE = 17;

/** Swings of the wind, one for all of them. Bushes far apart are a little behind each other. */
const WIND = /* glsl */ `
uniform float uTime;
vec3 blown(vec3 at, vec4 traits) {
  float gust = 0.6 + 0.4 * sin(uTime * 0.21 + at.z * 0.12), late = traits.y * 6.28;
  vec2 swing = vec2(sin(uTime * 0.62 + at.z * 0.35 + late * 0.35), sin(uTime * 0.83 + at.x * 0.5 + late));
  return at + vec3(swing.x * 0.035, swing.y * 0.012, swing.y * 0.028) * gust * traits.x;
}
`;
const VERTEX = /* glsl */ `
${LINE_GLSL}${WIND}
attribute vec4 traits;
varying vec3 vWorld, vFacing;
varying vec2 vPlace;
varying vec4 vTraits;
void main() {
  vec3 onLine = blown(position, traits);
  vWorld = bendPoint(onLine);
  vFacing = bendDirection(normal, onLine.z);
  vPlace = uv;
  vTraits = traits;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
/** Small versions of a leaf are thinner than it is, so they get a little back for every step (Golus, "Anti-aliased alpha test"). Its edge is as soft as a pixel is wide, for the samples of the picture to share out. */
const CUT_OUT = /* glsl */ `
float cutOut(sampler2D picture, vec2 place, float alpha) {
  vec2 size = vec2(textureSize(picture, 0)), across = dFdx(place * size), down = dFdy(place * size);
  alpha *= 1.0 + 0.25 * max(0.0, 0.5 * log2(max(dot(across, across), dot(down, down))));
  return clamp((alpha - 0.5) / max(fwidth(alpha), 0.0001) + 0.5, 0.0, 1.0);
}
`;
const SHADOW_VERTEX = VERTEX.replace(/\}\s*$/, `
  #ifdef SOLID
    if (traits.y == ${ENDLESS.toFixed(1)}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  #endif
}`);
/**
 * Lit as on the sunny afternoon that the pictures behind it were taken on, and then put into this hour in the way of
 * daylight-shaders.ts, so that both go through a day together. It writes neither paint nor a surface: ink, steps of
 * light and what is laid over the drawings afterwards all leave it alone.
 */
const FRAGMENT = /* glsl */ `
${CUT_OUT}
const vec4 CELL = vec4(${CELLS.solids.thicket.map((pixels, i) => (i < 2 ? pixels + 4 : pixels - 8) / PICTURE_SIZE).join()});
varying vec3 vWorld, vFacing;
varying vec2 vPlace;
varying vec4 vTraits;
uniform sampler2D uPicture;
uniform vec3 uSunWay, uGain, uTint, uAir;
uniform float uContrast, uColor, uSun;
uniform highp sampler2DShadow uSunShadow;
uniform mat4 uSunMatrix;
uniform float uHasSunShadow;
#ifdef SOLID
uniform sampler2D uSurface;
#endif
/** Metres. A leaf that is a part of a flat branch would be in the shade of the branch. */
#ifdef SOLID
const float OFF_ITSELF = 0.04;
#else
const float OFF_ITSELF = 0.25;
#endif
float lattice(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  #define KNOT(x, y) fract(sin(dot(i + vec2(x, y), vec2(127.1, 311.7))) * 43758.5453)
  return mix(mix(KNOT(0, 0), KNOT(1, 0), f.x), mix(KNOT(0, 1), KNOT(1, 1), f.x), f.y);
}
/** What the crowns of the trees above leave of the sun. */
float throughCrowns(vec3 at) {
  vec3 aside = normalize(cross(uSunWay, vec3(0.0, 1.0, 0.0)));
  vec2 seen = vec2(dot(at, aside), dot(at, cross(aside, uSunWay)));
  return smoothstep(0.38, 0.55, lattice(seen * 1.7) * 0.6 + lattice(seen * 4.6 + 7.0) * 0.4);
}
float unshaded(vec3 at) {
  if (uHasSunShadow < 0.5) return 1.0;
  vec3 place = (uSunMatrix * vec4(at, 1.0)).xyz;
  if (any(greaterThan(abs(place - 0.5), vec3(0.49)))) return 1.0;
  vec2 texel = 1.0 / vec2(textureSize(uSunShadow, 0));
  float sum = 0.0;
  for (int i = 0; i < 4; i++) sum += texture(uSunShadow, vec3(place.xy + vec2(i < 2 ? -0.75 : 0.75, (i & 1) == 0 ? -0.75 : 0.75) * texel, place.z - 0.0012));
  return sum * 0.25;
}
vec3 atThisHour(vec3 seen) {
  float light = dot(seen, vec3(0.2126, 0.7152, 0.0722));
  return pow(max(mix(vec3(light), seen, uColor), 0.0) / 0.18, vec3(uContrast)) * 0.18 * uGain * uTint;
}
void main() {
  vec2 place = vPlace, rightward = dFdx(vPlace), upward = dFdy(vPlace);
  #ifdef SOLID
    if (vTraits.y > 0.5) {
      // Every other one is a mirror image. It is behind what one looks at, so it is less sharp.
      place = CELL.xy + abs(mod(vPlace, 2.0) - 1.0) * CELL.zw;
      rightward *= CELL.zw * 2.2;
      upward *= CELL.zw * 2.2;
    }
  #endif
  vec4 paint = textureGrad(uPicture, place, rightward, upward);
  vec3 toEye = normalize(cameraPosition - vWorld), facing = normalize(vFacing);
  float open = vTraits.z, coverage = 1.0;
  #ifdef SOLID
    vec3 bumps = textureGrad(uSurface, place, rightward, upward).xyz * 2.0 - 1.0;
    vec3 east = dFdx(vWorld), north = dFdy(vWorld);
    vec2 eastward = dFdx(vPlace), northward = dFdy(vPlace);
    vec3 first = cross(north, facing), second = cross(facing, east);
    // Up in the picture is down in its numbers.
    vec3 right = first * eastward.x + second * northward.x, down = first * eastward.y + second * northward.y;
    float most = max(dot(right, right), dot(down, down));
    if (most > 0.0) facing = normalize(facing * bumps.z + (right * bumps.x - down * bumps.y) * inversesqrt(most) * 1.3);
    float bright = dot(paint.rgb, vec3(0.3, 0.6, 0.1));
    float moss = smoothstep(0.25, 0.75, vTraits.w * 1.15 + (lattice(vWorld.zy * 3.1 + vWorld.x) - 0.5) * 0.7 + facing.y * 0.25 - 0.12);
    float glow = vTraits.y > 0.5 ? vTraits.w : 0.0;
    if (vTraits.y < 0.5) paint.rgb = mix(paint.rgb, vec3(0.62, 0.8, 0.2) * (0.02 + bright * 0.95), moss * 0.8);
  #else
    coverage = cutOut(uPicture, vPlace, paint.a);
    // A flat branch seen along itself is a stripe. All of them are in the upper half of the picture.
    if (vPlace.y < 0.5) coverage *= smoothstep(0.12, 0.38, abs(dot(normalize(cross(dFdx(vWorld), dFdy(vWorld))), toEye)));
    if (coverage < 0.02) discard;
    paint.rgb *= mix(vec3(0.5, 0.64, 0.62), vec3(1.0, 0.98, 0.84), vTraits.w);
  #endif
  if (dot(facing, toEye) < 0.0) facing = -facing;
  float lit = throughCrowns(vWorld) * unshaded(vWorld - uSunWay * OFF_ITSELF) * uSun * smoothstep(0.1, 0.45, open);
  float towardSun = dot(facing, -uSunWay);
  // The sky from above, and the floor of the wood from below. Leaves above leaves take most of both.
  vec3 light = mix(vec3(0.24, 0.34, 0.2), vec3(0.8, 1.12, 1.3), facing.y * 0.5 + 0.5) * open * open * 1.15;
  #ifdef SOLID
    light += vec3(6.2, 5.9, 5.0) * max(towardSun, 0.0) * lit;
    light += vec3(5.4, 5.2, 3.6) * glow * uSun * (0.12 + 0.88 * throughCrowns(vWorld)) * smoothstep(0.2, 0.75, lattice(vWorld.zy * 0.9 + 3.0));
    vec3 seen = paint.rgb * light;
  #else
    light += vec3(5.6, 5.5, 4.7) * max(towardSun, 0.0) * lit;
    // A leaf before the sun shines by itself, more so for who looks into the light (Sousa, GPU Gems 3, chapter 16).
    float into = max(dot(-toEye, -uSunWay), 0.0);
    float glows = mix(into * into * into * into, clamp(-towardSun * 0.6 + 0.4, 0.0, 1.0), 0.6) * step(towardSun, 0.15);
    vec3 thin = pow(paint.rgb, vec3(0.92, 0.95, 1.0)) * vec3(0.95, 1.0, 0.5);
    vec3 seen = paint.rgb * light + thin * vec3(3.4, 3.3, 3.1) * glows * lit;
    vec3 halfway = normalize(toEye - uSunWay);
    seen += vec3(0.5, 0.52, 0.5) * pow(max(dot(facing, halfway), 0.0), 26.0) * 0.35 * lit;
  #endif
  // There is light in the air of a wood, more of it the further in, and most toward the sun.
  float far = distance(cameraPosition, vWorld), hazy = 1.0 - exp(-max(far - 2.0, 0.0) * 0.022);
  seen = mix(seen, uAir * (0.7 + 0.9 * pow(max(dot(-toEye, -uSunWay), 0.0), 3.0)), hazy);
  gl_FragColor = vec4(atThisHour(seen), coverage);
}
`;
const SHADOW_FRAGMENT = /* glsl */ `
varying vec2 vPlace;
uniform sampler2D uPicture;
void main() {
  #ifndef SOLID
    if (texture2D(uPicture, vPlace).a < 0.5) discard;
  #endif
  gl_FragColor = vec4(1.0);
}
`;

/** All that is drawn at once of one kind. It is filled again whenever the wagon gets to another hole. */
class Bed {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly indices = new THREE.BufferAttribute(new Uint16Array(15000 * 3), 1);
  constructor(uniforms: Record<string, THREE.IUniform>, solid: boolean) {
    const geometry = new THREE.BufferGeometry().setIndex(this.indices);
    // A sheet of a few points has fewer triangles than twice its points, so this is enough for all of them.
    for (const [name, size] of SIZES) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(MOST_POINTS * size), size));
    geometry.setDrawRange(0, 0);
    const defines = solid ? { SOLID: "" } : {};
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms, defines, side: THREE.DoubleSide, alphaToCoverage: !solid }));
    this.mesh.customDepthMaterial = new THREE.ShaderMaterial({ vertexShader: SHADOW_VERTEX, fragmentShader: SHADOW_FRAGMENT, uniforms, defines, side: THREE.DoubleSide });
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    // After the walls, which hide nearly all of it, and before the pictures behind it.
    this.mesh.renderOrder = 8;
    this.mesh.userData["unbent"] = true;
    // The lamp of the wagon never gets out here.
    this.mesh.onBeforeShadow = (_renderer, _object, _camera, light) => geometry.setDrawRange(0, light instanceof THREE.PerspectiveCamera ? 0 : this.count);
    this.mesh.onAfterShadow = () => geometry.setDrawRange(0, this.count);
  }
  private count = 0;
  fill(growths: readonly Growth[]): void {
    const { geometry } = this.mesh;
    let points = 0;
    this.count = 0;
    for (const growth of growths) {
      for (const [name] of SIZES) (geometry.getAttribute(name) as THREE.BufferAttribute).set(growth[LISTS[name]], points * geometry.getAttribute(name).itemSize);
      for (const index of growth.indices) this.indices.array[this.count++] = points + index;
      points += growth.positions.length / 3;
    }
    for (const [name, size] of SIZES) {
      const attribute = geometry.getAttribute(name) as THREE.BufferAttribute;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, points * size);
      attribute.needsUpdate = true;
    }
    this.indices.clearUpdateRanges();
    this.indices.addUpdateRange(0, this.count);
    this.indices.needsUpdate = true;
    geometry.setDrawRange(0, this.count);
    this.mesh.visible = this.count > 0;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.customDepthMaterial!.dispose();
  }
}
const MOST_POINTS = 22000;
const SIZES = [["position", 3], ["normal", 3], ["uv", 2], ["traits", 4]] as const;
const LISTS = { position: "positions", normal: "normals", uv: "uvs", traits: "traits" } as const;

/** What is known of the light when a frame is drawn. */
export interface ForestLight {
  moment: Moment;
  /** Where the light of the sun goes, in the world. */
  sunWay: THREE.Vector3;
  /** Of the shadow of the sun, as daylight.ts has it. Without one the leaves don't shade each other. */
  shadow?: { map: THREE.Texture | null; matrix: THREE.Matrix4 };
}
/** What may come in through a hole, for whoever knows what stands before it. */
export type InsideOf = (hole: Hole) => NonNullable<Site["inside"]>;

/** Trees, ferns, leaves and stones that stand right behind the holes, and a few that come in. Nothing of it can be pressed. */
export class ForestForeground {
  readonly group = new THREE.Group();
  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly beds: Record<keyof Planted, Bed>;
  private readonly things: Things;
  private readonly gfx: { quality: Quality; reducedMotion: boolean };
  private holes: readonly Hole[] = [];
  private insideOf: InsideOf | undefined;
  private readonly gardens = new Map<Hole, Garden>();
  private shown = "";

  /** Asks for less than 700 KB, so call it once the first room can be played in. */
  static async load(gfx: { quality: Quality; reducedMotion: boolean }): Promise<ForestForeground> {
    const picture = async (name: string, isColor: boolean) => {
      const texture = await new THREE.TextureLoader().loadAsync(`./assets/forest/${name}.webp`);
      // Its cells are measured from the top.
      texture.flipY = false;
      texture.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = 4;
      return texture;
    };
    const [leaves, solids, surface, things] = await Promise.all([picture("leaves", true), picture("solids", true), picture("solids-normal", false), loadThings()]);
    return new ForestForeground(gfx, { leaves, solids, surface }, things);
  }
  private constructor(gfx: { quality: Quality; reducedMotion: boolean }, { leaves, solids, surface }: Record<"leaves" | "solids" | "surface", THREE.Texture>, things: Things) {
    this.gfx = gfx;
    this.things = things;
    this.uniforms = {
      ...lineUniforms,
      ...{ uTime: { value: 0 }, uSunWay: { value: new THREE.Vector3(0, -1, 0) }, uSun: { value: 1 }, uGain: { value: new THREE.Color() }, uTint: { value: new THREE.Color() }, uAir: { value: new THREE.Color() } },
      ...{ uContrast: { value: 1 }, uColor: { value: 1 }, uSunShadow: { value: null }, uSunMatrix: { value: new THREE.Matrix4() }, uHasSunShadow: { value: 0 } },
    };
    this.beds = { leaves: new Bed({ ...this.uniforms, uPicture: { value: leaves } }, false), solids: new Bed({ ...this.uniforms, uPicture: { value: solids }, uSurface: { value: surface } }, true) };
    this.group.userData["unbent"] = true;
    this.group.add(this.beds.solids.mesh, this.beds.leaves.mesh);
  }

  /** Every hole that somebody can look out of, as for `Daylight.setOpenings`. Cheap to call again when some of them change. */
  setHoles(holes: readonly Hole[], insideOf?: InsideOf): void {
    this.holes = holes;
    this.insideOf = insideOf;
    const kept = new Set(holes);
    for (const hole of this.gardens.keys()) if (!kept.has(hole)) this.gardens.delete(hole);
  }

  /** Before anything is drawn. `z` is where the cart is in line space. */
  update(dt: number, z: number, { moment, sunWay, shadow }: ForestLight): void {
    const { uniforms } = this;
    if (!this.gfx.reducedMotion) uniforms["uTime"]!.value += dt;
    uniforms["uSunWay"]!.value.copy(sunWay);
    const [from, to] = [VIEWS[moment.views[0]], VIEWS[moment.views[1]]];
    uniforms["uGain"]!.value.lerpColors(from.gain, to.gain, moment.mix);
    uniforms["uContrast"]!.value = lerp(from.contrast, to.contrast, moment.mix);
    uniforms["uColor"]!.value = lerp(from.color, to.color, moment.mix);
    uniforms["uTint"]!.value.copy(moment.tint);
    uniforms["uSun"]!.value = clamp(moment.power / 28, 0, 1.15);
    uniforms["uAir"]!.value.set("#a9c0a0").lerp(moment.sun, 0.2).multiplyScalar(0.42);
    uniforms["uSunShadow"]!.value = shadow?.map ?? null;
    uniforms["uHasSunShadow"]!.value = shadow?.map ? 1 : 0;
    if (shadow) uniforms["uSunMatrix"]!.value.copy(shadow.matrix);
    this.plant(z, sunWay);
  }

  /** The triangles that are drawn now. */
  get triangles(): number {
    return (this.beds.leaves.mesh.geometry.drawRange.count + this.beds.solids.mesh.geometry.drawRange.count) / 3;
  }

  private plant(z: number, sunWay: THREE.Vector3): void {
    const tier = TIERS[this.gfx.quality];
    const inReach = this.holes.filter((hole) => hole.z < z + BEHIND && hole.z > z - AHEAD).sort((one, other) => Math.abs(one.z - z) - Math.abs(other.z - z)).slice(0, tier.holes);
    const wanted = inReach.map((hole, i) => ({ hole, isNear: i < tier.near && hole.z > z - CLOSE }));
    const shown = wanted.map(({ hole, isNear }) => `${hole.side}${hole.x}${hole.z}${isNear}`).join();
    if (shown === this.shown) return;
    this.shown = shown;
    const planted: Planted[] = [];
    let left = tier.triangles;
    const add = (one: Planted) => {
      const count = trianglesOf(one);
      if (count > left) return;
      left -= count;
      planted.push(one);
    };
    const gardens = wanted.map(({ hole, isNear }) => ({ garden: this.gardenOf(hole, sunWay), isNear }));
    for (const { garden } of gardens) add(garden.always);
    for (const { garden, isNear } of gardens) if (isNear) add(garden.near);
    this.beds.leaves.fill(planted.map(({ leaves }) => leaves));
    this.beds.solids.fill(planted.map(({ solids }) => solids));
  }
  /** A garden stays as it was planted, or things would jump about in the bends, where the sun swings. */
  private gardenOf(hole: Hole, sunWay: THREE.Vector3): Garden {
    let garden = this.gardens.get(hole);
    if (!garden) {
      const neighbours = this.holes.filter(({ side }) => side === hole.side);
      const way = sunWay.clone().applyQuaternion(line.at(hole.z).turn.invert());
      garden = plantAround(hole, { neighbours, sunWay: comesIn(hole, way) ? way : null, number: neighbours.indexOf(hole), seed: `${hole.side} ${hole.x.toFixed(2)} ${hole.y.toFixed(2)} ${hole.z.toFixed(2)}`, things: this.things, inside: this.insideOf?.(hole) });
      this.gardens.set(hole, garden);
    }
    return garden;
  }

  dispose(): void {
    for (const bed of Object.values(this.beds)) bed.dispose();
    for (const uniforms of [this.beds.leaves.mesh.material.uniforms, this.beds.solids.mesh.material.uniforms]) for (const name of ["uPicture", "uSurface"]) (uniforms[name]?.value as THREE.Texture | undefined)?.dispose();
  }
}
const comesIn = ({ side }: Hole, way: THREE.Vector3) => (side === "ahead" ? way.z : side === 0 ? -way.y : -side * way.x) > 0.12;

/** Two stones and a log. */
async function loadThings(): Promise<Things> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import("three/addons/loaders/GLTFLoader.js"), import("../engine/meshopt-decoder.js")]);
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync("./assets/forest/things.glb");
  scene.updateMatrixWorld(true);
  const things: Partial<Things> = {};
  scene.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const geometry = new THREE.BufferGeometry().setIndex(node.geometry.index);
    // Meshopt packs numbers into small ones, which a matrix can't be applied to.
    for (const name of ["position", "normal", "uv"]) {
      const from = node.geometry.getAttribute(name) as THREE.BufferAttribute;
      geometry.setAttribute(name, new THREE.BufferAttribute(Float32Array.from({ length: from.count * from.itemSize }, (_, i) => from.getComponent(Math.floor(i / from.itemSize), i % from.itemSize)), from.itemSize));
    }
    things[node.name as keyof Things] = geometry.applyMatrix4(node.matrixWorld);
  });
  return things as Things;
}
