// The light goes on, and something horned and thin is on the wall. Then it turns round, and it is a duck out of cardboard.
import * as THREE from "three";
import { afterAll, expect, test, vi } from "vitest";
import { COURSE, CROWN, PaperDuck, SHADOW_SEEN, stanceAt } from "../../src/cabin/paper-duck.ts";
import { BACK } from "../../src/cabin/floor-plan.ts";
import type { Grip, Hands } from "../../src/play/hands.ts";
import { darkStory } from "../../src/story/dark-story.ts";
import { shownMeshes } from "../model/eye.ts";
import { SightLines } from "../model/sight-lines.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { boxOf, goesThrough, meshesOf, pointsOf } from "../shared/in-the-room.ts";
import { realRoom } from "../shared/real-room.ts";

afterAll(() => void vi.useRealTimers());
const degrees = THREE.MathUtils.radToDeg;
type Room = Awaited<ReturnType<typeof realRoom>>;
const insideOf = (room: Room) => room as unknown as { torch: THREE.SpotLight; paperDuck: PaperDuck };
/** Where the light throws its corners to: on the wall behind the desk. */
function shadowOf(room: Room): THREE.Vector3[] {
  const { torch: { position: lamp }, paperDuck: { card } } = insideOf(room);
  card.updateWorldMatrix(true, false);
  const corners = card.geometry.getAttribute("position");
  return Array.from({ length: corners.count }, (_, i) => {
    const corner = new THREE.Vector3().fromBufferAttribute(corners, i).applyMatrix4(card.matrixWorld);
    return corner.sub(lamp).multiplyScalar((BACK - lamp.z) / corner.z).add(lamp);
  });
}
const wide = (points: THREE.Vector3[], axis: "x" | "y") => Math.max(...points.map((point) => point[axis])) - Math.min(...points.map((point) => point[axis]));
/** The first corners of its shape are its outline, in the order that it was cut. */
function areCrownsApart(room: Room): boolean {
  const { torch: { position: lamp }, paperDuck: { card } } = insideOf(room);
  const outline = (card.geometry.parameters.shapes as THREE.Shape).getPoints();
  const thrown = (i: number) => {
    const corner = card.localToWorld(new THREE.Vector3(outline[i]!.x, outline[i]!.y, 0));
    return corner.sub(lamp).multiplyScalar((BACK - lamp.z) / corner.z).add(lamp);
  };
  const [points, dips] = [CROWN.points.map(thrown), CROWN.between.map(thrown)];
  // A dip of 5 cm between two points of it that are 3 cm apart is what makes them horns.
  return dips.every((dip, i) => Math.min(points[i]!.y, points[i + 1]!.y) - dip.y > 0.05 && Math.abs(points[i]!.x - points[i + 1]!.x) > 0.03);
}
async function darkRoom(world: Awaited<ReturnType<typeof openWorld>>, size: (typeof SCREENS)[keyof typeof SCREENS]): Promise<Room> {
  world.startAgain({ size });
  const room = await realRoom(world, { mood: "dark", progress: 7 });
  room.suggest("lamp");
  await world.step(room, 1);
  room.takeTorch();
  room.ringing = true;
  room.castShadow();
  return room;
}

test("wherever somebody points, it is on the bare wall in the light and in the picture: first thin and horned, then a duck", async () => {
  const world = await openWorld();
  const found: Record<string, unknown> = {};
  for (const [screen, size] of Object.entries({ computer: SCREENS.computer, phone: { ...SCREENS.phone, isTouched: false } })) {
    const room = await darkRoom(world, size);
    const { input, gfx } = world.services;
    const { torch } = insideOf(room);
    const wrong = new Set<string>();
    const sizes: { high: number; across: number }[] = [];
    // The first one is long, and after that it is held there.
    let second = 0;
    for (const at of [1.4, 3.1]) {
      await world.step(room, at - second);
      second = at;
      const [duck, update] = [insideOf(room).paperDuck, insideOf(room).paperDuck.update];
      duck.update = () => {};
      for (let i = 0; i < 21; i++) {
        for (let j = 0; j < 13; j++) {
          Object.assign(input.finger, { x: -1 + i / 10, y: -1 + j / 6 });
          await world.step(room, i + j === 0 ? 0.6 : 0.1);
          const thrown = shadowOf(room);
          const aim = torch.target.position.clone().sub(torch.position);
          const high = wide(thrown, "y");
          sizes.push({ high, across: wide(thrown, "x") });
          if (high < 0.35 || high > 0.6) wrong.add(`${high.toFixed(2)} m high`);
          if (thrown.some((point) => point.clone().sub(torch.position).angleTo(aim) > torch.angle * 0.94)) wrong.add(`out of the light at ${at} s`);
          if (thrown.some((point) => ((point = point.clone().project(gfx.camera)), Math.abs(point.x) > 1 || Math.abs(point.y) > 1))) wrong.add(`out of the picture at ${at} s`);
          if (!areCrownsApart(room)) wrong.add(`no crown at ${at} s`);
        }
      }
      const lines = new SightLines(room.scene, torch.position.clone());
      const own = new Set(meshesOf(duck.group));
      const onWall = shadowOf(room).map((point) => lines.towards([point]).first(point, { skips: (mesh) => own.has(mesh) }));
      if (onWall.some((hit, i) => hit && hit.metres < shadowOf(room)[i]!.distanceTo(torch.position) - 0.08)) wrong.add(`something is before the wall at ${at} s`);
      duck.update = update;
    }
    const [thin, whole] = [sizes.slice(0, 273), sizes.slice(273)].map((all) => all.reduce((sum, { across }) => sum + across, 0) / all.length) as [number, number];
    found[screen] = { wrong: [...wrong], isThinFirst: thin <= whole * 0.5 };
    room.dispose();
  }
  expect(found).toEqual({ computer: { wrong: [], isThinFirst: true }, phone: { wrong: [], isThinFirst: true } });
}, 240_000);

test("it neither jumps nor flashes, makes two small sounds, and stays there. Whoever wants less motion sees it blink instead", async () => {
  const pictures = Array.from({ length: 330 }, (_, i) => stanceAt(i / 60, false));
  const still = Array.from({ length: 330 }, (_, i) => stanceAt(i / 60, true));
  const steps = (all: typeof pictures, what: "up" | "turn") => Math.max(...all.slice(1).map((stance, i) => Math.abs(stance[what] - all[i]![what])));
  const sounds = (name: string) => (seconds: number) => heard.push([name, seconds]);
  const heard: [string, number][] = [];
  await openWorld();
  const duck = new PaperDuck({ creak: sounds("creak"), squeak: sounds("squeak") } as never, () => false, new THREE.Vector3(0, 1.5, 0.95));
  duck.play(new THREE.Vector3(0.2, 1.3, 1.05));
  const heights: number[] = [];
  for (let i = 0; i < 330; i++) {
    heights.push(duck.group.position.y);
    duck.update(1 / 60);
  }
  expect({
    turns: degrees(steps(pictures, "turn")) < 3, moves: Math.max(...heights.slice(1).map((height, i) => Math.abs(height - heights[i]!))) < 0.02, goesTooFar: Math.round(degrees(Math.min(...pictures.map(({ turn }) => turn)))), heard: heard.map(([name]) => name), isOver: duck.isBusy,
    // Turned or moved only when nothing of it can be seen.
    still: still.slice(1).filter(({ turn, up, shown }, i) => (turn !== still[i]!.turn || up !== still[i]!.up) && shown > 0.1).length,
    blinks: still.filter(({ shown }, i) => shown < 0.5 && (still[i - 1]?.shown ?? 1) >= 0.5).length,
  }).toEqual({ turns: true, moves: true, goesTooFar: -8, heard: ["creak", "squeak"], isOver: false, still: 0, blinks: 2 });
});

test("where it stays it is before nothing that is needed, however the head is turned, and in no lamp", async () => {
  const world = await openWorld();
  const found: Record<string, unknown> = {};
  for (const [screen, size] of Object.entries(SCREENS)) {
    const room = await darkRoom(world, size);
    await world.step(room, COURSE.over + 1);
    const { group } = insideOf(room).paperDuck;
    const own = new Set(meshesOf(group));
    const eye = new THREE.Vector3(0, 1.5, 0.95);
    const lines = new SightLines(room.scene, eye);
    const others = room.scene.children.filter((other) => other !== group && other.visible && other.name !== "room");
    const covered = others.flatMap((other) => pointsOf(other).filter((_, i) => i % 23 === 0).some((point) => lines.towards([point]).first(point, { skips: (mesh) => !own.has(mesh) })) ? [other.name || other.children[0]?.name || "?"] : []);
    const box = boxOf(insideOf(room).paperDuck.group);
    // Its thread goes up into the ceiling.
    box.max.y = box.min.y + 0.1;
    if (box.isEmpty() || !(box.min.y > 1.7)) covered.push("it hangs nowhere");
    found[screen] = { covered, touches: others.filter((other) => goesThrough(other, box)).map(({ name }) => name) };
    room.dispose();
  }
  expect(found).toEqual({ computer: { covered: [], touches: [] }, phone: { covered: [], touches: [] } });
}, 240_000);

test("it isn't there before its time, and whoever gives the words away sees it go up with the ceiling that it hangs from", async () => {
  const world = await openWorld();
  world.startAgain({ size: SCREENS.phone });
  const room = await realRoom(world, { mood: "dark", progress: 11 });
  const isThere = () => [...shownMeshes(room.scene, false)].some(({ mesh }) => mesh === insideOf(room).paperDuck.card);
  const before = isThere();
  room.takeTorch();
  room.castShadow();
  await world.step(room, COURSE.over + 1);
  const after = isThere();
  void room.packAway();
  await world.step(room, 2);
  expect({ before, after, isLeftInTheAir: isThere() }).toEqual({ before: false, after: true, isLeftInTheAir: false });
  room.dispose();
}, 240_000);

test("from then on it hangs in every room: it squeaks when it is touched, and lies under no finger that means something else", async () => {
  const world = await openWorld();
  const found: unknown[] = [];
  for (const mood of ["ordinary", "morning", "dark"] as const) {
    world.startAgain({ size: SCREENS.computer });
    world.services.save.data.heard.push(SHADOW_SEEN);
    const room = await realRoom(world, { mood, progress: 11 });
    const { hands, paperDuck: duck } = room as unknown as { hands: Hands; paperDuck: PaperDuck };
    const { finger } = world.services.input;
    const under = async (x: number, y: number) => (Object.assign(finger, { x, y }), await world.step(room, 0.05), hands.hovered?.id ?? null);
    const everywhere = new Set<string | null>();
    for (const [x, y] of [[-0.4, 0], [0, 0], [0.3, 0.1], [0, -0.6], [0.4, -0.4]] as const) everywhere.add(await under(x, y));
    // Whoever looks up to it has it in the picture.
    room.lookTowards(-0.6);
    await under(0, 0.9);
    await world.step(room, 1);
    const at = hands.pointOf([...(hands as unknown as { states: Map<Grip, unknown> }).states.keys()].find(({ id }) => id === "paper-duck")!).project(world.services.gfx.camera);
    const isOnIt = (await under(at.x, at.y)) === "paper-duck";
    const before = world.sounds.length;
    world.services.input.press("press");
    await world.step(room, 0.1);
    world.services.input.release("press");
    await world.step(room, 0.3);
    found.push({ mood, isInWay: everywhere.has("paper-duck"), isInPicture: Math.abs(at.x) < 1 && Math.abs(at.y) < 1, isOnIt, squeaks: world.sounds.slice(before).filter(({ name }) => name === "squeak").length, swings: Math.abs(duck.group.rotation.y - Math.atan2(-0.36, 0.41)) > 0.01 });
    room.dispose();
  }
  expect(found).toEqual((["ordinary", "morning", "dark"] as const).map((mood) => ({ mood, isInWay: false, isInPicture: true, isOnIt: true, squeaks: 1, swings: true })));
}, 240_000);

test("it comes once, while the telephone rings, and the evening is not a tenth of a second longer by it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ append() {} }), createElement: () => ({}) });
  const quiet = (known: object) => new Proxy(known, { get: (from, name) => (name in from ? Reflect.get(from, name) : () => {}), set: (from, name, value) => Reflect.set(from, name, value) });
  const takes = async (known: string[]) => {
    const start = Date.now();
    const cabin: Record<string, unknown> = { console: quiet({}), ringing: false, castShadow: () => void shadows.push(cabin.ringing) };
    const shadows: unknown[] = [];
    const run = darkStory({
      services: { talk: { say: (lines: unknown[]) => new Promise((done) => setTimeout(done, lines.length * 1000)), hush() {} }, audio: quiet({}), gfx: {}, save: { data: {} } } as never,
      cabin: quiet(cabin) as never, room: quiet({}) as never, hasToldTheWords: false, act: async () => {}, onTyped() {}, heard: (scene) => known.includes(scene), remember: (scene) => void known.push(scene),
    }).then(() => Date.now() - start);
    await vi.runAllTimersAsync();
    return { seconds: (await run) / 1000, shadows, isKnown: known.includes(SHADOW_SEEN) };
  };
  const [first, again] = [await takes(["paper-torn"]), await takes(["paper-torn", SHADOW_SEEN])];
  vi.unstubAllGlobals();
  expect({ first: first.shadows, again: again.shadows, isKnown: first.isKnown, adds: first.seconds - again.seconds }).toEqual({ first: [true], again: [], isKnown: true, adds: 0 });
});
