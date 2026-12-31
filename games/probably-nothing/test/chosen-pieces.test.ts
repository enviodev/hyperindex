import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { showEverything } from "../src/engine/gfx.ts";
import { PlainSight } from "../src/ride/plain-sight.ts";
import type { Ride } from "../src/ride/ride.ts";
import type { ChosenPieces, PiecesInSight } from "../src/world/chosen-pieces.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import type { PackedHall, PackedKind } from "../src/world/packed-hall.ts";
import { openWorld, SCREENS, type World } from "./model/world.ts";
import { areAll, SOME_RIDES } from "./shared/some-rides.ts";

// Each picture gets only those pieces of the halls that may be in it. Whether one of them is missing is told by the spheres that they are chosen by, and those are
// held against every corner of every piece where the line has really taken it.

interface Inside {
  sight: PiecesInSight;
  crowds: Map<unknown, ChosenPieces>;
  farCrowds: Map<unknown, ChosenPieces>;
  frames: Map<unknown, ChosenPieces>;
  packed: Map<{ index: number }, { hall: PackedHall }>;
}
interface Crowd {
  meshes: ChosenPieces["meshes"];
  swing: number;
  standing: readonly PackedKind[];
  inLamplight: number;
  inSunlight: number;
  copies: Record<"eye" | "lamps" | "sun", { count: number; matrices: THREE.BufferAttribute; colors: THREE.BufferAttribute | null; extras: THREE.BufferAttribute | null }>;
  forLamps: readonly THREE.InstancedMesh[];
}
const inside = (ride: Ride): Inside => ride.tunnel as unknown as Inside;
const crowdsOf = (ride: Ride): Crowd[] => [inside(ride).crowds, inside(ride).farCrowds, inside(ride).frames].flatMap((crowds) => [...crowds.values()]) as unknown as Crowd[];

let world: World;
beforeAll(async () => void (world = await openWorld({ size: SCREENS.phone })), 60_000);

const UPRIGHT = 832 / 1802;
/** What a driver has before the eyes. */
function eyeAt(z: number, { turned = 0, view = 78, aspect = UPRIGHT }: { turned?: number; view?: number; aspect?: number } = {}): THREE.PerspectiveCamera {
  const [driver, camera] = [0, 1].map(() => new THREE.PerspectiveCamera(view, aspect, 0.03, 900)) as [THREE.PerspectiveCamera, THREE.PerspectiveCamera];
  driver.position.set(0, 1.72, z + 0.55);
  driver.rotation.set(-0.09, turned, 0, "YXZ");
  line.seeThrough(driver, camera);
  return camera;
}
/** Puts the wagon somewhere, with its torch on what is before it. */
function roll(ride: Ride, z: number, dt = 0, aside = 0): void {
  ride.tunnel.update(dt, z);
  ride.cart.update(dt, z, 0, new THREE.Vector3(aside, 1.3, z - 7));
}
/** What three does before it draws. */
function look(ride: Ride, camera: THREE.PerspectiveCamera): void {
  ride.scene.updateMatrixWorld();
  ride.scene.onBeforeRender(null!, null!, null!, null!, null!, null!);
  inside(ride).sight.update(camera);
}
const middleOf = (hall: number) => -(hall + 0.5) * HALL_LENGTH;

/** How many that stand in the halls fit, and how many of those that are drawn. The spheres are their addresses. */
function missing({ standing, copies }: Crowd, which: "eye" | "lamps" | "sun", within: number, touches: (sphere: THREE.Sphere) => boolean): number {
  const drawn = new Map<string, number>(), { matrices, count } = copies[which], sphere = new THREE.Sphere();
  const addressOf = (numbers: ArrayLike<number>, i: number) => `${numbers[i * 16 + 12]} ${numbers[i * 16 + 13]} ${numbers[i * 16 + 14]} ${numbers[i * 16]} ${numbers[i * 16 + 5]} ${numbers[i * 16 + 8]}`;
  for (let i = 0; i < count; i++) drawn.set(addressOf(matrices.array, i), (drawn.get(addressOf(matrices.array, i)) ?? 0) + 1);
  let missed = 0;
  for (const { spheres, matrices: numbers, count } of standing.slice(0, within)) for (let i = 0; i < count; i++) {
    let isIn = false;
    for (let at = (i * spheres!.length) / count; at < ((i + 1) * spheres!.length) / count; at += 4) {
      sphere.center.fromArray(spheres!, at);
      sphere.radius = spheres![at + 3]!;
      isIn ||= touches(sphere);
    }
    if (!isIn) continue;
    const address = addressOf(numbers, i), left = drawn.get(address) ?? 0;
    if (left === 0) missed++;
    else drawn.set(address, left - 1);
  }
  return missed;
}
function missedByEye(ride: Ride, camera: THREE.PerspectiveCamera): number {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return crowdsOf(ride).reduce((sum, crowd) => sum + missing(crowd, "eye", Infinity, (sphere) => frustum.intersectsSphere(sphere)), 0);
}
function missedByTorch(ride: Ride): number {
  const { light } = ride.cart, from = new THREE.Vector3().setFromMatrixPosition(light.matrixWorld), way = new THREE.Vector3().setFromMatrixPosition(light.target.matrixWorld).sub(from).normalize(), to = new THREE.Vector3();
  const touches = ({ center, radius }: THREE.Sphere) => {
    to.copy(center).sub(from);
    const along = to.dot(way), aside = Math.sqrt(Math.max(0, to.lengthSq() - along * along));
    // Behind the lamp its tip is what is nearest.
    const isBehind = aside * Math.sin(light.angle) + along * Math.cos(light.angle) < 0;
    return to.length() < 45 + radius && (isBehind ? to.length() : aside * Math.cos(light.angle) - along * Math.sin(light.angle)) < radius;
  };
  return crowdsOf(ride).reduce((sum, crowd) => (crowd.forLamps.length === 0 ? sum : sum + missing(crowd, "lamps", crowd.inLamplight, touches)), 0);
}

/** Every place of a shape once. */
const cornersOf = (() => {
  const known = new WeakMap<THREE.BufferGeometry, Float64Array>();
  return (geometry: THREE.BufferGeometry): Float64Array => {
    let corners = known.get(geometry);
    if (!corners) {
      const position = geometry.getAttribute("position"), places = new Map<string, readonly number[]>();
      for (let i = 0; i < position.count; i++) places.set(`${position.getX(i)} ${position.getY(i)} ${position.getZ(i)}`, [position.getX(i), position.getY(i), position.getZ(i)]);
      known.set(geometry, (corners = Float64Array.from([...places.values()].flat())));
    }
    return corners;
  };
})();

test("every corner of every piece is in the spheres that it is chosen by, wherever the line has taken it", async () => {
  const out: string[] = [];
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id), seen = new Set<PackedKind>(), corner = new THREE.Vector3(), matrix = new THREE.Matrix4();
    for (const { index } of areAll ? ride.tunnel.halls : ride.tunnel.halls.slice(0, 5)) {
      ride.tunnel.update(0, middleOf(index));
      for (const { standing, meshes, swing } of crowdsOf(ride)) for (const packed of standing) {
        if (seen.has(packed)) continue;
        seen.add(packed);
        for (const { geometry } of meshes) for (let i = 0, corners = cornersOf(geometry); i < packed.count; i++) {
          matrix.fromArray(packed.matrices, i * 16);
          const spheres = packed.spheres!, each = spheres.length / packed.count;
          // The air moves it, too.
          let furthest = -Infinity;
          for (let at = 0; at < corners.length; at += 3) {
            line.toWorld(corner.fromArray(corners, at).applyMatrix4(matrix), corner);
            let outside = Infinity;
            for (let one = i * each; one < (i + 1) * each; one += 4) outside = Math.min(outside, Math.hypot(corner.x - spheres[one]!, corner.y - spheres[one + 1]!, corner.z - spheres[one + 2]!) - spheres[one + 3]!);
            furthest = Math.max(furthest, outside + swing);
          }
          if (furthest > 0) out.push(`${id}, hall ${index}, ${meshes[0]!.parent!.name}: ${furthest.toFixed(4)} m`);
        }
      }
    }
    ride.dispose();
  }
  expect(out).toEqual([]);
}, 200_000);

const TURNS = Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6);
const VIEWS = [84, 78, 62, 40];
test("nothing that can be seen is left out, wherever somebody looks, however fast the head turns, and no shadow of the torch either", async () => {
  const missed: string[] = [];
  const say = (ride: Ride, camera: THREE.PerspectiveCamera, where: string) => {
    const [eye, torch] = [missedByEye(ride, camera), missedByTorch(ride)];
    if (eye + torch > 0) missed.push(`${where}: ${eye} pieces and ${torch} shadows`);
  };
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id);
    for (const { index } of areAll ? ride.tunnel.halls : ride.tunnel.halls.slice(0, 5)) {
      roll(ride, middleOf(index), 0, (index % 3) - 1);
      // Three turns of the twelve in each hall, and another view: all of them come up on every ride.
      for (let i = 0; i < 3; i++) {
        const camera = eyeAt(middleOf(index), { turned: TURNS[(index * 3 + i) % 12]!, view: VIEWS[(index + i) % 4]! });
        look(ride, camera);
        say(ride, camera, `${id}, hall ${index}, turn ${(index * 3 + i) % 12}`);
      }
    }
    // Three radians a second at thirty pictures a second, rolling on at three metres a second, and zooming.
    for (let picture = 0; picture < 40; picture++) {
      const z = middleOf(3) - picture * 0.1, camera = eyeAt(z, { turned: Math.sin(picture / 12) * 1.2 + picture * 0.02, view: 84 - picture });
      roll(ride, z, 1 / 30, Math.sin(picture / 5) * 2);
      look(ride, camera);
      say(ride, camera, `${id}, picture ${picture} of the sweep`);
    }
    ride.dispose();
  }
  expect(missed).toEqual([]);
}, 200_000);

test("a choice is good for a turn of nearly a degree, wherever it was made, and somebody who holds on to it for longer misses something", async () => {
  const ride = await world.ride("genesis"), missed = { still: 0, little: 0, more: 0, far: 0 };
  for (const hall of [1, 2, 3, 4, 5]) for (const ahead of [0, 1.2, 2.5, Math.PI]) {
    const z = middleOf(hall), missedAt = (degrees: number, moved = 0, zoomed = 0) => missedByEye(ride, eyeAt(z + moved, { turned: ahead + THREE.MathUtils.degToRad(degrees), view: 62 + zoomed }));
    ride.tunnel.update(0, z);
    look(ride, eyeAt(z, { turned: ahead, view: 62 }));
    missed.still += missedAt(0);
    // As far as all three may go together before something else is chosen.
    for (const way of [-1, 1]) missed.little += missedAt(way * 0.79, way * 0.11, 0.5);
    missed.more += missedAt(9);
    missed.far += missedAt(60);
  }
  ride.dispose();
  expect({ ...missed, more: missed.more > 0, far: missed.far > missed.more }).toEqual({ still: 0, little: 0, more: true, far: true });
}, 60_000);

/** Everything that has been written since the last time that somebody asked, in kilobytes, as three sends it. */
function whatIsSent(ride: Ride): () => number {
  const versions = new Map<THREE.BufferAttribute, number>(), attributes = () => {
    const all = new Set<THREE.BufferAttribute>();
    ride.tunnel.group.traverse((node) => {
      if (node instanceof THREE.InstancedMesh) for (const attribute of [node.instanceMatrix, node.instanceColor, node.geometry.getAttribute("aExtra")]) if (attribute) all.add(attribute as THREE.BufferAttribute);
    });
    return all;
  };
  return () => {
    let sent = 0;
    for (const attribute of attributes()) {
      if (versions.get(attribute) === attribute.version) continue;
      versions.set(attribute, attribute.version);
      sent += attribute.updateRanges.length > 0 ? attribute.updateRanges.reduce((sum, { count }) => sum + count * 4, 0) : attribute.array.byteLength;
      attribute.clearUpdateRanges();
    }
    return sent / 1024;
  };
}
const trianglesOf = (ride: Ride, which: "eye" | "lamps") => crowdsOf(ride).reduce((sum, { meshes, copies }) => sum + meshes.reduce((triangles, { geometry }) => triangles + (geometry.index ?? geometry.getAttribute("position")).count / 3, 0) * copies[which].count, 0);
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
test("the graphics card gets few triangles, and no border of a hall costs more than any other picture", async () => {
  const table: Record<string, { eye: number; torch: number; kb: number }> = {};
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id), halls = ride.tunnel.halls.map(({ index }) => index), sent = whatIsSent(ride);
    const counts = halls.map((hall) => {
      roll(ride, middleOf(hall));
      look(ride, eyeAt(middleOf(hall)));
      return { eye: trianglesOf(ride, "eye"), torch: trianglesOf(ride, "lamps") };
    });
    roll(ride, 0);
    look(ride, eyeAt(0));
    sent();
    let kb = 0;
    for (let z = 0; z > (areAll ? ride.tunnel.endZ : -2 * HALL_LENGTH); z -= 0.1) {
      roll(ride, z, 1 / 30);
      look(ride, eyeAt(z));
      kb = Math.max(kb, sent());
    }
    table[id] = { eye: Math.round(mean(counts.map(({ eye }) => eye)) / 1000), torch: Math.round(mean(counts.map(({ torch }) => torch)) / 1000), kb: Math.round(kb) };
    ride.dispose();
  }
  if (process.env["SHOW"]) console.table(table);
  expect(Object.entries(table).filter(([, { eye, torch, kb }]) => eye > 290 || torch > 140 || kb > 220)).toEqual([]);
}, 200_000);

test("whoever gets a scene ready has all of it, and the next picture is chosen again", async () => {
  const ride = await world.ride("genesis"), { sight } = inside(ride), sum = () => crowdsOf(ride).reduce((all, { copies }) => ({ eye: all.eye + copies.eye.count, lamps: all.lamps + copies.lamps.count }), { eye: 0, lamps: 0 });
  const all = crowdsOf(ride).reduce((count, { standing }) => count + standing.reduce((many, one) => many + one.count, 0), 0), lit = crowdsOf(ride).reduce((count, { forLamps, standing, inLamplight }) => count + (forLamps.length > 0 ? standing.slice(0, inLamplight).reduce((many, one) => many + one.count, 0) : 0), 0);
  look(ride, eyeAt(0));
  const chosen = sum();
  sight.showAll();
  const shown = sum();
  sight.update(eyeAt(0));
  const again = sum();
  ride.dispose();
  expect({ shown, isLess: chosen.eye < all && chosen.lamps < lit, again }).toEqual({ shown: { eye: all, lamps: lit }, isLess: true, again: chosen });
}, 60_000);

test("whatever stands far down the line is drawn once, too, while a scene is made ready, and then as much as before", async () => {
  const ride = await world.ride("genesis"), hidden = () => {
    let sum = 0;
    inside(ride).sight.traverse(({ visible }) => void (sum += Number(!visible)));
    return sum;
  };
  look(ride, eyeAt(0));
  const before = hidden(), putBack = showEverything(ride.scene), meanwhile = hidden();
  putBack();
  look(ride, eyeAt(0));
  const after = hidden();
  ride.dispose();
  expect({ before: before > 0, meanwhile, after }).toEqual({ before: true, meanwhile: 0, after: before });
}, 60_000);

test("a piece and its shadow are of one shader, or every material of the halls would be compiled twice", async () => {
  const ride = await world.ride("genesis"), hasColors = new Map<THREE.Material, boolean>(), twice = new Set<string>();
  inside(ride).sight.traverse((node) => {
    if (!(node instanceof THREE.InstancedMesh)) return;
    const material = node.material as THREE.Material, has = node.instanceColor !== null;
    if ((hasColors.get(material) ?? has) !== has) twice.add(node.parent!.name);
    hasColors.set(material, has);
  });
  ride.dispose();
  expect([...twice]).toEqual([]);
}, 60_000);

test("whoever knows where the sun gets to has only that throw a shadow, and until then whole halls do", async () => {
  const ride = await world.ride("genesis"), z = middleOf(3), camera = eyeAt(z), sum = () => crowdsOf(ride).reduce((all, { copies }) => all + copies.sun.count, 0);
  const cone = { from: new THREE.Vector3(8, 6, z), way: new THREE.Vector3(-0.8, -0.6, 0), half: 0.3, reach: 40 };
  roll(ride, z);
  look(ride, camera);
  const halls = sum();
  ride.tunnel.chosenFor(cone);
  look(ride, camera);
  const some = sum(), missed = crowdsOf(ride).reduce((all, crowd) => (crowd.copies.sun.count === 0 ? all : all + missing(crowd, "sun", crowd.inSunlight, ({ center, radius }) => center.distanceTo(cone.from) < cone.reach && center.clone().sub(cone.from).angleTo(cone.way) < cone.half && radius > 0)), 0);
  ride.tunnel.chosenFor(null);
  look(ride, camera);
  const again = sum();
  ride.dispose();
  expect({ isLess: some > 0 && some < halls / 2, missed, again }).toEqual({ isLess: true, missed: 0, again: halls });
}, 60_000);

test("a ray meets what stands in the halls, whether or not it is in the picture, and a toy that has been moved is chosen where it is", async () => {
  const ride = await world.ride("genesis"), z = middleOf(3), forward = eyeAt(z);
  roll(ride, z);
  look(ride, forward);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 1.4, z + 8), new THREE.Vector3(-1, 0, 0)), meets = () => ray.intersectObject(inside(ride).sight, true).length;
  const beside = { shown: missedByEye(ride, forward), hits: meets() > 0 };
  const record = ride.tunnel.halls.slice(3, 6).flatMap(({ records }) => records).find(({ thing }) => thing)!, crowd = inside(ride).crowds.get(record.thing) as unknown as Crowd;
  const places = () => Array.from({ length: crowd.copies.eye.count }, (_, i) => crowd.copies.eye.matrices.array[i * 16 + 13]!);
  record.matrix.elements[13]! += 0.5;
  const height = Math.fround(record.matrix.elements[13]!), before = places().includes(height);
  roll(ride, z);
  look(ride, eyeAt(z, { turned: 0.05 }));
  record.matrix.elements[12] = 0;
  record.matrix.elements[14] = z - 3;
  roll(ride, z);
  look(ride, forward);
  const after = places().includes(height);
  ride.dispose();
  expect({ beside, before, after }).toEqual({ beside: { shown: 0, hits: true }, before: false, after: true });
}, 60_000);

test("while the halls come down every piece is sent to where it has fallen, and once they stand again all are chosen as before", async () => {
  const ride = await world.ride("genesis"), z = middleOf(3), camera = eyeAt(z), sent = whatIsSent(ride);
  const placesOf = (which: "eye" | "lamps" | "sun") => crowdsOf(ride).flatMap(({ copies }) => Array.from({ length: copies[which].count }, (_, i) => copies[which].matrices.array[i * 16 + 13]!));
  const picture = () => {
    roll(ride, z);
    look(ride, camera);
    return { eye: placesOf("eye"), lamps: placesOf("lamps"), sun: placesOf("sun"), isSent: sent() };
  };
  picture();
  const before = picture(), all = crowdsOf(ride).reduce((sum, { standing }) => sum + standing.reduce((many, { count }) => many + count, 0), 0), down = new THREE.Matrix4();
  const falling = [100, 200].map((deep) => {
    ride.tunnel.falls = (matrix) => down.makeTranslation(0, -deep, 0).multiply(matrix);
    const { eye, lamps, sun, isSent } = picture();
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 1.4, z), new THREE.Vector3(-1, 0, 0));
    // A matrix is 64 bytes and a colour 12.
    return { isGone: ray.intersectObject(inside(ride).sight, true).length === 0, isAll: eye.length === all, isDown: [eye, lamps, sun].every((places) => places.length > 0 && places.every((y) => y < 20 - deep)), isSent: isSent * 1024 >= eye.length * 76 + (lamps.length + sun.length) * 64 };
  });
  ride.tunnel.falls = null;
  picture();
  const after = picture();
  ride.dispose();
  const fallen = { isGone: true, isAll: true, isDown: true, isSent: true };
  expect({ falling, after: { ...after, isSent: 0 } }).toEqual({ falling: [fallen, fallen], after: { ...before, isSent: 0 } });
}, 60_000);

test("a lamp that is lit and a tag that is read shine in the next picture, though nobody looked round", async () => {
  // The sun blazes in hall 5. Only there do the strings of lights get brighter with the lamp.
  const ride = await world.ride("genesis"), z = middleOf(4), camera = eyeAt(z), hall = ride.tunnel.halls[5]!;
  const redOf = (kind: string) => {
    const { count, colors } = (inside(ride).crowds.get(kind) as unknown as Crowd).copies.eye;
    return Array.from({ length: count }, (_, i) => colors!.array[i * 3]!).reduce((sum, red) => sum + red, 0);
  };
  const picture = (dt: number) => {
    roll(ride, z, dt);
    look(ride, camera);
    return ["bulb", "lampBulb", "tagBulb"].map(redOf);
  };
  const before = picture(0);
  ride.tunnel.switchOn(hall);
  for (const record of hall.records) record.read = true;
  const isBrighter = picture(1.4).map((red, i) => red > before[i]!);
  ride.dispose();
  expect(isBrighter).toEqual([true, true, true]);
}, 60_000);

test("what hides a thing hides it whichever way somebody looks", async () => {
  const ride = await world.ride("genesis"), z = middleOf(3), eye = new THREE.Vector3(0, 1.6, z), records = ride.tunnel.halls.slice(1, 6).flatMap(({ records }) => records);
  roll(ride, z);
  const seenWhen = (turned: number) => {
    look(ride, eyeAt(z, { turned, view: 40 }));
    const sight = new PlainSight(ride.scene, [ride.cart.group]);
    return records.filter(({ position }) => sight.sees(eye, position, 0.2)).length;
  };
  const [ahead, back, up] = [seenWhen(0), seenWhen(Math.PI), seenWhen(Math.PI / 2)];
  ride.dispose();
  expect({ isHidden: ahead < records.length, back, up }).toEqual({ isHidden: true, back: ahead, up: ahead });
}, 60_000);

test("halls in which nothing changes leave next to no rubbish behind", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void, ride = await world.ride("defi"), camera = eyeAt(middleOf(3)), PICTURES = 600;
  const stand = () => {
    for (let i = 0; i < PICTURES; i++) {
      ride.tunnel.update(1 / 30, middleOf(3));
      inside(ride).sight.update(camera);
    }
  };
  look(ride, camera);
  stand();
  collect();
  const before = process.memoryUsage().heapUsed;
  stand();
  const kb = (process.memoryUsage().heapUsed - before) / 1024 / PICTURES;
  ride.dispose();
  if (process.env["SHOW"]) console.log(`${kb.toFixed(2)} kB a picture`);
  expect(kb).toBeLessThan(4);
}, 60_000);
