// The end of the railway: whatever comes down, nobody is hit, nothing flickers, and it can be shown backwards.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { type Blow, type Flight, flightOf } from "../src/collapse/smash/burst.ts";
import { backwards, paced } from "../src/collapse/smash/pace.ts";
import { RubberFall } from "../src/collapse/room-falls.ts";
import { Smash, type Stage } from "../src/collapse/smash/smash.ts";
import { SMASHES, type SmashId, type Way } from "../src/collapse/smash/smashes.ts";
import { THE_GIANT } from "../src/collapse/smash/the-giant.ts";
import { tumble } from "../src/collapse/smash/tumble-worker.ts";
import type { Job, Recording } from "../src/collapse/smash/tumble-job.ts";
import type { GameAudio } from "../src/engine/audio.ts";
import { dipAt } from "../src/engine/gfx.ts";
import { daylightUniforms, type Gap } from "../src/world/daylight.ts";
import { ForestAllRound } from "../src/world/forest-all-round.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { HallPlan, type Opening } from "../src/world/hall-plan.ts";
import { STYLES, type StyleId } from "../src/world/looks.ts";
import { loadPart } from "../src/world/toys.ts";
import type { Piece } from "../src/world/tunnel.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** The halls each of them breaks. What happens in the room has none. */
const HALLS: Record<SmashId, StyleId | null> = { rubber: null, cats: "wool", yams: "market", twins: "winter", doorman: "cutouts", robot: "unfinished", snooze: "lightsOn", words: null };
const FIRST_HALL = 24;
const WAGON_Z = -27 * HALL_LENGTH - 5.25;
const EYE = new THREE.Vector3(0, 1.72, WAGON_Z + 0.55);
/** In the room, nobody sits in a wagon. */
const EYE_IN_ROOM = EYE.clone().setY(1.5);
const DT = 1 / 30;

const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
function hallsOf(id: StyleId): { pieces: { part: Piece; matrix: THREE.Matrix4 }[]; openings: Opening[] } {
  const style = STYLES[id];
  const plans = Array.from({ length: 10 }, (_, i) => {
    const index = FIRST_HALL + i;
    const plan = new HallPlan({ data: block(46147 + index), index, along: index / 40, open: false, quiet: false, claimed: index === 27, walked: false, sunny: 1, shelved: [{ side: 1, bay: 0 }], kept: style.keptBays(index), taken: [] }, style);
    style.build(plan);
    return plan;
  });
  return { pieces: plans.flatMap(({ placed }) => placed), openings: plans.flatMap(({ openings }) => openings) };
}

/** Every corner of it, or only its middle if it is one of the models. */
async function shapeOf(part: Piece): Promise<{ ball: THREE.Sphere; corners: THREE.BufferAttribute | THREE.InterleavedBufferAttribute }> {
  const made = await loadPart(part as never).catch(() => null);
  const geometry = made?.parts[0]?.geometry ?? new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0], 3));
  geometry.computeBoundingSphere();
  return { ball: geometry.boundingSphere!, corners: geometry.getAttribute("position") };
}
const corner = new THREE.Vector3();
const ball = new THREE.Sphere();
/** Metres from the eye to the nearest corner. Whatever is far away isn't looked at closely. */
function nearest({ ball: around, corners }: Awaited<ReturnType<typeof shapeOf>>, matrix: THREE.Matrix4, eye: THREE.Vector3): number {
  if (ball.copy(around).applyMatrix4(matrix).distanceToPoint(eye) > 1) return Infinity;
  let least = Infinity;
  for (let i = 0; i < corners.count; i++) least = Math.min(least, corner.fromBufferAttribute(corners, i).applyMatrix4(matrix).distanceTo(eye));
  return least;
}

/** The same for something that bends. */
function nearestBent(mesh: THREE.SkinnedMesh, eye: THREE.Vector3): number {
  let least = Infinity;
  for (let i = 0; i < mesh.geometry.getAttribute("position").count; i++) least = Math.min(least, mesh.getVertexPosition(i, corner).applyMatrix4(mesh.matrixWorld).distanceTo(eye));
  return least;
}

/** What a smash asks of the daylight, without any. */
const openAir = () => ({ shade: 0, sunSide: null as number | null, forestAllRound: () => new ForestAllRound({ ...daylightUniforms }, false), setOpenings: () => undefined });
/** A whole smash with nobody looking: what the stage is told, frame by frame. */
async function play(id: SmashId, { calm = false, frame }: { calm?: boolean; frame?(at: { since: number; falls: NonNullable<Stage["railway"]>["tunnel"]["falls"]; scene: THREE.Scene }): void } = {}) {
  const style = HALLS[id];
  const halls = style && hallsOf(style);
  const told = { dips: [] as { at: number; amount: number }[], fades: [] as { at: number; to: number }[], areas: [] as number[], played: [] as string[] };
  let since = 0;
  const audio = new Proxy({}, { get: (_, name) => () => void told.played.push(String(name)) }) as GameAudio;
  const tunnel = { falls: null, openings: halls?.openings ?? [] } as NonNullable<Stage["railway"]>["tunnel"];
  let area = 0;
  const own = new Set<Gap>(tunnel.openings);
  const daylight = { ...openAir(), setOpenings: (openings: readonly Gap[]) => void (area = openings.filter((gap) => !own.has(gap)).reduce((sum, { width, height }) => sum + width * height, 0)) };
  const scene = new THREE.Scene();
  const gfx = { camera: { aspect: 16 / 9 }, reducedMotion: calm, dip: (amount: number) => void told.dips.push({ at: since, amount }), fadeTo: async (to: number) => void told.fades.push({ at: since, to }) };
  const smash = await Smash.load(SMASHES[id]!, { scene, audio, gfx, railway: halls && { tunnel, daylight } });
  for (; !smash.isOver && since < 20; since += DT) {
    smash.update(since, WAGON_Z);
    told.areas.push(area);
    frame?.({ since, falls: tunnel.falls, scene });
  }
  smash.dispose();
  return { ...told, seconds: since, pieces: halls?.pieces ?? [] };
}
const entries = Object.keys(SMASHES) as SmashId[];

test.each(entries)("%s: neither a piece nor anybody's foot comes within 0.6 m of the driver's eyes", { timeout: 120000 }, async (id) => {
  const { pieces } = HALLS[id] ? hallsOf(HALLS[id]) : { pieces: [] };
  const shapes = new Map(await Promise.all([...new Set(pieces.map(({ part }) => part))].map(async (part) => [part, await shapeOf(part)] as const)));
  const hits: string[] = [];
  const eye = HALLS[id] ? EYE : EYE_IN_ROOM;
  await play(id, {
    frame({ since, falls, scene }) {
      if (falls) for (const [key, { part, matrix }] of pieces.entries()) if (nearest(shapes.get(part)!, falls(matrix, part, key), eye) < 0.6) hits.push(`${part} ${key} at ${since.toFixed(1)}`);
      scene.updateMatrixWorld();
      scene.traverseVisible((node) => {
        // The wood is all round, and nobody can walk into it.
        if (!(node instanceof THREE.Mesh) || node instanceof THREE.InstancedMesh || node.renderOrder === 7) return;
        if (node instanceof THREE.SkinnedMesh) {
          node.skeleton.update();
          if (nearestBent(node, eye) < 0.6) hits.push(`somebody at ${since.toFixed(1)}`);
          return;
        }
        node.geometry.computeBoundingSphere();
        if (nearest({ ball: node.geometry.boundingSphere, corners: node.geometry.getAttribute("position") }, node.matrixWorld, eye) < 0.6) hits.push(`somebody at ${since.toFixed(1)}`);
      });
    },
  });
  expect([...new Set(hits)]).toEqual([]);
});

test("nobody makes any part of the giant larger or smaller", async () => {
  const sizes = await Promise.all(entries.map(async (id) => {
    const seen = new Set<string>();
    const ofGiant = SMASHES[id]!.brings.filter((part) => part in THE_GIANT);
    await play(id, { frame: ({ scene }) => ofGiant.forEach((part) => scene.children.filter(({ name }) => name === part).forEach(({ scale }) => seen.add(`${part} ${scale.toArray().map((value) => value.toFixed(3)).join()}`))) });
    return [id, [...seen]];
  }));
  expect(Object.fromEntries(sizes)).toMatchInlineSnapshot(`
    {
      "cats": [
        "foot 1.000,1.000,1.000",
      ],
      "doorman": [
        "rightHand 1.000,1.000,1.000",
        "figure 1.000,1.000,1.000",
      ],
      "robot": [
        "rightHand 1.000,1.000,1.000",
      ],
      "rubber": [
        "rightHandInRoom 0.552,0.552,0.552",
        "leftHandInRoom 0.552,0.552,0.552",
      ],
      "snooze": [
        "figure 1.000,1.000,1.000",
      ],
      "twins": [
        "leftHand 1.000,1.000,1.000",
        "rightHand 1.000,1.000,1.000",
      ],
      "words": [
        "leftHandInRoom 0.552,0.552,0.552",
      ],
      "yams": [
        "rightHand 1.000,1.000,1.000",
        "figure 1.000,1.000,1.000",
      ],
    }
  `);
});

/** How many times it is brightest, or lowest, less than a second after the last time. */
const flickers = (peaks: readonly number[]): number => peaks.filter((at, i) => i > 0 && at - peaks[i - 1]! < 1 - DT / 2).length;
const peaksOf = (values: readonly number[]): number[] => values.flatMap((value, i) => (i > 0 && value > values[i - 1]! && value > (values[i + 1] ?? value) ? [i * DT] : []));
test.each(entries)("%s: no hole, dip or fade goes there and back more than once a second", async (id) => {
  const [lively, calm] = [await play(id), await play(id, { calm: true })];
  const dips = Array.from({ length: Math.ceil(lively.seconds / DT) }, (_, i) => Math.max(0, ...lively.dips.map(({ at, amount }) => (i * DT > at ? amount * dipAt(i * DT - at) : 0))));
  const goesDark = calm.fades.filter(({ to }) => to === 0).map(({ at }) => at);
  expect({
    holes: flickers(peaksOf(lively.areas)), dips: flickers(peaksOf(dips)), fades: goesDark.length, tooSoon: goesDark.filter((at, i) => i > 0 && at - goesDark[i - 1]! < 2).length,
    calmDips: calm.dips.length, sameSounds: calm.played.join() === lively.played.join(), isShort: lively.seconds <= 11.1 && calm.seconds <= 15,
  }).toEqual({ holes: 0, dips: 0, fades: 3, tooSoon: 0, calmDips: 0, sameSounds: true, isShort: true });
});

const RAILWAYS = Object.values(HALLS).filter((style) => style !== null);
/** What brings all of a hall down, from where the giant comes. */
const ASIDE: Blow = { at: 0, from: new THREE.Vector3(0.3, 0, WAGON_Z - 6), how: "aside", spreads: 40, beyond: Infinity };
test.each(RAILWAYS)("%s: it falls round the driver", { timeout: 120000 }, async (style) => {
  const { pieces } = hallsOf(style);
  const shapes = new Map(await Promise.all([...new Set(pieces.map(({ part }) => part))].map(async (part) => [part, await shapeOf(part)] as const)));
  const placed = new THREE.Matrix4();
  const hits = pieces.flatMap(({ part, matrix }, key) => {
    const flight = flightOf(matrix, part, key, ASIDE, EYE);
    if (!flight) return [];
    for (let t = 0; t < 4; t += DT) if ((flight.place(t, placed), nearest(shapes.get(part)!, placed, EYE) < 0.6)) return [`${part} at ${matrix.elements.slice(12, 15).map((value, i) => (i === 2 ? WAGON_Z - value : value).toFixed(1)).join()}`];
    return [];
  });
  expect(hits).toEqual([]);
});

test.each(RAILWAYS)("%s: 1.8 seconds after the blow all of it lies beside the line, lower than the driver's eyes, and doesn't move any more", async (style) => {
  const { pieces } = hallsOf(style);
  const [soon, later] = [new THREE.Matrix4(), new THREE.Matrix4()];
  const faults = pieces.flatMap(({ part, matrix }, key) => {
    const flight = flightOf(matrix, part, key, ASIDE, EYE);
    if (!flight) return [];
    flight.place(1.8, soon);
    flight.place(9, later);
    const [x, y] = [later.elements[12]!, later.elements[13]!];
    const moves = Math.max(...soon.elements.map((value, i) => Math.abs(value - later.elements[i]!)));
    return Math.abs(x) < 1.7 || y > 1.72 || moves > 0.02 ? [`${part}: x ${x.toFixed(1)}, y ${y.toFixed(1)}, moves ${moves.toFixed(2)}`] : [];
  });
  expect([...new Set(faults)]).toEqual([]);
});

test.each(RAILWAYS)("%s: what lies beside the line is not put up again by the next blow", async (style) => {
  const { pieces } = hallsOf(style);
  const lies = new THREE.Matrix4();
  const faults = pieces.flatMap(({ part, matrix }, key) => {
    const first = flightOf(matrix, part, key, ASIDE, EYE);
    if (!first || first.thrown) return [];
    first.place(9, lies);
    return flightOf(lies, part, key, ASIDE, EYE) ? [part] : [];
  });
  expect([...new Set(faults)]).toEqual([]);
});

test("a piece is where it was at first, takes the same way every time, and never ends up under the floor", () => {
  const { pieces } = hallsOf("wool");
  const faults = (["aside", "bulge"] satisfies Way[]).flatMap((how) => {
    const blow: Blow = { ...ASIDE, at: 1, how };
    return pieces.flatMap(({ part, matrix }, key) => {
      const [one, other] = [flightOf(matrix, part, key, blow, EYE), flightOf(matrix, part, key, blow, EYE)];
      if (!one || !other) return [];
      const at = (flight: Flight, t: number) => (flight.place(t, placed), placed.toArray());
      const placed = new THREE.Matrix4();
      const times = Array.from({ length: 21 }, (_, i) => i * 0.4);
      const forwards = times.map((t) => at(one, t));
      const back = times.toReversed().map((t) => at(other, t)).toReversed();
      const moved = Math.max(...at(one, 0).map((value, i) => Math.abs(value - matrix.elements[i]!)));
      const isLower = forwards.at(-1)![13]! < Math.min(0, matrix.elements[13]!) - 0.01;
      return moved > 1e-3 || isLower || JSON.stringify(forwards) !== JSON.stringify(back) ? [`${how} ${part}: moved ${moved.toFixed(3)}, ends at ${forwards.at(-1)![13]!.toFixed(2)}`] : [];
    });
  });
  expect([...new Set(faults)]).toEqual([]);
});

test("a lamp comes to lie on its side: its cord never stands up like a pole", () => {
  const lamps = hallsOf("wool").pieces.flatMap(({ part, matrix }, key) => (part === "lampshade" ? [{ matrix, key }] : []));
  const standing = lamps.flatMap(({ matrix, key }) => {
    const placed = new THREE.Matrix4();
    flightOf(matrix, "lampshade", key, ASIDE, EYE)!.place(9, placed);
    const cord = new THREE.Vector3().setFromMatrixColumn(placed, 1).normalize();
    return Math.abs(cord.y) > 0.3 ? [`${key}`] : [];
  });
  expect({ lamps: lamps.length > 0, standing }).toEqual({ lamps: true, standing: [] });
});

test("the pace stops and slows but never jumps, and backwards it gets to where it began", () => {
  const hits = [{ at: 1, stop: 0.2 }, { at: 3, stop: 0.1, slow: { share: 0.25, seconds: 1 } }];
  const times = Array.from({ length: 601 }, (_, i) => i / 100);
  const steps = times.slice(1).map((t, i) => (paced(t, hits) - paced(times[i]!, hits)) * 100);
  const least = (from: number, to: number) => Number(Math.min(...steps.slice(from * 100, to * 100)).toFixed(3));
  const undone = times.map((t) => backwards(t, 6, 2));
  expect({
    before: paced(1, hits), stands: least(1.1, 1.2), between: least(1.4, 2.9), slow: least(3.3, 4), after: least(5, 6), fastest: Number(Math.max(...steps).toFixed(3)), slowest: least(0, 6) >= 0,
    undone: [undone[0], undone.at(-1)], isEverForwards: undone.some((at, i) => i > 0 && at > undone[i - 1]!),
  }).toEqual({ before: 1, stands: 0, between: 1, slow: 0.25, after: 1, fastest: 1, slowest: true, undone: [6, 0], isEverForwards: false });
});

test("the wood is behind every crack from the start, its air and its light are there once the halls have gone, and neither the holes nor the light of the hall come back but with the time", async () => {
  const scene = Object.assign(new THREE.Scene(), { fog: new THREE.FogExp2("#2b1a2c", 0.028), environmentIntensity: 0.05 });
  const tunnel = { falls: null, openings: [] } as NonNullable<Stage["railway"]>["tunnel"];
  const audio = new Proxy({}, { get: () => () => undefined }) as GameAudio;
  let holes: readonly Gap[] = [];
  const daylight = { ...openAir(), setOpenings: (openings: readonly Gap[]) => void (holes = openings) };
  daylightUniforms.uForestAir.value.set("#c0c890");
  const smash = await Smash.load({ ...SMASHES.cats!, sunSide: 14, shade: { from: 4 } }, { scene, audio, gfx: { camera: { aspect: 16 / 9 }, reducedMotion: false, dip: () => undefined, fadeTo: async () => undefined }, railway: { tunnel, daylight } });
  const wood = () => scene.children.some((child) => child.visible && child.renderOrder === 7);
  const at = (since: number) => (smash.update(since, WAGON_Z), { wood: wood(), holes: holes.length, isDaylit: scene.environmentIntensity > 0.12, fog: scene.fog.color.getHexString(), shade: Number(daylight.shade.toFixed(1)), sunSide: daylight.sunSide });
  const seen = [2, 4, 8, 4].map(at);
  smash.dispose();
  const [hall, air] = ["2b1a2c", "c0c890"];
  expect({ seen, left: scene.children.length }).toEqual({
    seen: [{ wood: false, holes: 0, isDaylit: false, fog: hall, shade: 0, sunSide: null }, { wood: true, holes: 0, isDaylit: false, fog: hall, shade: 0, sunSide: null }, { wood: true, holes: 0, isDaylit: true, fog: air, shade: 1, sunSide: 14 }, { wood: true, holes: 0, isDaylit: false, fog: hall, shade: 0, sunSide: null }],
    left: 0,
  });
});

test("the rubber takes each thing in the room once it has gone over it, the large ones last, and leaves only the light", async () => {
  const scene = Object.assign(new THREE.Scene(), { background: new THREE.Color() });
  const audio = new Proxy({}, { get: () => () => undefined }) as GameAudio;
  const thing = (size: number) => new THREE.Mesh(new THREE.BoxGeometry(size, size, size));
  const [room, spoon, light, sunPatch] = [thing(6), thing(0.1), new THREE.SpotLight(), thing(1)] as const;
  // As high as the first stroke.
  spoon.position.set(0, 1.9, -1);
  sunPatch.visible = false;
  scene.add(room, spoon, light, sunPatch);
  const fall = await RubberFall.load({ scene, audio, gfx: { camera: { aspect: 16 / 9 }, reducedMotion: false, dip: () => undefined, fadeTo: async () => undefined }, eyesAt: 0.95, isUpright: false, hasSeenIt: false });
  fall.start();
  const seen: object[] = [];
  let age = 0;
  for (const until of [2, 4, SMASHES.rubber!.over + 0.1]) {
    let isOver = false;
    for (; age < until; age += DT) {
      // The room shows whatever it holds in every frame, as it does the wooden machine.
      room.visible = spoon.visible = sunPatch.visible = true;
      isOver = fall.update(DT);
      fall.keepGone();
    }
    seen.push({ room: room.visible, spoon: spoon.visible, light: light.visible, sunPatch: sunPatch.visible, isOver });
  }
  fall.dispose();
  expect(seen).toEqual([
    { room: true, spoon: false, light: true, sunPatch: true, isOver: false },
    { room: false, spoon: false, light: true, sunPatch: false, isOver: false },
    { room: false, spoon: false, light: true, sunPatch: false, isOver: true },
  ]);
});

/** The worker, without one. `breaks` is what goes wrong with it. */
function inProcess(breaks?: "atOnce" | "later" | "silently"): object {
  return class {
    onmessage: ((event: { data: "ready" | Recording }) => void) | null = null;
    onerror: ((event: { preventDefault(): void }) => void) | null = null;
    private isGone = false;
    constructor() {
      if (breaks === "atOnce") throw new Error("not on this page");
      setTimeout(() => (breaks === "later" ? this.onerror?.({ preventDefault() {} }) : this.onmessage?.({ data: "ready" })));
    }
    postMessage(job: Job): void {
      if (breaks !== "silently") setTimeout(() => !this.isGone && this.onmessage?.({ data: tumble(job) }));
    }
    terminate(): void {
      this.isGone = true;
    }
  };
}
const YAMS_BURST = 8.1;
interface Asked { search?: string; Worker?: object | null; quality?: "low" | "high"; rolls?: number; jumpsTo?: number }
/** The yams from the first go on, with the switch as it is or as it is asked for. It waits before the blow, as a player does. */
async function yamsFall({ search = "?collide", Worker = inProcess(), quality = "high", rolls = 0, jumpsTo = 5 }: Asked = {}) {
  vi.stubGlobal("location", { search });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("Worker", Worker);
  const { pieces, openings } = hallsOf("market");
  const tunnel = { falls: null, openings } as NonNullable<Stage["railway"]>["tunnel"];
  const audio = new Proxy({}, { get: () => () => undefined }) as GameAudio;
  const smash = await Smash.load(SMASHES.yams!, { scene: new THREE.Scene(), audio, gfx: { camera: { aspect: 16 / 9 }, reducedMotion: false, dip: () => undefined, fadeTo: async () => undefined }, railway: { tunnel, daylight: openAir() } });
  const at = (since: number): THREE.Matrix4[] => (smash.update(since, WAGON_Z + (since > 6 ? rolls : 0)), pieces.map(({ part, matrix }, key) => tunnel.falls?.(matrix, part, key).clone() ?? matrix));
  smash.getReady(quality);
  // Whoever comes in time has seen every frame until then, so that every piece has its way.
  for (let i = 0; i < 100; i++) at(jumpsTo < YAMS_BURST ? 3.2 + ((jumpsTo - 3.2) * i) / 99 : 3.2);
  for (const since of [jumpsTo, jumpsTo + 0.05]) at(since);
  for (let i = 0; i < 400 && !smash.collides; i++) await new Promise((done) => setTimeout(done, 5));
  return { smash, pieces, at };
}
const TIMES = Array.from({ length: 40 }, (_, i) => YAMS_BURST - 0.2 + i * 0.1);
const written = (places: readonly THREE.Matrix4[]) => JSON.stringify(places.map(({ elements }) => elements));

test("yams that knock into each other: nobody is hit, nothing ends up under the floor, and it is the same every time and backwards", { timeout: 60000 }, async () => {
  const [one, other, plain] = [await yamsFall(), await yamsFall(), await yamsFall({ search: "" })];
  const shapes = new Map(await Promise.all([...new Set(one.pieces.map(({ part }) => part))].map(async (part) => [part, await shapeOf(part)] as const)));
  const forwards = TIMES.map((since) => one.at(since));
  const back = TIMES.toReversed().map((since) => one.at(since)).toReversed();
  const formulas = TIMES.map((since) => plain.at(since));
  const hits = forwards.flatMap((places) => places.flatMap((matrix, key) => (nearest(shapes.get(one.pieces[key]!.part)!, matrix, EYE) < 0.6 ? [one.pieces[key]!.part] : [])));
  const lowest = (key: number) => Math.min(...Array.from({ length: shapes.get(one.pieces[key]!.part)!.corners.count }, (_, i) => corner.fromBufferAttribute(shapes.get(one.pieces[key]!.part)!.corners, i).applyMatrix4(forwards.at(-1)![key]!).y));
  const others = one.pieces.flatMap((_, key) => (written([forwards.at(-1)![key]!]) !== written([formulas.at(-1)![key]!]) ? [key] : []));
  expect({
    collides: one.smash.collides, hits, sunk: others.filter((key) => lowest(key) < 0).map((key) => `${one.pieces[key]!.part} ${lowest(key).toFixed(2)}`), goOtherWays: others.length > 100, sameBeforeTheBlow: written(forwards[0]!) === written(formulas[0]!),
    sameAgain: written(TIMES.flatMap((since) => other.at(since))) === written(forwards.flat()), sameBackwards: written(back.flat()) === written(forwards.flat()),
  }).toEqual({ collides: true, hits: [], sunk: [], goOtherWays: true, sameBeforeTheBlow: true, sameAgain: true, sameBackwards: true });
});

test("without a recording, the yams go exactly as they did, and stay with that", { timeout: 120000 }, async () => {
  const cases: Record<string, Asked> = {
    switchedOff: { search: "" }, noWorker: { Worker: null }, blocked: { Worker: inProcess("atOnce") }, breaks: { Worker: inProcess("later") }, neverReady: { Worker: inProcess("silently") },
    slowMachine: { quality: "low" }, wagonRolls: { rolls: 0.06 }, tooLate: { jumpsTo: 8.2 },
  };
  const seen = async (asked: Asked): Promise<string> => {
    const { smash, at } = await yamsFall(asked);
    const places = [8.3, 9.4, 10.6].flatMap((since) => at(since));
    return `${smash.collides} ${written(places)}`;
  };
  const plain = await seen({ search: "" });
  const same: Record<string, boolean> = {};
  for (const [name, asked] of Object.entries(cases)) same[name] = (await seen(asked)) === plain;
  expect(same).toEqual(Object.fromEntries(Object.keys(cases).map((name) => [name, true])));
});
