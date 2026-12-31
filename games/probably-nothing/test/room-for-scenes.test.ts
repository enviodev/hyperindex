// A scene stands between the line and the wall. Whoever rides by goes through none of it, no block of the wall is in it, and past the front of a shop nobody looks out of the hall.
import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Tunnel } from "../src/world/tunnel.ts";
import type { BuiltIn } from "../src/world/hall-plan.ts";
import { type Growth, type Hole, plantAround, type Things } from "../src/world/forest-plants.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { RIDES } from "../src/together/rides.ts";
import { notOwed, type Shown, scenesIn, seconds } from "./scenes-at-moments.ts";
import { openWorld, type World } from "./model/world.ts";
import { depth, eachPoint, firstHit, type Solid, solidFrom } from "./solid.ts";

/** How far from the middle of the line everything stays, by how high it is: the wagon, whoever sits in it and what they hold. An awning is soft. */
const CLEAR = [{ under: 0.03, metres: 0.74, is: "lies" }, { under: 1.7, metres: 0.78, is: "stands" }, { under: 2.4, metres: 0.6, is: "hangs" }, { under: Infinity, metres: 0.5, is: "hangs high" }];
/** Metres that a piece of the wall may be in a thing, and the share of a thing that may be behind the face of the wall. */
const [IN_A_THING, BEHIND] = [0.02, 0.01];
/** A piece of the wall stands at least so near to it. What is nearer to the line lies on the floor, and things stand on that. */
const OF_THE_WALL = 0.12;
/** Whoever looks at a front: how high their eyes are, and how far before it they are. */
const EYES = { high: 1.5, from: 10, to: 1, places: 12 };
const GRID = 0.1;
/** Metres round a front that the wall may have been taken out as well: a block goes as a whole. */
const ROUND_A_FRONT = 1;
/** Metres that the blocks round a hole are off it. */
const EDGE = 0.05;
/** Smallest first: what to try with a scene that stands badly. */
const REPAIRS = { x: 0.35, turn: 0.25, step: 0.05, size: 0.02, smallest: 1.15 };

interface InsideTunnel {
  crowds: Map<unknown, { meshes: { geometry: THREE.BufferGeometry }[] }>;
  builtIn: Map<unknown, (BuiltIn & { side: number })[]>;
  build(hall: unknown): { placed: { part: string; matrix: THREE.Matrix4; isOnlyInk?: boolean }[] };
}
let world: World;
beforeAll(async () => {
  world = await openWorld();
});
const clearOf = (y: number) => CLEAR.find(({ under }) => y < under)!;
const isIn = ({ from, to, up, deep }: BuiltIn, hall: number, wall: number, { x, y, z }: THREE.Vector3): boolean => {
  const into = -z - hall * HALL_LENGTH;
  return into >= from && into <= to && y <= up && Math.abs(x) <= wall + deep;
};

function wrongWith(scene: Shown, tunnel: Tunnel): string[] {
  const inside = tunnel as unknown as InsideTunnel;
  const { wall } = tunnel.style;
  const fronts = (inside.builtIn.get(tunnel.halls[scene.hall]) ?? []).filter(({ side }) => side === scene.side);
  const wrong: string[] = [];
  const nearest = new Map<string, number>();
  const shares = new Map<string, [behind: number, all: number, deepest: number]>();
  const back = new THREE.Box3();
  const skin = new Map<string, THREE.Vector3>();
  for (const second of seconds()) {
    scene.goTo(second);
    for (const part of [...scene.parts(), ...scene.ducks(), ...scene.wings()]) {
      const share = shares.get(part.name) ?? [0, 0, 0];
      shares.set(part.name, share);
      eachPoint(part, (at) => {
        const x = Math.abs(at.x);
        const { metres, is } = clearOf(at.y);
        if (x < metres) nearest.set(`${part.name} ${is}`, Math.min(x, nearest.get(`${part.name} ${is}`) ?? x));
        const isBehind = x > wall && !fronts.some((front) => isIn(front, scene.hall, wall, at));
        share[0] += Number(isBehind);
        share[1]++;
        if (x > wall) back.expandByPoint(at);
        if (isBehind) share[2] = Math.max(share[2], x - wall);
        const own = scene.group.worldToLocal(at.clone());
        skin.set(own.toArray().map((metre) => Math.round(metre / 0.03)).join(), own);
      });
    }
  }
  for (const [what, metres] of nearest) wrong.push(`${what} ${metres.toFixed(2)} m from the line`);
  const behind = [...shares].filter(([, [some, all]]) => some > all * BEHIND);
  for (const [name, [some, all, deepest]] of behind) wrong.push(`${((some / all) * 100).toFixed(0)}% of ${name} up to ${deepest.toFixed(2)} m behind the wall`);
  if (behind.length) wrong.push(`or build it in: builtIn: { from: ${tenth(-back.max.z - scene.hall * HALL_LENGTH, Math.floor)}, to: ${tenth(-back.min.z - scene.hall * HALL_LENGTH, Math.ceil)}, up: ${tenth(back.max.y, Math.ceil)}, deep: ${tenth(Math.max(Math.abs(back.min.x), Math.abs(back.max.x)) - wall, Math.ceil)} }`);
  if (nearest.size || behind.length) wrong.push(smallestRepair(scene, wall, [...skin.values()], fronts));
  const pieces = [scene.hall - 1, scene.hall, scene.hall + 1].flatMap((nth) => (tunnel.halls[nth] ? inside.build(tunnel.halls[nth]).placed : [])).flatMap(({ part, matrix, isOnlyInk }): Solid[] => {
    const geometry = inside.crowds.get(part)?.meshes[0]?.geometry;
    return geometry && !isOnlyInk ? [solidFrom(part, [{ geometry, matrix }])] : [];
  });
  scene.goTo(seconds().at(-1)! + scene.still);
  const parts = scene.parts();
  const blocks = new Map<string, number>();
  for (const piece of pieces) {
    if (Math.min(Math.abs(piece.box.min.x), Math.abs(piece.box.max.x)) < wall - OF_THE_WALL || piece.box.min.x * piece.box.max.x < 0) continue;
    for (const part of parts) {
      const metres = Math.max(depth(part, piece).metres, depth(piece, part).metres);
      if (metres > IN_A_THING) blocks.set(`${piece.name} in ${part.name}`, Math.max(metres, blocks.get(`${piece.name} in ${part.name}`) ?? 0));
    }
  }
  for (const [what, metres] of blocks) wrong.push(`${what} ${metres.toFixed(2)} m`);
  for (const front of fronts) wrong.push(...seenOutOf(front, scene, tunnel, [...parts, ...pieces]));
  return wrong;
}
const tenth = (metres: number, round: (n: number) => number) => (round(metres * 20) / 20).toFixed(2);
const pebble = new THREE.BoxGeometry();
const THINGS: Things = { stone: pebble, otherStone: pebble, log: pebble };
const solidOfGrowth = (name: string, { positions, indices }: Growth) => solidFrom(name, [{ geometry: new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3)).setIndex([...indices]), matrix: new THREE.Matrix4() }]);
/** The earth and the trunks of the wood behind a wall. */
const woodBehind = (holes: readonly Hole[]): Solid[] => holes.map((hole, number) => solidOfGrowth("the wood", plantAround(hole, { neighbours: holes, sunWay: null, number, seed: `${hole.side} ${hole.z}`, things: THINGS }).always.solids));
/** Out into the open, that is: into the forest is what a hole in the wall is for. */
function seenOutOf({ from, to, up, deep }: BuiltIn, { hall, side }: Shown, { style: { wall }, openings }: Tunnel, solids: readonly Solid[]): string[] {
  const near = solids.filter(({ box }) => box.min.z < -hall * HALL_LENGTH + 5 && box.max.z > -(hall + 1) * HALL_LENGTH - 5);
  const start = -hall * HALL_LENGTH;
  let [out, all] = [0, 0];
  const [where, beside] = [new THREE.Box2(), new THREE.Box2()];
  const holes = openings.filter((hole) => hole.side === side);
  const wood = woodBehind(holes.filter(({ z }) => Math.abs(z - start + HALL_LENGTH / 2) < HALL_LENGTH * 1.5));
  const isHole = ({ y, z }: THREE.Vector3) => holes.some((hole) => Math.abs(hole.z - z) <= hole.width / 2 + EDGE && Math.abs(hole.y - y) <= hole.height / 2 + EDGE);
  for (let place = 0; place < EYES.places; place++) {
    const eye = new THREE.Vector3(0, EYES.high, start - from + EYES.from + ((EYES.to - EYES.from) * place) / (EYES.places - 1));
    for (let into = from - ROUND_A_FRONT; into <= to + ROUND_A_FRONT; into += GRID)
      for (let y = GRID / 2; y <= up + ROUND_A_FRONT; y += GRID) {
        const at = new THREE.Vector3(side * wall, y, start - into);
        const look = at.clone().sub(eye).normalize();
        const metres = firstHit(near, eye, look);
        const leaves = at.clone().addScaledVector(look, deep / Math.abs(look.x)), isOut = isHole(at) || isHole(leaves);
        if (metres < Infinity && !isOut && firstHit(wood, at, look) < metres - at.distanceTo(eye)) beside.expandByPoint(new THREE.Vector2(into, y));
        if (into < from || into > to || y > up) continue;
        all++;
        if (metres < Infinity || isOut) continue;
        out++;
        where.expandByPoint(new THREE.Vector2(into, y));
      }
  }
  const at = ({ min, max }: THREE.Box2) => `at ${min.x.toFixed(1)}..${max.x.toFixed(1)} into the hall, ${min.y.toFixed(1)}..${max.y.toFixed(1)} up`;
  return [...(beside.isEmpty() ? [] : [`the wood comes in beside the front, ${at(beside)}`]), ...(out ? [`${out} of ${all} looks go past the front into the open, ${at(where)}`] : [])];
}
/** Along the hall, then towards the line, then smaller: the first that is enough, counted in steps. */
function smallestRepair({ group, side }: Shown, wall: number, skin: readonly THREE.Vector3[], fronts: readonly BuiltIn[]): string {
  const [x, turn, size] = [Math.abs(group.position.x), Math.abs(group.rotation.y), group.scale.x];
  const at = new THREE.Vector3();
  const isEnough = (x: number, turn: number, size: number) => {
    let behind = 0;
    const [cos, sin] = [Math.cos(-side * turn) * size, Math.sin(-side * turn) * size];
    for (const own of skin) {
      at.set(side * x + own.x * cos + own.z * sin, own.y * size, own.z * cos - own.x * sin);
      if (Math.abs(at.x) < clearOf(at.y).metres) return false;
      if (!fronts.length && Math.abs(at.x) > wall + 0.01) behind++;
    }
    return behind < skin.length * BEHIND;
  };
  const moves = Array.from({ length: (REPAIRS.x / REPAIRS.step) * 2 + 1 }, (_, i) => Math.ceil(i / 2) * (i % 2 ? 1 : -1) * REPAIRS.step);
  for (let smaller = 0; smaller === 0 || size - smaller >= Math.min(size, REPAIRS.smallest); smaller += REPAIRS.size)
    for (let less = 0; less <= Math.min(turn, REPAIRS.turn) + 0.001; less += REPAIRS.step)
      for (const move of moves) if (isEnough(x + move, turn - less, size - smaller)) return `x: ${(x + move).toFixed(2)}, turn: ${(turn - less).toFixed(2)}, size: ${(size - smaller).toFixed(2)} is enough`;
  return `no small move of x: ${x.toFixed(2)}, turn: ${turn.toFixed(2)}, size: ${size.toFixed(2)} is enough`;
}
test.each(RIDES)("%s: every scene has room between the line and the wall", async (look) => {
  const ride = await world.ride(look);
  const wrong = scenesIn(look, ride).flatMap((scene) => {
    const says = wrongWith(scene, ride.tunnel);
    return says.length ? [{ scene, says: says.join("; ") }] : [];
  });
  ride.dispose();
  expect(notOwed("room", look, wrong)).toEqual([]);
}, 60_000);
