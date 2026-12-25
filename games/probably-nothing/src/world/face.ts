import * as THREE from "three";
import { plain, Workbench } from "./workshop.ts";

// The one face that everybody and everything here has, or none. Low on the head, calm, and lit from the upper left.

const INK = "#2a1a1c";
/** Brighter than white: on wood it is multiplied by the colour of the wood. */
const LIGHT = new THREE.Color(1.15, 1.25, 1.5);
const CHEEK = "#f2a0a0";

/** How far out the front of a head is at a place, measured from its middle. */
type Front = (x: number, y: number) => number;
/** The front of an egg with these radii. */
export const eggFront = (across: number, up: number, deep: number): Front => (x, y) => deep * Math.sqrt(Math.max(0, 1 - (x / across) ** 2 - (y / up) ** 2));
export const flatFront = (z: number): Front => () => z;

interface FaceAt {
  /** The middle of the head. */
  at: readonly [x: number, y: number, z: number];
  /** How wide the head is. Everything else is a share of it. */
  width: number;
  front: Front;
  /** Metres that the eyes are above the middle. A little under it, unless something is in the way there. */
  eyes?: number;
  /** Metres from the middle of the face to each of them. */
  apart?: number;
  hasCheeks?: boolean;
  /** Two lids, and no light. */
  isAsleep?: boolean;
  /** Fewer triangles, for somebody who is drawn many times. */
  isPlain?: boolean;
}
/** Adds two eyes with a light in each, and two cheeks. */
export function face(bench: Workbench, stuff: Parameters<Workbench["add"]>[0], { at, width, front, eyes = -0.067 * width, apart = 0.23 * width, hasCheeks = true, isAsleep = false, isPlain = false }: FaceAt): Workbench {
  /** Puts a shape that faces +z flat on the head at a place. */
  const stick = (shape: THREE.BufferGeometry, x: number, y: number, color: THREE.ColorRepresentation, out = 0) => {
    const step = width * 0.01;
    const facing = new THREE.Vector3(front(x - step, y) - front(x + step, y), front(x, y - step) - front(x, y + step), step * 2).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(FORWARD, facing);
    const place = new THREE.Vector3(x, y, front(x, y)).addScaledVector(facing, out).add(new THREE.Vector3(...at));
    bench.add(stuff, plain(shape.applyQuaternion(turn).translate(place.x, place.y, place.z)), color, 0);
  };
  const egg = (radii: readonly [number, number, number], [sides, up]: readonly [number, number]) => new THREE.SphereGeometry(1, sides, up).scale(...radii);
  const [large, small] = isPlain ? ([[11, 7], [7, 4]] as const) : ([[20, 14], [14, 9]] as const);
  for (const side of [-1, 1]) {
    const x = side * apart;
    if (isAsleep) stick(new THREE.TorusGeometry(width * 0.075, width * 0.017, 5, 9, Math.PI).rotateZ(Math.PI).scale(1, 0.75, 1), x, eyes, INK);
    else {
      stick(egg([width * 0.088, width * 0.104, width * 0.04], large), x, eyes, INK);
      stick(egg([width * 0.031, width * 0.034, width * 0.012], small), x - width * 0.028, eyes + width * 0.038, LIGHT, width * 0.032);
    }
    if (hasCheeks) stick(egg([width * 0.075, width * 0.052, width * 0.014], small), side * width * 0.33, eyes - width * 0.12, CHEEK);
  }
  return bench;
}
const FORWARD = new THREE.Vector3(0, 0, 1);

/** The same for the duck, over the eyes she was photographed with. `tall` is how high she is. */
export async function duckFace(tall: number): Promise<{ geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }> {
  const bench = face(new Workbench("duck"), "gloss", { at: [0, 0.77 * tall, 0.1 * tall], width: 0.5 * tall, front: eggFront(0.246 * tall, 0.24 * tall, 0.235 * tall), eyes: 0.035 * tall, apart: 0.128 * tall, hasCheeks: false });
  const { geometry, material } = (await bench.glue()).children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  return { geometry, material };
}
