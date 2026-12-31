// The room remembers: every ending that somebody has seen leaves one thing in it that isn't quite as it was.
import * as THREE from "three";
import { MeshSurfaceSampler } from "three/addons/math/MeshSurfaceSampler.js";
import { afterAll, expect, test, vi } from "vitest";
import { MENDED_IN_ROOM, mendedInRoom } from "../src/cabin/mended-in-room.ts";
import type { RoomSurprises } from "../src/cabin/room-surprises.ts";
import { type CardId, CARDS } from "../src/collapse/cards.ts";
import { Random } from "../src/engine/math.ts";
import type { Grip } from "../src/play/hands.ts";
import { SightLines } from "./model/sight-lines.ts";
import { openWorld, SCREENS } from "./model/world.ts";
import { boxOf, goesThrough, meshesOf, pointsOf, trianglesOf } from "./shared/in-the-room.ts";
import { realRoom } from "./shared/real-room.ts";

afterAll(() => void vi.useRealTimers());
const ALL = CARDS.map(({ id }) => id);
/** The marks of the real room, which nobody has given a grip. */
const marksIn = (scene: THREE.Object3D) => scene.getObjectsByProperty("name", "mended").flatMap((group) => (group instanceof THREE.Mesh ? [] : meshesOf(group)));
/** One mark by itself, where it is in the room. */
async function only(card: CardId): Promise<THREE.Group> {
  const { back, elsewhere } = await mendedInRoom([card]);
  const group = new THREE.Group().add(back, elsewhere);
  group.updateMatrixWorld(true);
  return group;
}
/** So many places all over it, and which way it faces there. */
function placesOn(group: THREE.Object3D, many: number): { at: THREE.Vector3; way: THREE.Vector3; isFlat: boolean }[] {
  const meshes = meshesOf(group);
  const random = new Random("all over it");
  return meshes.flatMap((mesh) => {
    // Its types don't know that it takes one.
    const sampler = Object.assign(new MeshSurfaceSampler(mesh), { randomFunction: () => random.next() }).build();
    return Array.from({ length: Math.ceil(many / meshes.length) }, () => {
      const [at, way] = [new THREE.Vector3(), new THREE.Vector3()];
      sampler.sample(at, way);
      return { at, way, isFlat: mesh.name === "mended" };
    });
  });
}

test("each ending has its mark and nobody has any other, whichever of the 1,024 sets of them somebody has seen", async () => {
  await openWorld();
  const corners = (group: THREE.Object3D) => pointsOf(group).map((point) => point.toArray().map((value) => value.toFixed(4)).join());
  const alone = new Map(await Promise.all(ALL.map(async (card) => [card, corners(await only(card))] as const)));
  let wrong = 0;
  for (let set = 0; set < 2 ** ALL.length; set++) {
    const cards = ALL.filter((_, i) => set & (1 << i));
    const { back, elsewhere } = await mendedInRoom(cards);
    const [found, right] = [[...corners(back), ...corners(elsewhere)].sort(), cards.flatMap((card) => alone.get(card)!).sort()];
    if (found.length !== right.length || found.some((corner, i) => corner !== right[i])) wrong++;
  }
  expect({ marks: Object.keys(MENDED_IN_ROOM).sort(), isBroken: [...alone.values()].some((all) => all.length === 0 || all.some((corner) => corner.includes("NaN"))), wrong }).toEqual({ marks: [...ALL].sort(), isBroken: false, wrong: 0 });
}, 240_000);

test("each can be seen from where the player stands, costs next to nothing, and falls with the wall that it is on", async () => {
  const world = await openWorld();
  const seen: Record<string, unknown> = {};
  const costs: unknown[] = [];
  for (const [screen, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const room = await realRoom(world, { progress: 11, cards: ALL, hasPhoneBook: true, hasBlanket: true, hasTodaysBox: true, kept: new Set(["genesis"]) });
    await world.step(room, 0.2);
    const eye = world.services.gfx.camera.position.clone();
    const marks = marksIn(room.scene);
    const lines = new SightLines(room.scene, eye);
    costs.push({ draws: marks.length, isCheap: marks.reduce((sum, mesh) => sum + trianglesOf(mesh), 0) <= 6000 });
    for (const card of ALL) {
      const group = await only(card);
      const places = placesOn(group, 400).filter(({ at, way, isFlat }) => isFlat || way.dot(eye.clone().sub(at)) > 0).map(({ at }) => at);
      const reached = places.filter((place) => (lines.towards([place]).first(place)?.metres ?? Infinity) > place.distanceTo(eye) - 0.012).length / places.length;
      const points = pointsOf(group);
      const middle = boxOf(group).getCenter(new THREE.Vector3());
      const wide = THREE.MathUtils.radToDeg(Math.max(...points.map((one) => Math.max(...points.filter((_, i) => i % 3 === 0).map((other) => one.clone().sub(eye).angleTo(other.clone().sub(eye)))))));
      const yaw = Math.atan2(-(middle.x - eye.x), -(middle.z - eye.z));
      if (reached < 0.6 || wide < 2.5 || yaw < -1.55 || yaw > 1.75) seen[`${card}, ${screen}`] = { reached, wide, yaw };
    }
    const hasWall = (object: THREE.Object3D | null): boolean => object !== null && (object.name === "back wall" || hasWall(object.parent));
    costs.push({ behindDesk: marks.filter(hasWall).length });
    room.dispose();
  }
  expect({ seen, costs }).toEqual({ seen: {}, costs: [{ draws: 3, isCheap: true }, { behindDesk: 2 }, { draws: 3, isCheap: true }, { behindDesk: 2 }] });
}, 240_000);

test("none is in the way of anything that can be pressed, read or moved, and the flat ones neither float nor flicker", async () => {
  const world = await openWorld();
  const room = await realRoom(world, { progress: 11, hasPhoneBook: true, hasBlanket: true, hasTodaysBox: true, cards: [], kept: new Set(["genesis"]) });
  await world.step(room, 0.2);
  const { hands, furniture: { surprises }, doorHinge } = room as unknown as { hands: { states: Map<Grip, unknown> }; furniture: { surprises: RoomSurprises }; doorHinge: THREE.Object3D };
  const texts: THREE.Object3D[] = [];
  room.scene.traverseVisible((node) => {
    if (node instanceof THREE.Mesh && node.geometry instanceof THREE.PlaneGeometry && (node.material as THREE.MeshStandardMaterial).map instanceof THREE.CanvasTexture) texts.push(node);
  });
  const things = [...new Set([...[...hands.states.keys()].map(({ object }) => object), ...texts])];
  const names = new Map([...hands.states.keys()].map(({ id, object }) => [object, id]));
  const marks = await Promise.all(ALL.map(async (card) => ({ card, group: await only(card) })));
  const sitsOn: Partial<Record<CardId, readonly string[]>> = { snooze: ["clock"], "stayed-up": ["window"] };
  const near = new Set<string>();
  const look = (all: readonly THREE.Object3D[], what: string) => {
    for (const { card, group } of marks) {
      const ownBoxes = meshesOf(group).map((mesh) => boxOf(mesh).expandByScalar(0.01));
      for (const thing of all) if (!sitsOn[card]?.includes(names.get(thing) ?? "") && ownBoxes.some((box) => goesThrough(thing, box))) near.add(`${card} is near ${names.get(thing) ?? what}`);
    }
  };
  // The front of the clock is lettering, and what sits on its edge is measured against that by itself.
  look(things, "something to be read");
  for (const surprise of [surprises.drawer, surprises.fridge, surprises.calendar]) surprise.press();
  for (let i = 1; i <= 10; i++) {
    for (const surprise of Object.values(surprises)) surprise.update(0.16);
    doorHinge.rotation.y = (-1.35 * i) / 10;
    room.scene.updateMatrixWorld(true);
    look([surprises.drawer.group, surprises.fridge.group, surprises.calendar.group, doorHinge], `a moving part at ${i}/10`);
  }
  doorHinge.rotation.y = 0;
  room.scene.updateMatrixWorld(true);
  const caster = new THREE.Raycaster();
  caster.far = 0.05;
  const uneven = marks.flatMap(({ card, group }) => {
    // It hangs on a string.
    if (card === "yams") return [];
    const off = placesOn(group, 200).filter(({ isFlat }) => isFlat).map(({ at, way }) => (caster.set(at, way.clone().negate()), Math.round((caster.intersectObject(room.scene, true).find(({ object }) => object.visible)?.distance ?? Infinity) * 10000) / 10));
    return off.filter((millimetres) => millimetres < 2 || millimetres > 6).length > off.length * 0.12 ? [`${card}: ${[...new Set(off)].sort()} mm`] : [];
  });
  expect({ near: [...near], uneven }).toEqual({ near: [], uneven: [] });
}, 240_000);

test("nothing is mended in the dark, for whoever was sent for one thing, or for whoever has seen no ending", async () => {
  const world = await openWorld();
  const found: number[] = [];
  for (const state of [{ mood: "dark", cards: ALL }, { sentFor: "tin", cards: ALL }, { cards: [] }] as const) {
    world.startAgain({});
    const room = await realRoom(world, state);
    found.push(marksIn(room.scene).length);
    room.dispose();
  }
  expect(found).toEqual([0, 0, 0]);
}, 240_000);
