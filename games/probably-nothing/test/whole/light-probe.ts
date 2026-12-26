// What the checks of the light ask the scene. Opened by ./look-probe.ts, so nobody who plays has it. It finds what is under the
// pointer with a ray against the things themselves, and not the way that the game does it, or both could be wrong together.
import * as THREE from "three";
import { Cabin } from "../../src/cabin/cabin.ts";
import type { Grip, Hands } from "../../src/play/hands.ts";
import { Ride } from "../../src/ride/ride.ts";
import type { Place, Services } from "../../src/services.ts";
import { line } from "../../src/world/line.ts";
import type { Spot } from "./probe.ts";

export interface LightAt {
  /** What the pointer is on, by name as far as it has one. */
  on: string;
  /** Metres straight ahead to that, and to where the eye is sharpest. */
  metres: number;
  sharpAt: number;
  /** From the pointer to the middle of the light on that surface, in heights of the picture. Null where no lamp of the player's burns, or on the wagon itself, which is behind its lamp. */
  lampOff: number | null;
  /** The thing for a hand that the pointer is on, by its shape, and what glows, or could be leant in to. */
  thing: string | null;
  glows: string | null;
  /** 0 to 1: how soft the picture is under the pointer, of the softest there is. */
  soft: number;
}

/** Metres that are looked along a bent line as if they were straight. */
const PIECE = 0.5;
const FURTHEST = 60;
/** Metres before the driver's eyes that belong to the wagon. */
const WAGON = 2.2;

const isShown = (object: THREE.Object3D): boolean => object.visible && (!object.parent || isShown(object.parent));
const isSolid = (object: THREE.Object3D): object is THREE.Mesh => object instanceof THREE.Mesh && !object.userData["unbent"] && [object.material].flat().some((material: THREE.Material) => !material.transparent && material.visible);
/** Leaves and nets are full of holes that a ray knows nothing of. */
const hasHoles = (mesh: THREE.Mesh): boolean => [mesh.material].flat().some((material: THREE.Material) => material.alphaTest > 0 || material.alphaToCoverage || material instanceof THREE.ShaderMaterial);

export function openLight({ gfx }: Services, placeNow: () => Place | null): (spot: Spot) => LightAt | null {
  const surfaceUnder = (scene: THREE.Scene, ray: THREE.Ray, near: number) => {
    const meshes: THREE.Mesh[] = [];
    scene.traverse((object) => void (isSolid(object) && isShown(object) && meshes.push(object)));
    const spheres = meshes.map((mesh) => {
      if (!(mesh instanceof THREE.InstancedMesh)) return null;
      const { boundingSphere } = mesh;
      mesh.computeBoundingSphere();
      return boundingSphere;
    });
    try {
      let z = near;
      const from = line.toLine(ray.at(0, new THREE.Vector3()), z);
      for (let along = 0; along < FURTHEST; along += PIECE) {
        const to = line.toLine(ray.at(along + PIECE, new THREE.Vector3()), (z = from.z));
        const way = to.clone().sub(from);
        const caster = new THREE.Raycaster(from.clone(), way.clone().normalize(), 0, way.length());
        const [hit] = caster.intersectObjects(meshes, false);
        if (hit) return { mesh: hit.object as THREE.Mesh, at: line.toWorld(hit.point) };
        from.copy(to);
      }
      return null;
    } finally {
      for (const [i, mesh] of meshes.entries()) if (mesh instanceof THREE.InstancedMesh) mesh.boundingSphere = spheres[i]!;
    }
  };
  const lampOf = (place: Place): { at: THREE.Vector3; way: THREE.Vector3 } | null => {
    if (place instanceof Ride) return { at: place.cart.lampInWorld, way: place.cart.beamInWorld };
    if (!(place instanceof Cabin)) return null;
    const { torch, torchHeld } = place as unknown as { torch: THREE.SpotLight; torchHeld: boolean };
    return torchHeld ? { at: torch.position, way: torch.target.position.clone().sub(torch.position).normalize() } : null;
  };

  return ({ x, y }) => {
    const place = placeNow();
    if (!place) return null;
    const { camera } = gfx;
    const pointer = new THREE.Vector2((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2);
    const caster = new THREE.Raycaster();
    caster.setFromCamera(pointer, camera);
    const near = place instanceof Ride ? place.z : camera.position.z;
    place.scene.updateMatrixWorld();
    const hit = surfaceUnder(place.scene, caster.ray, near);
    if (!hit || hasHoles(hit.mesh)) return null;
    const metres = -hit.at.clone().applyMatrix4(camera.matrixWorldInverse).z;
    const names: string[] = [];
    for (let object: THREE.Object3D | null = hit.mesh; object; object = object.parent) if (object.name) names.push(object.name);
    const lamp = lampOf(place);
    let lampOff: number | null = null;
    if (lamp && !(place instanceof Ride && metres < WAGON)) {
      const lit = lamp.at.clone().addScaledVector(lamp.way, hit.at.distanceTo(lamp.at)).project(camera);
      lampOff = Math.hypot((lit.x - pointer.x) * camera.aspect, lit.y - pointer.y) / 2;
    }
    const { hands } = place as unknown as { hands: Hands };
    const { states } = hands as unknown as { states: Map<Grip, unknown> };
    const isPartOf = (object: THREE.Object3D | null, whole: THREE.Object3D): boolean => object !== null && (object === whole || isPartOf(object.parent, whole));
    const thing = [...states.keys()].find((grip) => grip.enabled && isPartOf(hit.mesh, grip.object));
    const { gaze } = gfx as unknown as { gaze: { distance: number; near: number; far: number } };
    return {
      on: names.join(" of ") || "no name", metres, sharpAt: gaze.distance, lampOff, thing: thing?.id ?? null, glows: hands.hovered?.id ?? (hands.readableUnderPointer ? "something to read" : null),
      soft: softAt(metres, gaze),
    };
  };
}
/** As src/engine/raytrace-focus.ts has it, but for what is kept sharp wherever the eye is. */
function softAt(depth: number, { distance, near, far }: { distance: number; near: number; far: number }): number {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return depth > distance ? far * clamp((1 - distance / depth - 0.25) / 0.6) : near * clamp((1 / depth - 1.3 / distance) * 1.1) ** 0.6;
}
