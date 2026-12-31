import * as THREE from "three";
import { clamp } from "../engine/math.ts";

/**
 * The railway is modelled dead straight, along -z from the origin: that's "line space", where halls
 * are boxes and distances are subtractions. This bends it into the world, on the graphics card for
 * what is drawn and here for the few points the game needs, such as where the lamp is.
 */
export interface Stretch {
  /** How long it is, in halls. */
  halls: number;
  /** Degrees the line turns over it. Positive is left. */
  turn?: number;
  /** Metres it climbs over it. */
  climb?: number;
  /** Climbs evenly, for a slope that goes on into the next stretch. Without it, it levels out at both ends. */
  steady?: boolean;
  /** Degrees it leans into the turn. Worked out from the turn if absent. */
  bank?: number;
}

const STEP = 0.5;
const SAMPLES = 1600;
/** Metres of line before the origin. */
const BEFORE = 40;
const HALL = 13;

const samples = new Float32Array(SAMPLES * 2 * 4);
const texture = new THREE.DataTexture(samples, SAMPLES, 2, THREE.RGBAFormat, THREE.FloatType);
const uniforms = { uLine: { value: texture }, uLineOn: { value: 0 } };

const positions: THREE.Vector3[] = Array.from({ length: SAMPLES }, () => new THREE.Vector3());
const turns: THREE.Quaternion[] = Array.from({ length: SAMPLES }, () => new THREE.Quaternion());

const ease = (t: number) => t * t * (3 - 2 * t);
const scratch = { position: new THREE.Vector3(), turn: new THREE.Quaternion() };
const scratchAhead = { position: new THREE.Vector3(), turn: new THREE.Quaternion() };

export const line = {
  get on(): boolean {
    return uniforms.uLineOn.value === 1;
  },
  /** Straightens everything. For rooms. */
  off(): void {
    uniforms.uLineOn.value = 0;
  },
  /** Lays a new line. Without `banks` it never leans, for those whom that makes ill. */
  lay(stretches: Stretch[], { banks = true } = {}): void {
    const heading = new Float32Array(SAMPLES);
    const rough = new Float32Array(SAMPLES);
    const bank = new Float32Array(SAMPLES);
    let start = 0;
    for (const { halls, turn = 0, climb = 0, steady = false, bank: lean = clamp(turn * 0.12, -6, 6) } of stretches) {
      const length = halls * HALL;
      for (let i = 0; i < SAMPLES; i++) {
        const along = i * STEP - BEFORE - start;
        const t = clamp(along / length, 0, 1);
        heading[i]! += THREE.MathUtils.degToRad(turn) * ease(t);
        rough[i]! += climb * (steady ? t : ease(t));
        if (banks) bank[i]! += THREE.MathUtils.degToRad(lean) * Math.sin(Math.PI * t) ** 2;
      }
      start += length;
    }
    // Averaged over a hall, so that one slope runs into the next without a kink.
    const height = rough.map((_, i) => {
      const reach = Math.min(HALL / STEP / 2, i, SAMPLES - 1 - i);
      let sum = 0;
      for (let j = i - reach; j <= i + reach; j++) sum += rough[j]!;
      return sum / (reach * 2 + 1);
    });
    // Laid outwards from the origin, so that the start of the line is where it was modelled.
    const origin = BEFORE / STEP;
    const walk = (from: number, to: number, by: number) => {
      for (let i = from; i !== to; i += by) {
        const angle = (heading[i]! + heading[i - by]!) / 2;
        positions[i]!.set(positions[i - by]!.x - Math.sin(angle) * STEP * by, height[i]! - height[origin]!, positions[i - by]!.z - Math.cos(angle) * STEP * by);
      }
    };
    positions[origin]!.set(0, 0, 0);
    walk(origin + 1, SAMPLES, 1);
    walk(origin - 1, -1, -1);
    const euler = new THREE.Euler(0, 0, 0, "YXZ");
    for (let i = 0; i < SAMPLES; i++) {
      const pitch = Math.atan2(height[Math.min(SAMPLES - 1, i + 1)]! - height[Math.max(0, i - 1)]!, STEP * 2);
      turns[i]!.setFromEuler(euler.set(pitch, heading[i]!, bank[i]!));
      if (i > 0 && turns[i]!.dot(turns[i - 1]!) < 0) turns[i]!.set(-turns[i]!.x, -turns[i]!.y, -turns[i]!.z, -turns[i]!.w);
      samples.set([...positions[i]!.toArray(), 0], i * 4);
      samples.set(turns[i]!.toArray(), (SAMPLES + i) * 4);
    }
    texture.needsUpdate = true;
    uniforms.uLineOn.value = 1;
  },

  /** The middle of the line and which way it faces, at a place in line space. */
  at(z: number, into: { position: THREE.Vector3; turn: THREE.Quaternion } = { position: new THREE.Vector3(), turn: new THREE.Quaternion() }): { position: THREE.Vector3; turn: THREE.Quaternion } {
    if (!line.on) {
      into.position.set(0, 0, z);
      into.turn.identity();
      return into;
    }
    const place = clamp((BEFORE - z) / STEP, 0, SAMPLES - 1.001);
    const i = Math.floor(place);
    into.position.lerpVectors(positions[i]!, positions[i + 1]!, place - i);
    into.turn.slerpQuaternions(turns[i]!, turns[i + 1]!, place - i);
    const past = z - clamp(z, BEFORE - (SAMPLES - 2) * STEP, BEFORE);
    if (past !== 0) into.position.add(new THREE.Vector3(0, 0, past).applyQuaternion(into.turn));
    return into;
  },
  toWorld(point: THREE.Vector3, into = new THREE.Vector3()): THREE.Vector3 {
    const { position, turn } = line.at(point.z, scratch);
    return into.set(point.x, point.y, 0).applyQuaternion(turn).add(position);
  },
  /** The other way. `near` is a z that isn't far off: the line may cross itself. */
  toLine(point: THREE.Vector3, near: number, into = new THREE.Vector3()): THREE.Vector3 {
    let z = near;
    for (let i = 0; i < 8; i++) {
      const { position, turn } = line.at(z, scratch);
      into.copy(point).sub(position).applyQuaternion(turn.invert());
      z += into.z;
      if (Math.abs(into.z) < 1e-3) break;
    }
    return into.set(into.x, into.y, z);
  },
  /** Walks along a ray in the world until `stops`, and gives where that is in line space. */
  march(ray: THREE.Ray, near: number, reach: number, stops: (point: THREE.Vector3) => boolean, into = new THREE.Vector3()): THREE.Vector3 {
    const point = new THREE.Vector3();
    let z = near;
    for (let along = 0.5; ; along += 0.5) {
      line.toLine(ray.at(Math.min(along, reach), point), z, into);
      z = into.z;
      if (stops(into)) {
        // Back to the surface itself, or a lamp that isn't where the ray starts would light a place beside it.
        let [before, after] = [along - 0.5, Math.min(along, reach)];
        for (let i = 0; i < 5; i++) {
          const middle = (before + after) / 2;
          if (stops(line.toLine(ray.at(middle, point), z, into))) after = middle;
          else before = middle;
        }
        return line.toLine(ray.at(after, point), z, into);
      }
      if (along >= reach) return into;
    }
  },
  /** Where everything near a place goes, as one matrix. It takes x, y and the metres along from that place. */
  frame(z: number, into = new THREE.Matrix4()): THREE.Matrix4 {
    const { position, turn } = line.at(z, scratch);
    return into.makeRotationFromQuaternion(turn).setPosition(position);
  },
  /** The most the line turns within `ahead` metres of a place, in radians a metre. */
  sharpest(z: number, ahead: number): number {
    let most = 0;
    for (let along = 0; along < ahead; along++) most = Math.max(most, line.at(z - along, scratch).turn.angleTo(line.at(z - along - 1, scratchAhead).turn));
    return most;
  },
  /** Turns a ray in the world into the one that hits the same things nearby in line space. */
  rayToLine(ray: THREE.Ray, near: number): THREE.Ray {
    const origin = line.toLine(ray.origin, near);
    const { turn } = line.at(origin.z, scratch);
    return new THREE.Ray(origin, ray.direction.clone().applyQuaternion(turn.invert()));
  },

  /** Puts one camera where another, in line space, would be. */
  seeThrough(eye: THREE.PerspectiveCamera, camera: THREE.PerspectiveCamera): void {
    const { position, turn } = line.at(eye.position.z, scratch);
    camera.position.set(eye.position.x, eye.position.y, 0).applyQuaternion(turn).add(position);
    camera.quaternion.copy(turn).multiply(eye.quaternion);
    camera.fov = eye.fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  },
  /** Lamps aren't drawn, so no shader moves them: this does, each time the scene is about to be. */
  bendLights(scene: THREE.Scene): void {
    const point = new THREE.Vector3();
    const move = (object: THREE.Object3D) => object.matrixWorld.setPosition(line.toWorld(point.setFromMatrixPosition(object.matrixWorld), point));
    scene.onBeforeRender = () => {
      if (!line.on) return;
      scene.traverseVisible((node) => {
        if (!(node instanceof THREE.Light) || node instanceof THREE.HemisphereLight || node instanceof THREE.AmbientLight || node.userData["unbent"]) return;
        move(node);
        if (node instanceof THREE.SpotLight || node instanceof THREE.DirectionalLight) move(node.target);
      });
    };
  },

  /** Makes everything in a scene follow the line, apart from what is marked `userData.unbent`. Cheap to call again. */
  bend(root: THREE.Object3D): void {
    if (root.userData["unbent"]) return;
    // Asked for everything in the scene, every frame, and nearly all of it has been bent long ago: only the rest is asked what it is.
    const { material: paint, castShadow, customDepthMaterial } = root as THREE.Mesh;
    const isNew = paint !== undefined && (!followed.has(paint as THREE.Material) || (castShadow && !customDepthMaterial));
    if (isNew && (root instanceof THREE.Mesh || root instanceof THREE.Points || root instanceof THREE.Line)) {
      if (Array.isArray(root.material)) root.material.forEach(follow);
      else follow(root.material);
      if (root.castShadow && !root.customDepthMaterial) {
        const material = Array.isArray(root.material) ? root.material[0]! : root.material;
        [root.customDepthMaterial, root.customDistanceMaterial] = shadowMaterials(root, material);
      }
    }
    const { children } = root;
    for (let i = 0; i < children.length; i++) line.bend(children[i]!);
  },
};

/** For a shader of your own: put it before `main`, and give it `lineUniforms`. */
export const LINE_GLSL = /* glsl */ `
#ifndef FOLLOWS_THE_LINE
#define FOLLOWS_THE_LINE
uniform highp sampler2D uLine; uniform float uLineOn;
vec4 lineSample(float z, int row) {
  float place = clamp((${BEFORE.toFixed(1)} - z) / ${STEP.toFixed(2)}, 0.0, ${(SAMPLES - 1.001).toFixed(3)});
  int i = int(place);
  return mix(texelFetch(uLine, ivec2(i, row), 0), texelFetch(uLine, ivec2(i + 1, row), 0), place - float(i));
}
vec3 lineTurned(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
/** From line space to the world. Past its ends the line goes straight on. */
vec3 bendPoint(vec3 p) {
  if (uLineOn < 0.5) return p;
  float past = p.z - clamp(p.z, ${(BEFORE - (SAMPLES - 2) * STEP).toFixed(1)}, ${BEFORE.toFixed(1)});
  return lineSample(p.z, 0).xyz + lineTurned(normalize(lineSample(p.z, 1)), vec3(p.xy, past));
}
/** How the line lies at a place, for lineTurned. It is two reads of a texture, so whoever has several directions there asks once. */
vec4 lineTurnAt(float z) { return uLineOn < 0.5 ? vec4(0.0, 0.0, 0.0, 1.0) : normalize(lineSample(z, 1)); }
vec4 turnedBack(vec4 q) { return q * vec4(-1.0, -1.0, -1.0, 1.0); }
vec3 bendDirection(vec3 d, float z) { return lineTurned(lineTurnAt(z), d); }
/** And back. */
vec3 straightenDirection(vec3 d, float z) { return lineTurned(turnedBack(lineTurnAt(z)), d); }
#endif
`;
export const lineUniforms = uniforms;

const INSTANCED = (from: string) => /* glsl */ `
  vec4 onLine = vec4(${from}, 1.0);
  #ifdef USE_INSTANCING
    onLine = instanceMatrix * onLine;
  #endif
  onLine = modelMatrix * onLine;`;

const followed = new WeakSet<THREE.Material>();
/** The patches made here. A copy of a material keeps its patch, and must not get another. */
const patches = new WeakSet<THREE.Material["onBeforeCompile"]>();
/** Patches a material, on top of whatever else has patched it. */
export function follow<T extends THREE.Material>(material: T): T {
  if (followed.has(material) || patches.has(material.onBeforeCompile)) return material;
  followed.add(material);
  if (material instanceof THREE.ShaderMaterial) {
    Object.assign(material.uniforms, uniforms);
    material.vertexShader =
      LINE_GLSL +
      material.vertexShader
        .replace(/\bmodelViewMatrix\s*\*\s*(instanceMatrix\s*\*\s*)?vec4\(([\w.]+),\s*1\.0\)/g, (_, instance: string | undefined, point: string) => `viewMatrix * vec4(bendPoint((modelMatrix * ${instance ?? ""}vec4(${point}, 1.0)).xyz), 1.0)`)
        .replace(/(?<!\w)viewMatrix\s*\*\s*instanceMatrix\s*\*\s*vec4\((\w+),\s*1\.0\)/g, "viewMatrix * vec4(bendPoint((instanceMatrix * vec4($1, 1.0)).xyz), 1.0)")
        .replace(/(?<!\w)viewMatrix\s*\*\s*vec4\((\w+),\s*1\.0\)/g, "viewMatrix * vec4(bendPoint($1), 1.0)");
    material.needsUpdate = true;
    return material;
  }
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey.bind(material);
  // The default key is the text of onBeforeCompile, which is about to be the same for everything.
  const oldKey = Object.hasOwn(material, "customProgramCacheKey") ? key() : before.toString();
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      LINE_GLSL +
      shader.vertexShader
        .replace(
          "#include <defaultnormal_vertex>",
          /* glsl */ `#include <defaultnormal_vertex>
          if (uLineOn > 0.5) {
            ${INSTANCED("position")}
            transformedNormal = (viewMatrix * vec4(bendDirection(normalize((vec4(transformedNormal, 0.0) * viewMatrix).xyz), onLine.z), 0.0)).xyz;
            #ifdef USE_TANGENT
              transformedTangent = (viewMatrix * vec4(bendDirection(normalize((vec4(transformedTangent, 0.0) * viewMatrix).xyz), onLine.z), 0.0)).xyz;
            #endif
          }`,
        )
        .replace(
          "#include <project_vertex>",
          /* glsl */ `#include <project_vertex>
          if (uLineOn > 0.5) {
            ${INSTANCED("transformed")}
            mvPosition = viewMatrix * vec4(bendPoint(onLine.xyz), 1.0);
            gl_Position = projectionMatrix * mvPosition;
          }`,
        )
        .replace(
          "#include <worldpos_vertex>",
          /* glsl */ `#include <worldpos_vertex>
          #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_SHADOWMAP ) || defined( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
            worldPosition.xyz = bendPoint(worldPosition.xyz);
          #endif`,
        );
  };
  patches.add(material.onBeforeCompile);
  material.customProgramCacheKey = () => `${oldKey}|follows-the-line`;
  material.needsUpdate = true;
  return material;
}

type ShadowMaterials = [THREE.MeshDepthMaterial, THREE.MeshDistanceMaterial];
const makeShadowMaterials = (): ShadowMaterials => [follow(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })), follow(new THREE.MeshDistanceMaterial())];
const solid = new Map<string, ShadowMaterials>();
const cutOut = new WeakMap<THREE.Material, ShadowMaterials>();
/**
 * Three writes the picture and the side of whatever casts a shadow onto its shadow material, and picks the shader
 * by them, but only looks again when something else about it changes. So what shares one has to be alike, and a
 * solid thing has no picture, or a shader is compiled on the way, at a different place every time.
 */
function shadowMaterials(mesh: THREE.Object3D, material: THREE.Material): ShadowMaterials {
  if (material.alphaTest === 0) {
    const kind = [material.side, mesh instanceof THREE.InstancedMesh, mesh instanceof THREE.InstancedMesh && mesh.instanceColor !== null].join();
    let made = solid.get(kind);
    if (!made) {
      made = makeShadowMaterials();
      for (const shadow of made) Object.defineProperty(shadow, "map", { get: () => null, set: () => {} });
      solid.set(kind, made);
    }
    return made;
  }
  if (!cutOut.has(material)) cutOut.set(material, makeShadowMaterials());
  return cutOut.get(material)!;
}

// Three decides what is in view from where things were modelled, so tell it where they went.
const sphere = new THREE.Sphere();
const inView = THREE.Frustum.prototype.intersectsObject;
THREE.Frustum.prototype.intersectsObject = function (this: THREE.Frustum, object: THREE.Object3D): boolean {
  if (!line.on || !(object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line)) return inView.call(this, object);
  for (let node: THREE.Object3D | null = object; node; node = node.parent) if (node.userData["unbent"]) return inView.call(this, object);
  const { geometry } = object;
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  sphere.copy(geometry.boundingSphere!).applyMatrix4(object.matrixWorld);
  // Something this long has bent away from its own middle.
  if (sphere.radius > 9 || object instanceof THREE.InstancedMesh) return true;
  line.toWorld(sphere.center, sphere.center);
  sphere.radius *= 1.15;
  return this.intersectsSphere(sphere);
};
