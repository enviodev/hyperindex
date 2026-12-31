// Toys to throw: where they lie, and where they end up.
import { readFileSync } from "node:fs";
import * as CANNON from "cannon-es";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test } from "vitest";
import { MORNING_HALLS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { Random } from "../src/engine/math.ts";
import { type Spot, TOY_RADIUS } from "../src/play/loose.ts";
import { PairsThatMove, Physics, type Surroundings, throwTo } from "../src/play/physics.ts";
import { APART, bookOf, gapOf, looseToysOn, SAD } from "../src/ride/hall-book.ts";
import { QUIET_RIDES } from "../src/ride/looks-of-rides.ts";
import { stopsOf } from "../src/ride/stops.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => line.off());

/** The boxes of a ride as they are shipped. */
function hashesOf(ride: RideId): string[] {
  const { blocks } = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  return (ride === "morning" ? blocks.slice(-MORNING_HALLS) : blocks).map(({ hash }) => hash);
}
const toysOf = (ride: RideId): readonly Spot[] => looseToysOn(ride, bookOf(ride), hashesOf(ride));
const HALF_WAGON = 0.68;

test("every ride has something to throw, five on an ordinary one and two where people lost what they had, and the first in the first three halls", () => {
  const rides = RIDES.map((ride) => ({ ride, spots: toysOf(ride) }));
  expect(rides.map(({ ride, spots }) => [ride, spots.length, spots[0]!.hall <= 2])).toEqual(RIDES.map((ride) => [ride, QUIET_RIDES.includes(ride) ? 2 : 5, true]));
});

test("no toy lies in anything, on the rails, next to another, or where it is sad, and no two of a kind come one after the other", () => {
  const wrong = RIDES.flatMap((ride) => {
    const book = bookOf(ride).filter(({ isLight, owner, kind }) => !isLight && owner !== "the red ball" && kind !== "job");
    const spots = toysOf(ride);
    return spots.flatMap(({ hall, x, z, toy }, i) => {
      const into = -z - hall * HALL_LENGTH;
      const it = { hall, side: Math.sign(x) as -1 | 1, into: [into - TOY_RADIUS, into + TOY_RADIUS] as const, x: [Math.abs(x) - TOY_RADIUS, Math.abs(x) + TOY_RADIUS] as const, y: [0, 0.4] as const };
      const before = spots[i - 1];
      return [
        ...book.filter((one) => gapOf(one, it) < APART).map(({ owner }) => `${ride}: ${toy} in hall ${hall} is at ${owner}`),
        ...(Math.abs(x) - 0.12 < 0.86 - 1e-9 || Math.abs(x) - TOY_RADIUS < HALF_WAGON ? [`${ride}: ${toy} in hall ${hall} is on the rails`] : []),
        ...(SAD[ride]?.includes(hall) ? [`${ride}: ${toy} is in hall ${hall}, where it is sad`] : []),
        ...(before && before.z - z < 8 ? [`${ride}: ${toy} in hall ${hall} is ${(before.z - z).toFixed(1)} m from the last one`] : []),
        ...(before?.toy === toy ? [`${ride}: ${toy} comes twice`] : []),
      ];
    });
  });
  expect(wrong).toEqual([]);
});

test("one toy of every ordinary ride lies across from a scene, two to four metres before it, and in reach from where it is seen", () => {
  const without = RIDES.filter((ride) => !QUIET_RIDES.includes(ride)).filter((ride) => {
    const scenes = bookOf(ride).filter(({ kind, side }) => kind === "scene" && side !== 0);
    const stops = stopsOf(ride);
    return !toysOf(ride).some(({ x, z }) => scenes.some(({ hall, side, into: [from, to] }) => {
      const before = z + hall * HALL_LENGTH + (from + to) / 2;
      const stop = stops.find(({ id }) => id === `scene ${hall}`);
      return side !== Math.sign(x) && before >= 1.9 && before <= 4.1 && stop !== undefined && stop.z - z <= 4.2;
    }));
  });
  expect(without).toEqual([]);
});

test("the red ball always lies at the same place, whatever the boxes are, and all the others where these say", () => {
  const book = bookOf("genesis");
  const others = hashesOf("dao");
  const [ball, again] = [toysOf("genesis"), looseToysOn("genesis", book, others)].map((spots) => spots.find(({ what }) => what === "the red ball")!);
  expect({ at: [ball!.hall, ball!.x, ball!.z], isAlwaysThere: [again!.toy, again!.x, again!.z], isSame: toysOf("dao") }).toEqual({ at: [1, expect.closeTo(1.1), expect.closeTo(-15.5)], isAlwaysThere: [ball!.toy, ball!.x, ball!.z], isSame: toysOf("dao") });
});

// ---- In the air ----

/** Half of each of the five. */
const SHAPES = [["box", 0.1, 0.12, 0.15], ["ball", 0.12, 0.12, 0.12], ["box", 0.1, 0.1, 0.1], ["ball", 0.085, 0.085, 0.085], ["box", 0.125, 0.16, 0.125]] as const;
const toyOf = ([, x, y, z]: (typeof SHAPES)[number], at: THREE.Vector3) => {
  const object = new THREE.Object3D();
  object.userData["box"] = new THREE.Box3(new THREE.Vector3(-x, 0, -z), new THREE.Vector3(x, 2 * y, z));
  object.position.copy(at);
  return object;
};
const DT = 1 / 60;
const PLACES = { wide: { at: new THREE.Vector3(0.43, 0.82, -0.84), size: 1 }, narrow: { at: new THREE.Vector3(0.25, 0.82, -0.82), size: 0.85 } };
const around = (aboard: Surroundings["aboard"]): Surroundings => ({ solidsNear: () => [], ducks: () => [], onDuck: () => {}, sceneBetween: () => null, aboard });
/** GM-9, as src/world/gm9.ts has him. */
const neckOf = ({ at, size }: (typeof PLACES)["wide"]) => at.clone().setY(at.y + 0.367 * size);
const bodiesOf = (place: (typeof PLACES)["wide"], onHit: () => void) => [{ at: neckOf(place), radius: 0.13 * place.size, onHit }, { at: place.at.clone().setY(place.at.y + 0.27 * place.size), radius: 0.12 * place.size, onHit }];

/** Throws one toy, and says how it went for so many seconds. */
function thrown(random: Random, i: number, seconds: number, isAtHim: boolean, isThere = true) {
  const place = i % 2 ? PLACES.wide : PLACES.narrow;
  const speed = [0, 1.5, 3][i % 3]!;
  let hits = 0;
  const bodies = bodiesOf(place, () => void hits++);
  const physics = new Physics({ floorY: 0, halfWidth: 3.1, limit: 24 }, around(() => (isThere ? bodies : [])));
  const shape = SHAPES[i % SHAPES.length]!;
  const from = new THREE.Vector3(random.range(-1.6, 1.6), random.range(0.1, 2.2), -random.range(2.2, 4.5));
  const object = toyOf(shape, from);
  const neck = neckOf(place);
  const flies = random.range(0.35, 1.2);
  const kick = isAtHim ? throwTo(from, neck.clone().setZ(neck.z - speed * flies), flies).add(new THREE.Vector3(random.range(-0.4, 0.4), random.range(-0.4, 0.4), 0)).clampLength(0, 9) : new THREE.Vector3(random.range(-1, 1), random.range(-0.3, 1), random.range(-1, 0.5)).setLength(random.range(1, 9));
  physics.update(DT, 0);
  const loose = physics.add(object, shape[0], 0.3, kick);
  let [z, nearest, rolls, rolled] = [0, Infinity, 0, 0];
  for (let time = DT; time < seconds; time += DT) {
    z -= speed * DT;
    physics.update(DT, z);
    const { position, sleepState } = loose.body;
    nearest = Math.min(nearest, Math.hypot(position.x - neck.x, position.y - neck.y, position.z - z - neck.z));
    rolls = sleepState === 2 ? 0 : rolls + DT;
    rolled = Math.max(rolled, rolls);
  }
  const { x, y, z: ended } = loose.body.position;
  return { hits, nearest, rolls, rolled, isThere: physics.has(loose), at: { x, y, z: ended - z } };
}

test("of 5,000 throws none goes through GM-9 and no toy is lost, however it is thrown at him and however fast he goes", { timeout: 60_000 }, () => {
  const random = new Random(9);
  const all = Array.from({ length: 5000 }, (_, i) => thrown(random, i, 1.4, i % 4 !== 0));
  const without = Array.from({ length: 200 }, (_, i) => thrown(random, i, 1.4, true, false));
  expect({ throughNobody: without.filter(({ nearest }) => nearest < 0.09).length > 5, through: all.filter(({ nearest }) => nearest < 0.09).length, areMostHits: all.filter(({ hits }) => hits > 0).length > 2000, lost: all.filter(({ isThere }) => !isThere).length }).toEqual({ throughNobody: true, through: 0, areMostHits: true, lost: 0 });
});

test("every toy that is thrown lies still within six seconds, also when the wagon has pushed it again, between the walls, and neither on the wagon nor on the line before it once it rolls", { timeout: 60_000 }, () => {
  const random = new Random(4);
  const all = Array.from({ length: 600 }, (_, i) => ({ i, ...thrown(random, i, 11, i % 2 === 0) }));
  const wrong = all.filter(({ i, rolls, rolled, isThere, at: { x, y, z } }) => (z < 18 && !isThere) || rolled > 6 || rolls > 0 || Math.abs(x) > 3.1 || y > 0.4 || (i % 3 !== 0 && Math.abs(x) < HALF_WAGON && z > -2.6 && z < 1.8)).map(({ i, rolled, at, isThere }) => `${i}: rolls for ${rolled}, there ${isThere}, ${[at.x, at.y, at.z].map((value) => value.toFixed(2))}`);
  expect([wrong.length, wrong.slice(0, 15)]).toEqual([0, []]);
});

test("downhill a ball rolls out, too", () => {
  line.lay([{ halls: 6, climb: -12, steady: true }], { banks: false });
  const physics = new Physics({ floorY: 0, halfWidth: 3.1, limit: 24 });
  const loose = physics.add(toyOf(SHAPES[1], new THREE.Vector3(1.4, 0.5, -20)), "ball", 0.25, new THREE.Vector3(0, 1, -4));
  let seconds = 0;
  while (loose.body.sleepState !== 2 && seconds < 20) {
    seconds += DT;
    physics.update(DT, 0);
  }
  expect({ isQuick: seconds < 6, hasRolled: loose.body.position.z < -22 }).toEqual({ isQuick: true, hasRolled: true });
});

test("only pairs in which something moves are looked at, and they are found in the same order as if all were", () => {
  const random = new Random("pairs");
  const world = new CANNON.World();
  const shape = new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5));
  const { DYNAMIC, KINEMATIC, STATIC, SLEEPING } = CANNON.Body;
  for (let i = 0; i < 120; i++) {
    const type = i % 9 === 0 ? DYNAMIC : i % 40 === 1 ? KINEMATIC : STATIC;
    const body = new CANNON.Body({ mass: type === DYNAMIC ? 1 : 0, type, shape, position: new CANNON.Vec3(random.range(-3, 3), random.range(0, 2), random.range(-6, 0)) });
    if (type === DYNAMIC && i % 2) body.sleepState = SLEEPING;
    world.addBody(body);
  }
  let asked = 0;
  const pairsOf = (broadphase: CANNON.Broadphase, count = 0) => {
    const { needBroadphaseCollision } = broadphase;
    broadphase.needBroadphaseCollision = (one, other) => ((asked += count), needBroadphaseCollision.call(broadphase, one, other));
    const [ones, others]: [CANNON.Body[], CANNON.Body[]] = [[], []];
    broadphase.collisionPairs(world, ones, others);
    return ones.map(({ id }, i) => [id, others[i]!.id]);
  };
  const usual = pairsOf(new CANNON.NaiveBroadphase());
  expect({ pairs: pairsOf(new PairsThatMove(), 1), areThereAny: usual.length > 20, isFew: asked < 120 * 119 / 2 / 4 }).toEqual({ pairs: usual, areThereAny: true, isFew: true });
});
