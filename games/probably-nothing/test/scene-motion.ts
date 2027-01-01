import * as THREE from "three";
import { eyesBefore, type Shown } from "./scenes-at-moments.ts";
import { shareSeen } from "./solid.ts";

// What of a scene moves from one moment to the next, and by how much. A scene is asked for a moment by itself, so that one can look as closely as one likes.

/** Pictures in a second: first all of them, and where something moves far, as many as in the fine one. */
const [COARSE, FINE] = [60, 240];
/** Metres that something may go in one fine picture, which is 24 m in a second. A coin that has fallen from as high as a door does a quarter of that. */
const JUMP = 0.1;
/** Of something so small nobody sees whether it jumps. Metres. */
const TINY = 0.01;
/** Bodies, arms and heads are drawn in this order: see `People.load`. */
const TROUPE = [{ name: "body", each: 1 }, { name: "wing", each: 2 }, { name: "head", each: 1 }] as const;

/** A mesh of a scene at one moment: where the ends of it are, and how large it is. */
interface Piece {
  /** What the scene calls the thing that it belongs to. */
  of: string;
  ends: THREE.Vector3[];
  size: number;
}
export type Moment = Map<string, Piece>;

const outermost = new WeakMap<THREE.BufferGeometry, THREE.Vector3[]>();
/** The corners furthest out along each axis: whatever turns, moves at one of them the most. */
function endsOf(geometry: THREE.BufferGeometry): THREE.Vector3[] {
  const known = outermost.get(geometry);
  if (known) return known;
  const at = geometry.getAttribute("position");
  const ends = [0, 1, 2].flatMap((axis) => [-1, 1].map((way) => {
    let best = 0;
    for (let i = 1; i < at.count; i++) if (at.getComponent(i, axis) * way > at.getComponent(best, axis) * way) best = i;
    return new THREE.Vector3().fromBufferAttribute(at, best);
  }));
  outermost.set(geometry, ends);
  return ends;
}
function pieceOf(of: string, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): Piece {
  const ends = endsOf(geometry).map((end) => end.clone().applyMatrix4(matrix));
  return { of, ends, size: Math.max(ends[0]!.distanceTo(ends[1]!), ends[2]!.distanceTo(ends[3]!), ends[4]!.distanceTo(ends[5]!)) };
}
interface Told {
  pose(time: number): void;
  seed: string;
  stage?: { seed: string };
}
/** Whoever loads a scene by itself doesn't say which ride it is on. With this its laps are those that a player sees. */
export function asOnItsRide({ sight, look }: Shown): void {
  const told = sight as unknown as Told;
  if (!told.seed.startsWith(" ")) return;
  told.seed = look.replace("envelope ", "") + told.seed;
  if (told.stage) told.stage.seed = told.seed;
}
/** Puts everything where it is at a moment, whichever one was looked at before it, and nobody moves by themselves. */
export function poseAt({ sight, people }: Shown, time: number): void {
  people.begin();
  people.enter("filmed");
  (sight as unknown as Told).pose(time);
  people.end();
}
/** Everything that is there at a moment. What falls in many pieces is left out: snow, and paper that is thrown. */
export function momentOf(scene: Shown, time: number): Moment {
  asOnItsRide(scene);
  poseAt(scene, time);
  const { group, people } = scene;
  group.updateMatrixWorld(true);
  const { parts = {} } = scene.sight as unknown as { parts?: Record<string, THREE.Object3D> };
  const names = new Map(Object.entries(parts).map(([name, part]) => [part, name]));
  const all: Moment = new Map();
  for (const [nth, child] of group.children.entries()) {
    const of = names.get(child) ?? (child.name || `part ${nth}`);
    let i = 0;
    child.traverseVisible((node) => {
      if (node instanceof THREE.Mesh && !(node instanceof THREE.InstancedMesh)) all.set(`${nth} ${i++}`, pieceOf(of, node.geometry, node.matrixWorld));
    });
  }
  const matrix = new THREE.Matrix4();
  for (const [i, { key }] of people.drawn.entries())
    for (const [nth, { name, each }] of TROUPE.entries())
      for (let one = 0; one < each; one++) {
        const mesh = people.group.children[nth]!.children[0] as THREE.InstancedMesh;
        mesh.getMatrixAt(i * each + one, matrix);
        all.set(`${key} ${name} ${one}`, pieceOf(`${name} of duck ${i}`, mesh.geometry, matrix));
      }
  return all;
}
const isThere = (piece: Piece | undefined): piece is Piece => piece !== undefined && piece.size > TINY;
/** Metres that the ends of each thing go between two moments, for whatever is there in both. */
export function movedBetween(before: Moment, after: Moment): Map<string, number> {
  const moved = new Map<string, number>();
  for (const [key, one] of after) {
    const last = before.get(key);
    if (!isThere(one) || !isThere(last)) continue;
    for (const [i, end] of one.ends.entries()) moved.set(one.of, Math.max(moved.get(one.of) ?? 0, end.distanceTo(last.ends[i]!)));
  }
  return moved;
}
export interface Jump {
  of: string;
  at: number;
  metres: number;
}
/** Whatever goes further in 1/240 of a second than anything does that falls. */
export function jumpsOf(scene: Shown, seconds: number, limit = JUMP): Jump[] {
  const jumps = new Map<string, Jump>();
  let last = momentOf(scene, 0);
  for (let i = 1; i <= seconds * COARSE; i++) {
    const next = momentOf(scene, i / COARSE);
    if ([...movedBetween(last, next).values()].some((metres) => metres > limit)) {
      let before = last;
      for (let j = 1; j <= FINE / COARSE; j++) {
        const at = (i - 1) / COARSE + j / FINE;
        const now = momentOf(scene, at);
        for (const [of, metres] of movedBetween(before, now)) if (metres > limit && metres > (jumps.get(of)?.metres ?? 0) && !isCovered(scene, of, at - 1 / FINE, at)) jumps.set(of, { of, at, metres });
        before = now;
      }
    }
    last = next;
  }
  return [...jumps.values()];
}
/** The share of a thing that is seen from where the wagon stands, of what one would see of it if it stood alone. */
export function seenOf(scene: Shown, of: string, at: number): number {
  poseAt(scene, at);
  const all = [...scene.parts(), ...scene.ducks(), ...scene.wings()];
  const thing = all.find(({ name }) => name === of);
  return thing ? shareSeen(thing, all.filter((one) => one !== thing), eyesBefore(scene)) : 1;
}
/** Nothing of it is seen at any of these moments. */
export const isCovered = (scene: Shown, of: string, ...moments: readonly number[]): boolean => !/of duck/.test(of) && moments.every((moment) => seenOf(scene, of, moment) === 0);

/** How large each thing is along its own three axes. */
function sizesOf(moment: Moment): Map<string, readonly number[]> {
  const sizes = new Map<string, readonly number[]>();
  for (const { of, ends } of moment.values()) sizes.set(of, [0, 2, 4].map((i) => Math.max(sizes.get(of)?.[i / 2] ?? 0, ends[i]!.distanceTo(ends[i + 1]!))));
  return sizes;
}
/** Pictures in a second, the share of its full size under which a thing is small, and metres: of something less large nobody sees how it comes or goes. */
const GROWTH = { every: 1 / 20, small: 0.6, large: 0.12 };
/** The share of it that one has to see, to see that it comes from nowhere. */
const IN_SIGHT = 1 / 3;
/** Whatever is there, or is gone, or is small, in plain sight. Everything comes from somewhere and goes somewhere. */
export function fromNowhere(scene: Shown, seconds: number): { of: string; at: number }[] {
  const pictures = Array.from({ length: Math.floor(seconds / GROWTH.every) }, (_, i) => ({ at: i * GROWTH.every, sizes: sizesOf(momentOf(scene, i * GROWTH.every)) }));
  const largest = new Map<string, readonly number[]>();
  for (const { sizes } of pictures) for (const [of, size] of sizes) largest.set(of, size.map((metres, i) => Math.max(metres, largest.get(of)?.[i] ?? 0)));
  const found = new Map<string, number>();
  for (const [of, full] of largest) {
    if (Math.max(...full) < GROWTH.large) continue;
    const shareAt = (sizes: Map<string, readonly number[]>) => Math.max(...(sizes.get(of) ?? [0, 0, 0]).map((metres, i) => metres / (full[i]! || 1)));
    for (const [i, { at, sizes }] of pictures.entries()) {
      const share = shareAt(sizes);
      const before = i ? shareAt(pictures[i - 1]!.sizes) : share;
      if (share > 0 && share < GROWTH.small && seenOf(scene, of, at) > IN_SIGHT) found.set(of, found.get(of) ?? at);
      if (i === 0 || share > 0 === before > 0) continue;
      // The last picture in which it is there, to 1/640 of a second.
      let [there, gone] = share > 0 ? [at, pictures[i - 1]!.at] : [pictures[i - 1]!.at, at];
      for (let j = 0; j < 5; j++) {
        const middle = (there + gone) / 2;
        if ([...momentOf(scene, middle).values()].some((piece) => piece.of === of)) there = middle;
        else gone = middle;
      }
      if (seenOf(scene, of, there) > IN_SIGHT) found.set(of, found.get(of) ?? there);
    }
  }
  return [...found].map(([of, at]) => ({ of, at }));
}
