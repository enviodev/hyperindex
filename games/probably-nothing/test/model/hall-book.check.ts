// Whether src/ride/hall-book.ts tells the truth: every scene, toy, tray and note of every ride is loaded, posed and measured, and has to be where the book says. And what is only planned has
// to be seen from the seat: the shade that passes the sun, and the pictures in the dust.
import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { type ChapterId, CHAPTERS } from "../../shared/chapters.ts";
import { ENVELOPE_RIDES, EnvelopeStory } from "../../src/envelope/chapters.ts";
import { bookOf, type Entry, isClaimed, type Kind, NEW_THINGS, type NewThing, type Side } from "../../src/ride/hall-book.ts";
import { Ride, type Trip } from "../../src/ride/ride.ts";
import { stopsOf } from "../../src/ride/stops.ts";
import type { Tale } from "../../src/ride/tale.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { type DaylightChapter, HOURS, lightWay, PASSAGES } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import type { Opening } from "../../src/world/hall-plan.ts";
import { line } from "../../src/world/line.ts";
import { landingOf } from "../../src/world/sunbeams.ts";
import { Picture } from "./eye.ts";
import { play } from "./play.ts";
import { openWorld, PICTURE, SCREENS, type World } from "./world.ts";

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
    for (const { side, into, y, height } of tunnel.build(hall).showpieces) add("a print", new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(side * (tunnel.style.wall - 0.05), y, -hall.index * HALL_LENGTH - into), new THREE.Vector3(0.02, height * 0.95, height)), "print");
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

const SIDES: readonly (Side | undefined)[] = [undefined, -1, 0, 1];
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
    claimedByOnlyOne: halls.flatMap((hall) => SIDES.filter((side) => isClaimed(book, hall, side) !== ride.isClaimed(hall, side)).map((side) => `${hall} ${side}`)),
    loose: book.filter(({ kind }) => kind === "looseToy").map(({ hall, side, x, into }) => `${hall} ${(side * (x[0] + x[1]) / 2).toFixed(2)} ${((into[0] + into[1]) / 2).toFixed(2)}`).sort(),
  }).toEqual({ out: [], missing: [], claimedByOnlyOne: [], loose: loose.sort() });
  ride.dispose();
});

async function loadRide(id: ChapterId, look: string, options: { tale?: Tale; trip?: Trip }): Promise<Ride> {
  const { services } = world;
  return Ride.load(services, CHAPTERS.find((chapter) => chapter.id === id)!, await services.backend.level(id), look, options);
}
test("in another story among the same scenes, and on a day of its own, the book claims what the ride does", { timeout: 60_000 }, async () => {
  const story = new EnvelopeStory();
  const wrong: string[] = [];
  const compare = (what: string, ride: Ride, book: readonly Entry[]) => {
    for (const hall of ride.tunnel.halls.keys()) for (const side of SIDES) if (isClaimed(book, hall, side) !== ride.isClaimed(hall, side)) wrong.push(`${what} ${hall} ${side}`);
    ride.dispose();
  };
  for (const id of ENVELOPE_RIDES) {
    const tale = story.chapter(id);
    compare(id, await loadRide(id, id, { tale }), bookOf(id, { tale }));
  }
  const ending: Trip["ending"] = { stopShort: 5, start() {}, update() {}, arrive: async () => {} };
  compare("a day", await loadRide("peg", "day", { trip: { look: "peg", sun: "peg", lines: [], notes: [], way: [], ending, teaches: false } }), bookOf("day"));
  expect(wrong).toEqual([]);
});

// ---- What is planned, from the seat ----

const THIRD_SCREEN = { width: 844, height: 390, isTouched: true };
/** How long the shade takes, how long it has been quiet by then, and what of its opening is in the picture at least. */
const SHADE = { seconds: 4, quiet: 0.5, share: 0.2 };
/** Beside whichever hole of its hall is seen best. A hole that is further off than this is a dot. */
const SEEN_WITHIN = 26;
const EVERY = 8;
/** One look at a hole on the way. */
interface Look {
  second: number;
  /** In halls from the start. */
  wagon: number;
  isSeen: boolean;
  isQuiet: boolean;
  hasJob: boolean;
}
/** Where the wagon is when the shade can begin: from there on the hole is in the picture until it is over, nobody has just spoken, and there is nothing to do. */
function canBegin(looks: readonly Look[]): number[] {
  return looks.flatMap(({ second, wagon }, i) => {
    const before = looks.slice(0, i + 1).filter((look) => look.second > second - SHADE.quiet);
    const during = looks.slice(i).filter((look) => look.second <= second + SHADE.seconds);
    const isWhole = looks.at(-1)!.second >= second + SHADE.seconds && looks[0]!.second <= second - SHADE.quiet;
    return isWhole && before.every(({ isQuiet }) => isQuiet) && during.every(({ isSeen, hasJob }) => isSeen && !hasJob) ? [wagon] : [];
  });
}
/** Plays as far as the hall and looks at each of its holes on the way. */
async function looksAt(id: RideId, hall: number, size: (typeof SCREENS)["phone"] | typeof THIRD_SCREEN | (typeof SCREENS)["computer"]): Promise<Look[][]> {
  const here = await openWorld({ size });
  const ride = await here.ride(id);
  const holes = ride.tunnel.openings.filter((hole) => hole.hall === hall && hole.side !== 0);
  const looks: Look[][] = holes.map(() => []);
  let pictures = 0;
  let isOver = false;
  await play(here, ride, "does it", { seconds: 60, each: () => {
    if (isOver || pictures++ % EVERY || -ride.z < (hall - 2) * HALL_LENGTH) return;
    if (-ride.z > (hall + 1) * HALL_LENGTH) return void ((isOver = true), ride.onDone?.({} as never));
    const picture = new Picture(ride.scene, here.services.gfx.camera, { height: 108 });
    for (const [i, { x, y, z, width, height }] of holes.entries()) {
      let seen = 0;
      for (const up of [-0.44, -0.22, 0, 0.22, 0.44]) for (const along of [-0.44, -0.22, 0, 0.22, 0.44]) if (picture.sees(new THREE.Vector3(x, y + up * height, z + along * width), 0.5)) seen++;
      looks[i]!.push({ second: here.second, wagon: -ride.z / HALL_LENGTH, isSeen: seen / 25 >= SHADE.share && ride.z - z < SEEN_WITHIN, isQuiet: !here.services.talk.busy, hasJob: Boolean(ride.quests.current) });
    }
  } });
  ride.dispose();
  return looks;
}
const SHADE_SCREENS = { ...SCREENS, "on its side": THIRD_SCREEN };
const shade = NEW_THINGS.merge.find(({ begins }) => begins) as NewThing & { begins: readonly [number, number] };

test("the shade that passes the sun is in the first hall where one can see it all, and neither jpegs nor defi is that one", async () => {
  const elsewhere = { jpegs: (await looksAt("jpegs", 4, SCREENS.computer)).flatMap(canBegin), defi: (await looksAt("defi", 4, SCREENS.phone)).flatMap(canBegin) };
  const isWhole: Record<string, boolean> = {};
  for (const [name, size] of Object.entries(SHADE_SCREENS)) {
    // All the way through its window one hole or the other has it.
    isWhole[name] = (await looksAt("merge", shade.hall, size)).some((looks) => {
      const begins = canBegin(looks);
      const inWindow = looks.map(({ wagon }) => wagon).filter((at) => at >= shade.begins[0] && at <= shade.begins[1]);
      return inWindow.length > 0 && inWindow.every((at) => begins.includes(at));
    });
  }
  expect({ elsewhere, isWhole }).toEqual({ elsewhere: { jpegs: [], defi: [] }, isWhole: { computer: true, phone: true, "on its side": true } });
}, 600_000);

/** How long a picture in the dust takes, from how near it can be read, and how much of it has to be free of whatever stands before it once the driver has looked up. */
const DUST = { seconds: 7, from: 3, to: 8, share: 0.9, looksUp: 2.5 };
const pictures = RIDES.flatMap((id) => NEW_THINGS[id].filter(({ what }) => what.endsWith("in the dust")).map((thing) => ({ id, thing })));

test.for(pictures)("$thing.what of $id is whole on an upright phone for as long as it takes, from where the wagon stands", { timeout: 120_000 }, async ({ id, thing }) => {
  const here = await openWorld({ size: SCREENS.phone });
  const ride = await here.ride(id);
  const middle = new THREE.Vector3(thing.side * (thing.x[0] + thing.x[1]) / 2, (thing.y[0] + thing.y[1]) / 2, -thing.hall * HALL_LENGTH - (thing.into[0] + thing.into[1]) / 2);
  const way = lightWay(HOURS[PASSAGES[id as DaylightChapter].from]);
  /** Metres from its middle to the middle of the nearest beam. */
  const besideTheBeam = Math.min(...ride.tunnel.openings.filter(({ hall }) => hall === thing.hall).map((hole) => new THREE.Line3(new THREE.Vector3(hole.x, hole.y, hole.z), landingOf(hole, way).at).closestPointToPoint(middle, true, new THREE.Vector3()).distanceTo(middle)));
  const half = (thing.y[1] - thing.y[0]) / 2;
  let most = 0;
  for (const stop of stopsOf(id).filter(({ z }) => z - middle.z > DUST.from && z - middle.z < DUST.to)) {
    ride.skipTo(Math.floor(-stop.z / HALL_LENGTH));
    ride.z = stop.z;
    ride.brakes.set("the check", 0);
    let whole = 0;
    let seconds = 0;
    await here.step(ride, DUST.looksUp + DUST.seconds + 1, () => {
      seconds += PICTURE;
      const { camera } = here.services.gfx;
      const metres = ride.z - middle.z;
      const spots = [-1, -0.5, 0, 0.5, 1].flatMap((x) => [-1, -0.5, 0, 0.5, 1].map((y) => new THREE.Vector3(middle.x + x * half * 0.95, middle.y + y * half * 0.95, middle.z)));
      const isInside = spots.every((spot) => {
        const { x, y, z } = line.toWorld(spot.clone()).project(camera);
        return Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1;
      });
      const isLookedAt = seconds > DUST.looksUp && Math.round(seconds / PICTURE) % 30 === 0;
      const isFree = !isLookedAt || spots.filter(((picture) => (spot) => picture.sees(spot, 0.1))(new Picture(ride.scene, camera, { height: 200 }))).length >= DUST.share * spots.length;
      whole = isInside && isFree && metres > DUST.from && metres < DUST.to ? whole + PICTURE : 0;
      most = Math.max(most, whole);
    });
  }
  ride.dispose();
  expect({ isInTheBeam: besideTheBeam < 0.1, isWholeForLongEnough: most >= DUST.seconds, isOffTheFloor: thing.y[0] > 0.1 }).toEqual({ isInTheBeam: true, isWholeForLongEnough: true, isOffTheFloor: true });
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
  /** A hole that is seen for so long in a quiet hall. */
  const seenFor = (seconds: number): number => canBegin(Array.from({ length: 80 }, (_, i): Look => ({ second: i / 4, wagon: i / 40, isSeen: i / 4 >= 5 && i / 4 <= 5 + seconds, isQuiet: true, hasJob: false }))).length;
  expect({
    aMetreOut: pushed(1).length, justTooFar: pushed(LOOSE * 1.2).length, justInside: pushed(LOOSE * 0.8).length,
    jarInPlace: jarAt(LOOSE * 0.8) > 0, jarBeside: jarAt(LOOSE * 1.2) > 0, noJar: jarAt(null) > 0,
    hardlySeen: seenFor(1), justTooShort: seenFor(SHADE.seconds / 1.2), longEnough: seenFor(SHADE.seconds * 1.25) > 0,
  }).toEqual({ aMetreOut: 1, justTooFar: 1, justInside: 0, jarInPlace: false, jarBeside: true, noJar: true, hardlySeen: 0, justTooShort: 0, longEnough: true });
});
