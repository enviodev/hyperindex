// Whether src/ride/hall-book.ts tells the truth: every scene, toy, tray and note of every ride is loaded, posed and measured, and has to be where the book says.
import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { bookOf, type Entry, isClaimed, type Kind, NEW_THINGS, type NewThing } from "../../src/ride/hall-book.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import type { Opening } from "../../src/world/hall-plan.ts";
import { openWorld, PICTURE, type World } from "./world.ts";

/** Metres that a thing may reach out of its box. */
const LOOSE = 0.05;
/** How wide and tall somebody is, as a share of their size. */
const BODY = { half: 0.36, tall: 1 };
/** Seconds that each scene is watched for, and between two looks at it. */
const WATCHED = { seconds: 16, every: 0.4 };

// ---- What stands on a ride ----

/** What the check has to get at, and the game keeps to itself. */
interface Inside {
  sights: readonly { hall: number; group: THREE.Group; since: number | null; update(dt: number): void }[];
  people: { begin(): void; end(): void; drawn: readonly { root: THREE.Matrix4; size: number }[] };
  littleThing: { group: THREE.Group } | null;
  lyingToys: readonly { stand: THREE.Group; spot: THREE.Group }[];
  temptations: readonly { machine: { group: THREE.Group }; doors?: { group: THREE.Group } }[];
  dressingUp: { stop: { group: THREE.Group } } | null;
  jobs: readonly { id: string; claims: [number, number]; stopAt: number | null; tray?: { group: THREE.Group; arrive(stopAt: number): void; update(dt: number): void } }[];
  setPiece: { group?: THREE.Group; fronts?: THREE.InstancedMesh };
  looseToys: { spots: readonly { hall: number; x: number; z: number }[] };
  tunnel: Pick<Ride["tunnel"], "halls" | "style"> & { pins: ReadonlyMap<unknown, readonly { mesh: THREE.Object3D }[]>; build(hall: Ride["hall"]): { openings: readonly Opening[]; placed: readonly { part: string; matrix: THREE.Matrix4 }[]; showpieces: readonly { side: -1 | 1; into: number; y: number; height: number }[] } };
  z: number;
}
const inside = (ride: Ride): Inside => ride as unknown as Inside;

/** Something that was found on a ride, with the box round all of it, in line space. */
interface Found {
  kinds: readonly Kind[];
  what: string;
  box: THREE.Box3;
}
const vertex = new THREE.Vector3();
const place = new THREE.Matrix4();
/** Every corner of everything that is on show in `root`. A shadow on the floor is no thing. */
function boxOf(...roots: THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverseVisible((node) => {
      if (!(node instanceof THREE.Mesh) || /contact/.test(node.name)) return;
      const corners = (node.geometry as THREE.BufferGeometry).getAttribute("position");
      if (!corners) return;
      for (let i = 0; i < (node instanceof THREE.InstancedMesh ? node.count : 1); i++) {
        place.copy(node.matrixWorld);
        if (node instanceof THREE.InstancedMesh) {
          node.getMatrixAt(i, place);
          place.premultiply(node.matrixWorld);
        }
        for (let corner = 0; corner < corners.count; corner++) box.expandByPoint(vertex.fromBufferAttribute(corners, corner).applyMatrix4(place));
      }
    });
  }
  return box;
}

const show = <T extends THREE.Object3D>(group: T): T => ((group.visible = true), group);
/** What is new is found by its name: the group of whoever builds it is called what `NEW_THINGS` calls it. Light has no edges to measure. */
const newOnes = (scene: THREE.Object3D, things: readonly NewThing[]): Found[] =>
  things.filter(({ isBuilt, isLight }) => isBuilt && !isLight).flatMap(({ what }) => scene.getObjectsByProperty("name", what).map((group): Found => ({ kinds: ["newThing"], what, box: boxOf(show(group)) })));

function findAll(ride: Ride, id: RideId): Found[] {
  const { sights, people, littleThing, lyingToys, temptations, dressingUp, jobs, setPiece, tunnel } = inside(ride);
  const found = newOnes(ride.scene, NEW_THINGS[id]);
  /** One for each hall that it goes through, if it is longer than one. */
  const add = (what: string, box: THREE.Box3, ...kinds: Kind[]) => {
    if (box.isEmpty()) return;
    const [first, last] = [-box.max.z, -box.min.z].map((z) => Math.floor(z / HALL_LENGTH)) as [number, number];
    if (last - first < 2) return void found.push({ kinds, what, box });
    for (let hall = first; hall <= last; hall++) found.push({ kinds, what, box: box.clone().intersect(new THREE.Box3(new THREE.Vector3(-99, -99, -(hall + 1) * HALL_LENGTH), new THREE.Vector3(99, 99, -hall * HALL_LENGTH))) });
  };
  for (const sight of sights) {
    const box = new THREE.Box3();
    ride.z = sight.group.position.z + 6;
    sight.since = 0;
    for (let second = 0; second < WATCHED.seconds; second += WATCHED.every) {
      people.begin();
      sight.update(WATCHED.every);
      people.end();
      box.union(boxOf(sight.group));
      for (const { root, size } of people.drawn) for (const side of [-1, 1]) box.expandByPoint(vertex.setFromMatrixPosition(root).add(new THREE.Vector3(side * BODY.half * size, side > 0 ? BODY.tall * size : 0, side * BODY.half * size)));
    }
    sight.since = null;
    add("the scene", box, "scene");
  }
  if (littleThing) add("the little thing", boxOf(show(littleThing.group)), "little");
  for (const { stand, spot } of lyingToys) add("the forgotten toy", boxOf(show(stand), show(spot)), "artifact");
  for (const { machine, doors } of temptations) {
    add("what tempts", boxOf(show(machine.group)), "temptation");
    if (doors) add("the polite doors", boxOf(show(doors.group)), "temptation");
  }
  if (dressingUp) add("the mirror", boxOf(show(dressingUp.stop.group)), "mirror");
  for (const { tray, stopAt } of jobs) {
    if (!tray || stopAt === null) continue;
    tray.arrive(stopAt);
    for (let i = 0; i < 90; i++) tray.update(PICTURE);
    // Its strings go up to the roof, and what isn't needed yet waits far off.
    add("the tray", boxOf(show(tray.group)).intersect(new THREE.Box3(new THREE.Vector3(-9, -9, stopAt - HALL_LENGTH / 2), new THREE.Vector3(9, 3, stopAt))), "job");
  }
  if (setPiece.fronts) {
    const shop = setPiece.fronts.geometry.boundingBox ?? (setPiece.fronts.geometry.computeBoundingBox(), setPiece.fronts.geometry.boundingBox!);
    for (let i = 0; i < setPiece.fronts.count; i++) {
      setPiece.fronts.getMatrixAt(i, place);
      add("a shop", shop.clone().applyMatrix4(place), "street");
    }
  }
  for (const { part, matrix } of tunnel.halls.flatMap((hall) => tunnel.build(hall).placed)) if (part === "mug" && vertex.setFromMatrixPosition(matrix).y < 0.2) add("the mug", new THREE.Box3().setFromCenterAndSize(vertex, new THREE.Vector3(0.15, 0, 0.15)), "print");
  for (const hall of tunnel.halls) {
    for (const { mesh } of tunnel.pins.get(hall) ?? []) add(`the note`, boxOf(show(mesh)), "print");
    for (const { data, position } of hall.records) if (data.kind === "envelope") add("the envelope", new THREE.Box3().setFromCenterAndSize(position, new THREE.Vector3(0.1, 0.1, 0.3)), "envelope");
    for (const { side, into, y, height } of tunnel.build(hall).showpieces) add("a print", new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(side * (tunnel.style.wall - 0.05), y, -hall.index * HALL_LENGTH - into), new THREE.Vector3(0.02, height * 0.95, height)), "print", "newThing");
  }
  return found;
}
/** Metres that something reaches out of the box that is meant for it, and Infinity if there is none. */
function reachesOut({ kinds, box: { min, max } }: Found, book: readonly Entry[]): number {
  return Math.min(Infinity, ...book.filter(({ kind }) => kinds.includes(kind)).map(({ hall, side, into, x, y }) => {
    const [left, right] = side === -1 ? [-x[1], -x[0]] : x;
    const start = -hall * HALL_LENGTH;
    return Math.max(left - min.x, max.x - right, y[0] - min.y, max.y - y[1], start - into[1] - min.z, max.z - (start - into[0]));
  }));
}
const outOfTheirBoxes = (found: readonly Found[], book: readonly Entry[]): string[] =>
  found.filter((one) => reachesOut(one, book) > LOOSE).map((one) => {
    const { min, max } = one.box;
    const hall = Math.floor(-max.z / HALL_LENGTH);
    const [from, to] = [-max.z - hall * HALL_LENGTH, -min.z - hall * HALL_LENGTH];
    return `${one.what} in hall ${hall} is at ${from.toFixed(2)} to ${to.toFixed(2)} m, x ${min.x.toFixed(2)} to ${max.x.toFixed(2)}, y ${min.y.toFixed(2)} to ${max.y.toFixed(2)}: ${reachesOut(one, book).toFixed(2)} m out of its box`;
  });
/** What the book says is there, and nobody has found. */
const missing = (found: readonly Found[], book: readonly Entry[], kinds: readonly Kind[]): string[] => book.filter((one) => one.isBuilt && !one.isLight && kinds.includes(one.kind) && !found.some((thing) => reachesOut(thing, [one]) <= LOOSE)).map(({ owner, hall }) => `${owner} in hall ${hall}`);

const FOUND_ONCE: readonly Kind[] = ["scene", "artifact", "little", "mirror", "envelope", "print", "street", "newThing"];

let world: World;
beforeAll(async () => {
  world = await openWorld();
});
const found = new Map<RideId, Found[]>();

test.for(RIDES)("on %s the book tells the truth", { timeout: 60_000 }, async (id) => {
  const ride = await world.ride(id);
  const book = bookOf(id, { hashes: ride.tunnel.halls.map(({ data }) => data.hash) });
  const halls = ride.tunnel.halls.map((_, hall) => hall);
  const loose = inside(ride).looseToys.spots.map(({ hall, x, z }) => `${hall} ${x.toFixed(2)} ${(-z - hall * HALL_LENGTH).toFixed(2)}`);
  const all = findAll(ride, id);
  found.set(id, all);
  expect({
    out: outOfTheirBoxes(all, book),
    missing: missing(all, book, FOUND_ONCE).filter((what) => Number(what.split(" ").at(-1)) < halls.length),
    loose: book.filter(({ kind }) => kind === "looseToy").map(({ hall, side, x, into }) => `${hall} ${(side * (x[0] + x[1]) / 2).toFixed(2)} ${((into[0] + into[1]) / 2).toFixed(2)}`).sort(),
  }).toEqual({ out: [], missing: [], loose: loose.sort() });
  ride.dispose();
});

test("what is built after all has its side of the hall for itself, in the ride and in the walls of it", { timeout: 60_000 }, async () => {
  const book = bookOf("kitties");
  const planned = book.find(({ kind, needs, isBuilt, hall, side }) => kind === "newThing" && needs === "side" && !isBuilt && !isClaimed(book, hall, side))!;
  const { hall, side } = planned;
  planned.isBuilt = true;
  const ride = await world.ride("kitties");
  const claimed = { inTheRide: ride.isClaimed(hall, side), inItsWalls: ride.tunnel.halls[hall]!.claimed };
  planned.isBuilt = false;
  expect(claimed).toEqual({ inTheRide: true, inItsWalls: true });
  ride.dispose();
});

test("the check sees what is wrong, and leaves alone what is not", () => {
  const book = bookOf("genesis");
  const toy = found.get("genesis")!.find(({ kinds }) => kinds.includes("artifact"))!;
  /** The toy, pushed towards the shelves until it reaches so many metres out of its box. */
  const pushed = (metres: number): string[] => {
    const lies = book.find(({ kind }) => kind === "artifact")!;
    return outOfTheirBoxes([{ ...toy, box: toy.box.clone().translate(new THREE.Vector3(-lies.x[1] - metres - toy.box.min.x, 0, 0)) }], book);
  };
  /** A jar that is agreed on for 4 to 5 m into the hall, and what is said of it when somebody has put one there, so many metres further on. */
  const jar: NewThing = { what: "a jar", hall: 0, side: 1, into: [4, 5], x: [1, 2], y: [0, 1], isBuilt: true };
  const jarAt = (further: number | null): number => {
    const scene = new THREE.Scene();
    const group = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
    group.name = jar.what;
    if (further !== null) scene.add(group);
    group.position.set(1.5, 0.5, -4.5 - (further ?? 0));
    const itsBook: Entry[] = [{ owner: jar.what, kind: "newThing", needs: "side", asks: false, isLight: false, isBuilt: true, hall: 0, side: 1, into: jar.into, x: jar.x, y: jar.y }];
    const there = newOnes(scene, [jar]);
    return outOfTheirBoxes(there, itsBook).length + missing(there, itsBook, FOUND_ONCE).length;
  };
  expect({
    aMetreOut: pushed(1).length, justTooFar: pushed(LOOSE * 1.2).length, justInside: pushed(LOOSE * 0.8).length,
    jarInPlace: jarAt(LOOSE * 0.8) > 0, jarBeside: jarAt(LOOSE * 1.2) > 0, noJar: jarAt(null) > 0,
  }).toEqual({ aMetreOut: 1, justTooFar: 1, justInside: 0, jarInPlace: false, jarBeside: true, noJar: true });
});
