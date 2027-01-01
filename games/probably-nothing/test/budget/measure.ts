import { readFileSync, statSync } from "node:fs";
import * as CANNON from "cannon-es";
import * as THREE from "three";
import { type Costs, countCosts, materialsOf, type Part, partsOf, texturesOf } from "../../src/engine/count-costs.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { nameOf } from "../model/eye.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { PICTURE, SCREENS, type World } from "../model/world.ts";
import type { Measured } from "../budgets.ts";
import { timesWorkedOut } from "./dots.ts";
import { readsOfAWall } from "./reads.ts";

const PUBLIC = new URL("../../public/", import.meta.url);
/** Overdraw is looked at in every third hall: it is the dearest to count, and hardly changes from one to the next. */
const LOOKS_EVERY = 3;

/** One of the dearest things of a hall: `padlock 113 times 928 = 105k`. */
export interface Dear {
  name: string;
  many: number;
  triangles: number;
}
export interface MeasuredRide {
  costs: Measured;
  /** The hall with the most triangles, and what most of them are. */
  dearest: { hall: number; things: Dear[] };
  /** What was made for this ride alone, and is still there after it. */
  left: string[];
  /** Of the wagon by itself, with all that is fixed to it. */
  desk: Pick<Measured, "triangles" | "draws" | "lights" | "geometryKb">;
}

/** Every body that is in a world of its own, whoever has made that. */
const worlds = new Set<CANNON.World>();
const { addBody } = CANNON.World.prototype;
CANNON.World.prototype.addBody = function (this: CANNON.World, body: CANNON.Body) {
  worlds.add(this);
  return addBody.call(this, body);
};

/** Files that somebody has asked for, by their addresses. Pictures come by themselves, and are found on what they are drawn on. */
const asked = new Set<string>();
/** Call it once the page is there. */
export function watchFiles(): void {
  const { fetch } = globalThis;
  globalThis.fetch = (address, options) => {
    asked.add(String(address instanceof Request ? address.url : address));
    return fetch(address, options);
  };
}
/** Of a file of the game. What is written into its own address was in the program already. */
const bytesOf = (address: string): number => (/^(data|blob|https?):/.test(address) ? 0 : statSync(new URL(address.split("?")[0]!.replace(/^\.?\//, ""), PUBLIC)).size);
const kb = (bytes: number): number => bytes / 1024;

type OnCard = THREE.BufferGeometry | THREE.Texture | THREE.Material;
/** What a graphics card keeps for a ride, and by which name somebody finds it. */
function* onCard(root: THREE.Object3D, lent: THREE.Object3D): Generator<{ thing: OnCard; name: string }> {
  if (root === lent) return;
  if (root instanceof THREE.Mesh || root instanceof THREE.Points || root instanceof THREE.Line) {
    const name = nameOf(root);
    yield { thing: root.geometry as THREE.BufferGeometry, name: `shape of ${name}` };
    for (const material of materialsOf(root)) {
      yield { thing: material, name: `${material.type} of ${name}` };
      for (const picture of texturesOf(material)) yield { thing: picture, name: `picture on ${name}` };
    }
  }
  for (const child of root.children) yield* onCard(child, lent);
}
/** Was there after a ride was over: the next one has it again. */
const shared = new WeakSet<OnCard>();
const gone = new WeakSet<OnCard>();
class Made {
  private readonly things = new Map<OnCard, string>();
  look(scene: THREE.Object3D, lent: THREE.Object3D): void {
    for (const { thing, name } of onCard(scene, lent)) {
      if (this.things.has(thing)) continue;
      this.things.set(thing, name);
      (thing as THREE.BufferGeometry).addEventListener("dispose", () => void gone.add(thing));
    }
  }
  /** Once the ride is over. */
  get left(): string[] {
    const left = [...this.things].filter(([thing]) => !gone.has(thing));
    const own = left.filter(([thing]) => !shared.has(thing));
    for (const [thing] of left) shared.add(thing);
    return [...new Set(own.map(([, name]) => name))].sort();
  }
}

/** Everything whose own place has changed: what is on something that moves goes along for nothing. */
class Places {
  private was = new Map<string, readonly number[]>();
  private read(scene: THREE.Object3D): Map<string, readonly number[]> {
    const places = new Map<string, readonly number[]>();
    scene.traverseVisible((node) => {
      places.set(node.uuid, [...node.matrix.elements]);
      if (node instanceof THREE.InstancedMesh) for (let i = 0; i < node.count; i++) places.set(`${node.uuid} ${i}`, [...(node.instanceMatrix.array.slice(i * 16, i * 16 + 16) as Float32Array)]);
    });
    return places;
  }
  start(scene: THREE.Object3D): void {
    this.was = this.read(scene);
  }
  changed(scene: THREE.Object3D): number {
    return [...this.read(scene)].filter(([id, now]) => this.was.get(id)?.some((value, i) => Math.abs(value - now[i]!) > 1e-6)).length;
  }
}

/** Reels that are there on every ride: those of the den and of the end of all. */
const EVERYWHERE = ["cabin", "collapse"];
const VOICES = JSON.parse(readFileSync(new URL("audio/voices.json", PUBLIC), "utf8")) as Record<string, Record<string, readonly [start: number, seconds: number]>>;
/** A sound that is ready to play has a number of four bytes for each of so many parts of a second. */
const SAMPLES = 48_000, BYTES_A_SAMPLE = 4;
const decodedMb = (reel: string): number => (Math.max(0, ...Object.values(VOICES[reel] ?? {}).map(([start, seconds]) => start + seconds)) * SAMPLES * BYTES_A_SAMPLE) / 2 ** 20;

const dearestOf = (parts: readonly Part[]): Dear[] => parts.map(({ mesh, many, triangles }) => ({ name: nameOf(mesh), many, triangles: Math.round(triangles) })).sort((a, b) => b.many * b.triangles - a.many * a.triangles).slice(0, 5);

/** Goes through a ride, a hall at a time, and tells what it has left behind. */
async function goThrough(world: World, id: string, each: (ride: Ride, hall: number) => Promise<void> | void): Promise<string[]> {
  world.startAgain({ size: SCREENS.phone });
  const ride = await world.ride(id), made = new Made();
  for (let hall = 0; hall < ride.tunnel.halls.length; hall++) {
    ride.skipTo(hall);
    await world.step(ride, PICTURE * 2);
    await each(ride, hall);
    made.look(ride.scene, world.services.cueCard.group);
  }
  ride.dispose();
  return made.left;
}
/** What stands still is only in a world of bodies while a toy is on its way past it, so one is thrown at the shelves on each side, in the middle of the hall. */
async function bodiesRoundToys(world: World, ride: Ride, hall: number): Promise<number> {
  const toys = [-1, 1].map((side) => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12));
    ball.position.set(side * 1.6, 1.2, -(hall + 0.5) * HALL_LENGTH);
    return ride.physics.add(ball, "ball", 0.2, new THREE.Vector3(side * 4, 0, 0));
  });
  let most = 0;
  for (let picture = 0; picture < 6; picture++) {
    await world.step(ride, PICTURE);
    most = Math.max(most, [...worlds].reduce((sum, { bodies }) => sum + bodies.length, 0));
  }
  for (const toy of toys) ride.physics.remove(toy);
  return most;
}
export async function measureRide(world: World, id: string): Promise<MeasuredRide> {
  const before = new Set(asked);
  worlds.clear();
  const most = { triangles: 0, torchTriangles: 0, sunTriangles: 0, draws: 0, lights: 0, programs: 0, bodies: 0, geometryKb: 0, dotsPerDot: 0, largestPart: 0, movingThings: 0 };
  let dearest: MeasuredRide["dearest"] = { hall: 0, things: [] };
  let desk: Costs | null = null;
  let readsPerDot = 0;
  const pictures = new Set<string>();
  await goThrough(world, id, async (ride, hall) => {
    const costs = countCosts(ride.scene), parts = [...partsOf(ride.scene)];
    const now = {
      triangles: Math.round(costs.triangles), torchTriangles: Math.round(costs.torchTriangles), sunTriangles: Math.round(costs.sunTriangles), draws: costs.draws, lights: costs.lights, programs: costs.programs.size, geometryKb: kb(costs.geometryBytes),
      largestPart: Math.round(Math.max(...parts.map(({ triangles }) => triangles))),
      dotsPerDot: hall % LOOKS_EVERY === 0 ? timesWorkedOut(ride.scene, world.services.gfx.camera) : 0,
    };
    if (now.triangles > most.triangles) dearest = { hall, things: dearestOf(parts) };
    for (const [name, value] of Object.entries(now)) most[name as keyof typeof now] = Math.max(most[name as keyof typeof now], value);
    if (hall === 0) [desk, readsPerDot] = [countCosts(ride.cart.group), readsOfAWall(ride)];
    for (const { image } of costs.textures) if (typeof (image as HTMLImageElement | undefined)?.src === "string") pictures.add((image as HTMLImageElement).src);
    const places = new Places();
    places.start(ride.scene);
    await world.step(ride, PICTURE);
    most.movingThings = Math.max(most.movingThings, places.changed(ride.scene));
  });
  for (const picture of pictures) asked.add(picture);
  // Its voices are asked for by somebody who isn't here.
  const files = [...[...asked].filter((address) => !before.has(address)), `audio/${id}.mp3`];
  // And once more: what is only made for the first ride of its kind is there already, and a toy that is thrown moves nothing that has still to be counted.
  const left = await goThrough(world, id, async (ride, hall) => {
    most.bodies = Math.max(most.bodies, await bodiesRoundToys(world, ride, hall));
  });
  const wagon = desk! as Costs;
  return {
    costs: { ...most, readsPerDot, voicesMb: [...EVERYWHERE, id].reduce((sum, reel) => sum + decodedMb(reel), 0), filesKb: kb(files.reduce((sum, address) => sum + bytesOf(address), 0)) },
    dearest, left, desk: { triangles: Math.round(wagon.triangles), draws: wagon.draws, lights: wagon.lights, geometryKb: kb(wagon.geometryBytes) },
  };
}
