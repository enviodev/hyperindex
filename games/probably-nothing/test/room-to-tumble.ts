import * as THREE from "three";
import { type Room, TIPS_FROM, WAYS } from "../src/life/tumble.ts";
import { ROCKS_BY_NUMBER } from "../src/ride/sights/room-to-tumble.ts";
import type { Shown } from "./scenes-at-moments.ts";
import { depth, eachPoint, firstHit, type Solid } from "./solid.ts";

// What there is room for round a duck in a scene, tried out with her in the scene itself.

/** Metres that rubber gives, and that she may be further in something than the scene has her anyway. */
const [GIVES, MORE] = [0.04, 0.01];
/** Metres from the middle of the line that she keeps to: for a moment she may come a little nearer to the wagon and to the wall. */
const BESIDE = { lies: { from: 0.78, to: 3.05 }, rocks: { from: 0.7, to: 3.1 } };
/** Metres that something may be under her, where she lies on a thing. */
const HOLDS = 0.12;
export const LIES_AT = 1.35;

/** How somebody stands who leans that far that way, at the second that the scene is at. Null: as the scene has her. */
export function leaning(scene: Shown, i: number, second: number, lean: { towards: number; angle: number } | null): void {
  const { people } = scene;
  const { key, turn } = people.drawn[i]!;
  people.layer.update(100);
  if (lean) {
    const own = lean.towards - turn;
    people.layer.wants(key, "fall", { topple: Math.cos(own) * lean.angle, toppleAside: Math.sin(own) * lean.angle });
    people.layer.update(100);
  }
  scene.goTo(second);
}
interface AtRest {
  her: Solid;
  parts: readonly Solid[];
  others: readonly Solid[];
}
const look = (scene: Shown, i: number): AtRest => {
  const ducks = scene.ducks();
  return { her: ducks[i]!, parts: scene.parts(), others: ducks.filter((_, nth) => nth !== i) };
};
let last: { scene: Shown; i: number; second: number; seen: AtRest } | null = null;
/** The same for all the ways that are tried out at one second. */
function upright(scene: Shown, i: number, second: number): AtRest {
  if (last?.scene !== scene || last.i !== i || last.second !== second) last = { scene, i, second, seen: look(scene, i) };
  return last.seen;
}
const isSame = (one: Solid, other: Solid): boolean => one.pieces.every(({ matrix }, i) => other.pieces[i] !== undefined && matrix.elements.every((value, nth) => Math.abs(value - other.pieces[i]!.matrix.elements[nth]!) < 1e-6));
const into = (one: Solid, other: Solid): number => Math.max(depth(one, other).metres, depth(other, one).metres);
const reachIn = (solid: Solid): { least: number; most: number; low: number } => {
  const reach = { least: Infinity, most: 0, low: Infinity };
  eachPoint(solid, ({ x, y }) => Object.assign(reach, { least: Math.min(reach.least, Math.abs(x)), most: Math.max(reach.most, Math.abs(x)), low: Math.min(reach.low, y) }));
  return reach;
};
/** Everything that is wrong with it if she leans like that now. Whatever goes along with her is hers. */
export function wrongIf(scene: Shown, i: number, second: number, lean: { towards: number; angle: number }): string[] {
  const { size, root } = scene.people.drawn[i]!;
  const base = new THREE.Vector3().setFromMatrixPosition(root);
  const before = upright(scene, i, second);
  leaning(scene, i, second, lean);
  const now = look(scene, i);
  leaning(scene, i, second, null);
  const wrong: string[] = [];
  for (const [nth, other] of [...now.parts, ...now.others].entries()) {
    const was = [...before.parts, ...before.others][nth];
    if (!was || !isSame(was, other)) continue;
    const metres = into(now.her, other);
    if (metres > GIVES && metres > into(before.her, was) + MORE) wrong.push(`${metres.toFixed(2)} m in ${other.name}`);
  }
  const [rest, reach] = [reachIn(before.her), reachIn(now.her)];
  const beside = lean.angle > TIPS_FROM ? BESIDE.lies : BESIDE.rocks;
  if (reach.least < Math.min(beside.from, rest.least - MORE)) wrong.push(`${reach.least.toFixed(2)} m from the line`);
  if (reach.most > Math.max(beside.to, rest.most + MORE)) wrong.push(`${reach.most.toFixed(2)} m from the line, in the wall`);
  if (reach.low < rest.low - MORE) wrong.push(`${(rest.low - reach.low).toFixed(3)} m under what she stands on`);
  if (lean.angle > TIPS_FROM && base.y > 0.1) {
    const down = new THREE.Vector3(0, -1, 0);
    const holds = [0.3, 0.6].every((share) => firstHit(now.parts, base.clone().add(new THREE.Vector3(Math.sin(lean.towards) * share * size, 0.05, Math.cos(lean.towards) * share * size)), down) < HOLDS);
    if (!holds) wrong.push("nothing under her there");
  }
  return wrong;
}
/** Radians that are tried out of a fall. */
const ON_THE_WAY = [0.65, 1, LIES_AT];
const rocksWell = (scene: Shown, i: number, second: number, axis: number, angle: number): string[] => (angle ? [axis, axis + 4].flatMap((way) => wrongIf(scene, i, second, { towards: WAYS[way]!, angle }).map((says) => `rocks to ${way} by ${angle}: ${says}`)) : []);
const fallsWell = (scene: Shown, i: number, second: number, towards: number): string[] => ON_THE_WAY.flatMap((angle) => wrongIf(scene, i, second, { towards, angle }).map((says) => `falls to ${WAYS.indexOf(towards)}, at ${angle}: ${says}`));
/** What there is room for at all of these seconds. */
export function roomIn(scene: Shown, key: string, seconds: readonly number[]): Room {
  let [rocks, free]: [number[], number[]] = [[0, 1, 2, 3].map(() => ROCKS_BY_NUMBER.length - 1), [...WAYS]];
  for (const second of seconds) {
    scene.goTo(second);
    const i = scene.people.drawn.findIndex((duck) => duck.key === key);
    if (i < 0) continue;
    rocks = rocks.map((most, axis) => {
      while (rocksWell(scene, i, second, axis, ROCKS_BY_NUMBER[most]!).length) most--;
      return most;
    });
    free = free.filter((towards) => !fallsWell(scene, i, second, towards).length);
  }
  return { rocks: rocks.map((nth) => ROCKS_BY_NUMBER[nth]!), free };
}
/** As it is written down in src/ride/sights/room-to-tumble.ts. */
export const saysRoom = ({ rocks, free }: Room): string => [rocks.map((most) => ROCKS_BY_NUMBER.indexOf(most as (typeof ROCKS_BY_NUMBER)[number])).join(""), free.map((way) => WAYS.indexOf(way)).join("")].join(" ").trim();
/** What is wrong with the room that somebody has said there is, at a second. */
export const wrongWith = (scene: Shown, i: number, second: number, { rocks, free }: Room): string[] => [...rocks.flatMap((most, axis) => rocksWell(scene, i, second, axis, most)), ...free.flatMap((towards) => fallsWell(scene, i, second, towards))];
