import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../src/ride/ride.ts";
import { type ChosenPieces, type PiecesInSight } from "../src/world/chosen-pieces.ts";
import { isClosed, withoutBack } from "../src/world/closed-shape.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { PackedHall } from "../src/world/packed-hall.ts";
import { paintOrder, ranked } from "../src/world/paint-order.ts";
import { timesWorkedOut } from "./budget/dots.ts";
import { openWorld, SCREENS, type World } from "./model/world.ts";
import { areAll, SOME_RIDES } from "./shared/some-rides.ts";

let world: World;
beforeAll(async () => void (world = await openWorld({ size: SCREENS.phone })), 60_000);

interface Inside {
  sight: PiecesInSight;
  crowds: Map<unknown, ChosenPieces>;
  farCrowds: Map<unknown, ChosenPieces>;
}
const inside = (ride: Ride): Inside => ride.tunnel as unknown as Inside;
const meshesOf = (ride: Ride) => [inside(ride).crowds, inside(ride).farCrowds].flatMap((crowds) => [...crowds.values()].flatMap(({ meshes }) => [...meshes]));

test("what is small and near the rails is painted before what is large and behind it, and what sticks to something after everything", () => {
  const box = (size: number, material: THREE.Material) => new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(new THREE.BoxGeometry(size, size, size), material);
  const plain = new THREE.MeshBasicMaterial(), sticker = new THREE.MeshBasicMaterial({ polygonOffset: true });
  const at = (x: number) => new PackedHall(0, [-1, 1].map((side) => ({ kind: "one", matrix: new THREE.Matrix4().makeTranslation(side * x, 1.7, 0), color: new THREE.Color(), extra: [] }))).kinds;
  const orders = new Map([["wall", paintOrder(box(2, plain), at(3))], ["sticker", paintOrder(box(0.1, sticker), at(1))], ["toy", paintOrder(box(0.2, plain), at(2))], ["plank", paintOrder(box(0.2, plain), at(1))]]);
  expect([...ranked(orders)].map(([kind, order]) => [kind, Math.round(order * 10) / 10])).toEqual([["plank", 0.1], ["toy", 0.3], ["wall", 0.5], ["sticker", 0.7]]);
});

test("a body is closed if each edge is used once each way, and only then it has no back", () => {
  const ball = new THREE.SphereGeometry(1, 8, 6), turned = new THREE.BoxGeometry(), cloth = new THREE.PlaneGeometry();
  turned.index!.setXYZ(0, turned.index!.getX(1), turned.index!.getX(0), turned.index!.getX(2));
  const material = Object.assign(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), { onBeforeCompile: () => {}, customProgramCacheKey: () => "its own", defines: { STANDARD: "", HAS_WRITING: "" } });
  const [copy, again, open] = [withoutBack(ball, material), withoutBack(ball, material), withoutBack(cloth, material)];
  expect({
    closed: [ball, new THREE.BoxGeometry(), turned, cloth].map(isClosed),
    copy: { side: copy.side, shadowSide: copy.shadowSide, key: copy.customProgramCacheKey(), defines: Object.keys(copy.defines), isPatched: copy.onBeforeCompile === material.onBeforeCompile, isKept: copy === again },
    open: open === material,
  }).toEqual({ closed: [true, true, false, false], copy: { side: THREE.FrontSide, shadowSide: THREE.DoubleSide, key: "its own", defines: ["STANDARD", "HAS_WRITING"], isPatched: true, isKept: true }, open: true });
});

/** Six times what is in it, with a sign: less than nothing if its triangles look inwards. */
function insideOf(geometry: THREE.BufferGeometry): number {
  const { index, attributes: { position } } = geometry, [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3()) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  let sum = 0;
  for (let i = 0, all = (index ?? position!).count; i < all; i += 3) {
    for (const [corner, one] of [a, b, c].entries()) one.fromBufferAttribute(position!, index?.getX(i + corner) ?? i + corner);
    sum += a.dot(b.cross(c));
  }
  return sum;
}
test("nothing that is closed has its back lit, and none of it is inside out or a mirror image", async () => {
  const wrong = new Set<string>(), matrix = new THREE.Matrix4();
  let closed = 0;
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id);
    for (const mesh of meshesOf(ride)) {
      const { geometry, material: { side, shadowSide } } = mesh, name = mesh.parent!.name;
      if (!isClosed(geometry)) continue;
      closed++;
      if (side === THREE.DoubleSide) wrong.add(`${name} has a back`);
      if (shadowSide === THREE.DoubleSide && insideOf(geometry) <= 0) wrong.add(`${name} is inside out`);
    }
    for (const { index } of ride.tunnel.halls) {
      ride.tunnel.update(0, -(index + 0.5) * HALL_LENGTH);
      for (const mesh of meshesOf(ride)) if (mesh.material.shadowSide === THREE.DoubleSide) for (let i = 0; i < mesh.count; i++) if (matrix.fromArray(mesh.instanceMatrix.array, i * 16).determinant() < 0) wrong.add(`${mesh.parent!.name} is a mirror image`);
    }
    ride.dispose();
  }
  expect({ wrong: [...wrong], areThereAny: closed > 50 }).toEqual({ wrong: [], areThereAny: true });
}, 100_000);

/** The average is one of all rides. */
const MOST = { onAverage: 1.28, inARide: 1.45, letters: 1.95 };
test("a dot of the halls is worked out little more than once", async () => {
  const table: Record<string, number> = {};
  for (const id of SOME_RIDES) {
    const ride = await world.ride(id), times: number[] = [];
    for (let hall = 0; hall < ride.tunnel.halls.length; hall += 2) for (const turned of [0, THREE.MathUtils.degToRad(50)]) {
      const z = -hall * HALL_LENGTH - 4, [driver, camera] = [0, 1].map(() => new THREE.PerspectiveCamera(78, 832 / 1802, 0.03, 900)) as [THREE.PerspectiveCamera, THREE.PerspectiveCamera];
      driver.position.set(0, 1.72, z + 0.55);
      driver.rotation.set(-0.09, turned, 0, "YXZ");
      line.seeThrough(driver, camera);
      ride.tunnel.update(0, z);
      ride.scene.updateMatrixWorld();
      inside(ride).sight.update(camera);
      times.push(timesWorkedOut(ride.tunnel.group, camera));
    }
    table[id] = times.reduce((sum, value) => sum + value, 0) / times.length;
    ride.dispose();
  }
  const average = Object.values(table).reduce((sum, value) => sum + value, 0) / SOME_RIDES.length;
  if (process.env["SHOW"]) console.table({ ...table, average });
  expect({ average: !areAll || average <= MOST.onAverage || average, tooOften: Object.entries(table).filter(([id, times]) => times > (id === "letters" ? MOST.letters : MOST.inARide)) }).toEqual({ average: true, tooOften: [] });
}, 100_000);
