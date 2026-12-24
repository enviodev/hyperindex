/**
 * Traces the light that reaches a hall and the hub by way of their walls, and stores it in small grids of
 * probes that src/world/bounce.ts lights everything with. The same plan always gives the same files.
 * Run it again when something in src/world/bounce-plan.ts moves. Lamps can change colour and brightness
 * without it, and so can the walls and floors of the halls.
 *
 *   pnpm bake:light [hall|hub|all] [rays per probe]     (all of it takes about five minutes)
 */
import { mkdir, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MeshBVH } from "three-mesh-bvh";
import { FAIRY_LIGHTS, HALL_QUARTER, HUB, HUB_GRID, HUB_LIGHTS, probeCount, REFLECTANCES, type ProbeGrid } from "../src/world/bounce-plan.ts";
import { HALL_LENGTH, LAMP_HEIGHT } from "../src/world/hall-light.ts";
import { floorGeometry, hallGeometry, sleepersGeometry } from "../src/world/surfaces.ts";

const FOLDER = new URL("../public/assets/light/", import.meta.url);
const MOST_BOUNCES = 24;
const { lerp, smoothstep, clamp } = THREE.MathUtils;

interface Solid {
  geometry: THREE.BufferGeometry;
  /** The share of light it gives back, for every shade of the room that is traced at once. */
  shades: readonly number[];
}
/** One bulb or more that are switched together. All of one candela. */
interface Lamp {
  bulbs: THREE.Vector3[];
  /** What arrives at this distance, in a direction that points away from the bulb. */
  strength(direction: THREE.Vector3, distance: number): number;
  /** True where the game doesn't work out what comes straight from the lamp. */
  isDirectBaked: boolean;
}
interface Room {
  grid: ProbeGrid;
  solids: Solid[];
  lamps: Lamp[];
  /** Traces each probe from its mirror images too, and keeps the mean. */
  isMirrored: boolean;
}

// ---- What stands where ----

const box = ([width, height, depth]: readonly number[], [x, y, z]: readonly number[], turn = 0) => new THREE.BoxGeometry(width, height, depth).rotateY(turn).translate(x!, y!, z!);

/** Seven halls, with the lamp in the middle one: what gets further than that is nothing. */
function hallRoom(): Room {
  const pairs = REFLECTANCES.flatMap((walls) => REFLECTANCES.map((floor) => ({ walls, floor })));
  const wallShades = pairs.map(({ walls }) => walls);
  const floorShades = pairs.map(({ floor }) => floor);
  const same = (shade: number) => pairs.map(() => shade);
  const shell = hallGeometry(0.05);
  const ground = floorGeometry(0.03);
  const doorway = [box([1.2, 4, 0.2], [-2.55, 2, 0]), box([1.2, 4, 0.2], [2.55, 2, 0]), box([3.9, 1.4, 0.2], [0, 3.3, 0])];
  const sleepers = sleepersGeometry();
  const solids: Solid[] = [];
  let seed = 1;
  const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let hall = -3; hall <= 3; hall++) {
    const put = (geometry: THREE.BufferGeometry, shades: readonly number[]) => solids.push({ geometry: geometry.clone().translate(0, 0, (hall + 0.5) * HALL_LENGTH), shades });
    put(shell, wallShades);
    put(ground, floorShades);
    for (const part of doorway) put(part, same(0.35));
    put(sleepers, same(0.35));
    // Shelves, with a box on most of them, as Tunnel.arrange has them.
    for (let bay = 0; bay < 5; bay++) {
      for (const side of [-1, 1]) {
        if (chance() > 0.7) continue;
        const z = -(1.85 + bay * 2.3);
        for (const top of [0.112, 0.624, 1.126, 1.633, 2.112]) {
          put(box([0.5, 0.03, 1.1], [side * 2.72, top - 0.015, z]), same(0.3));
          for (const half of [-1, 1]) if (top < 2 && chance() < 0.6) put(box([0.45, 0.3, 0.36], [side * 2.72, top + 0.15, z + half * 0.27]), same(0.45));
        }
      }
    }
  }
  const { x, y, perSide } = FAIRY_LIGHTS;
  const lamp: Lamp = {
    bulbs: [new THREE.Vector3(0, LAMP_HEIGHT, 0)],
    // The same shade as in hall-light.ts.
    strength: (direction, distance) => lerp(0.05, 1, smoothstep(-direction.y, 0.02, 0.42)) / Math.max(distance * distance, 0.35),
    isDirectBaked: false,
  };
  const fairy: Lamp = {
    bulbs: [-1, 1].flatMap((side) => Array.from({ length: perSide }, (_, i) => new THREE.Vector3(side * x, y, ((i + 0.5) / perSide - 0.5) * HALL_LENGTH))),
    strength: (_, distance) => 1 / Math.max(distance * distance, 0.05),
    isDirectBaked: true,
  };
  return { grid: HALL_QUARTER, solids, lamps: [lamp, fairy], isMirrored: true };
}

function hubRoom(): Room {
  const { from, to, walls, ceiling, floor } = HUB.shell;
  const size = to.map((end, axis) => end - from[axis]!) as [number, number, number];
  const middle = to.map((end, axis) => (end + from[axis]!) / 2) as [number, number, number];
  const thick = 0.2;
  const slab = (axis: number, side: -1 | 1, shades: readonly number[]): Solid => ({
    geometry: box(size.map((length, other) => (other === axis ? thick : length + thick * 2)), middle.map((at, other) => (other === axis ? at + (side * (size[axis]! + thick)) / 2 : at))),
    shades,
  });
  const solids = [
    slab(1, -1, floor), slab(1, 1, ceiling), slab(0, -1, walls), slab(0, 1, walls), slab(2, -1, walls), slab(2, 1, walls),
    ...HUB.boxes.map((entry) => ({ geometry: box(entry.size, entry.middle, "turn" in entry ? entry.turn : 0), shades: entry.paint })),
  ];
  const lamps = HUB_LIGHTS.map((name): Lamp => {
    const light = HUB.lights[name];
    const position = new THREE.Vector3(...light.position);
    // As three.js has it, with decay 2.
    const fade = (distance: number) => clamp(1 - (distance / light.distance) ** 4, 0, 1) ** 2 / Math.max(distance * distance, 0.01);
    if (!("spot" in light)) return { bulbs: [position], strength: (_, distance) => fade(distance), isDirectBaked: false };
    const { target, angle, penumbra } = light.spot;
    const axis = new THREE.Vector3(...target).sub(position).normalize();
    const [edge, full] = [Math.cos(angle), Math.cos(angle * (1 - penumbra))];
    return { bulbs: [position], strength: (direction, distance) => smoothstep(direction.dot(axis), edge, full) * fade(distance), isDirectBaked: false };
  });
  return { grid: HUB_GRID, solids, lamps, isMirrored: false };
}

const ROOMS = { hall: hallRoom, hub: hubRoom };
type RoomName = keyof typeof ROOMS;

// ---- Tracing ----

/** One number after another, the same for a probe whichever thread it lands on. */
function randomFrom(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b1);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** For each lamp and shade: the mean light from all round, and that light times the direction it comes from. */
const KEPT = 4;

class Tracer {
  readonly room: Room;
  readonly shades: number;
  private readonly bvh: MeshBVH;
  private readonly normals: Float32Array;
  private readonly solidOf: Uint16Array;
  private readonly ray = new THREE.Ray();
  private readonly shadow = new THREE.Ray();

  constructor(room: Room) {
    this.room = room;
    this.shades = room.solids[0]!.shades.length;
    const pieces = room.solids.map(({ geometry }, solid) => {
      const flat = geometry.index ? geometry.toNonIndexed() : geometry;
      const piece = new THREE.BufferGeometry().setAttribute("position", flat.getAttribute("position"));
      const count = piece.getAttribute("position").count;
      return piece.setAttribute("solid", new THREE.BufferAttribute(new Uint16Array(count).fill(solid), 1));
    });
    const merged = mergeGeometries(pieces);
    merged.computeVertexNormals();
    this.normals = merged.getAttribute("normal").array as Float32Array;
    this.solidOf = merged.getAttribute("solid").array as Uint16Array;
    this.bvh = new MeshBVH(merged);
  }

  probe(index: number, rays: number): { light: Float32Array; isBuried: boolean } {
    const { grid, lamps, isMirrored } = this.room;
    const [nx, ny] = grid.probes;
    const cell = [index % nx, Math.floor(index / nx) % ny, Math.floor(index / (nx * ny))];
    const size = grid.probes.map((count, axis) => (grid.to[axis]! - grid.from[axis]!) / count) as [number, number, number];
    const middle = cell.map((at, axis) => grid.from[axis]! + (at + 0.5) * size[axis]!) as [number, number, number];
    const random = randomFrom(index);
    const light = new Float32Array(lamps.length * this.shades * KEPT);
    const mirrors = isMirrored ? [[1, 1], [-1, 1], [1, -1], [-1, -1]] : [[1, 1]];
    const share = Math.ceil(rays / mirrors.length);
    let fromBehind = 0;
    for (const [flipX, flipZ] of mirrors as [number, number][]) {
      const keep = (lamp: number, shade: number, direction: THREE.Vector3, value: number) => {
        const at = (lamp * this.shades + shade) * KEPT;
        const mean = value / mirrors.length;
        light[at]! += mean;
        light[at + 1]! += mean * direction.x * flipX;
        light[at + 2]! += mean * direction.y;
        light[at + 3]! += mean * direction.z * flipZ;
      };
      const from = new THREE.Vector3(middle[0] * flipX, middle[1], middle[2] * flipZ);
      fromBehind += this.gather(from, share, random, keep);
      for (const [i, lamp] of lamps.entries()) if (lamp.isDirectBaked) this.gatherDirect(from, size, lamp, random, (direction, value) => { for (let shade = 0; shade < this.shades; shade++) keep(i, shade, direction, value); });
    }
    return { light, isBuried: fromBehind > share * mirrors.length * 0.2 };
  }

  /** Looks from a point in every direction. Returns how many rays began behind a surface. */
  private gather(from: THREE.Vector3, rays: number, random: () => number, keep: (lamp: number, shade: number, direction: THREE.Vector3, value: number) => void): number {
    const found = new Float64Array(this.room.lamps.length * this.shades);
    const direction = new THREE.Vector3();
    const [turn, lift] = [random(), random()];
    let fromBehind = 0;
    for (let i = 0; i < rays; i++) {
      // Spread evenly over the sphere, turned differently for each probe.
      const up = 1 - 2 * ((i + lift) / rays);
      const around = 2 * Math.PI * ((i * 0.6180339887498949 + turn) % 1);
      const flat = Math.sqrt(1 - up * up);
      direction.set(Math.cos(around) * flat, up, Math.sin(around) * flat);
      found.fill(0);
      if (this.follow(from, direction, random, found)) fromBehind++;
      for (let at = 0; at < found.length; at++) if (found[at]) keep(Math.floor(at / this.shades), at % this.shades, direction, found[at]! / rays);
    }
    return fromBehind;
  }

  /** The bulbs themselves, softened over the space between probes: a probe that happens to touch one would glare. */
  private gatherDirect(from: THREE.Vector3, [width, height, depth]: readonly [number, number, number], lamp: Lamp, random: () => number, keep: (direction: THREE.Vector3, value: number) => void): void {
    const samples = 48;
    const at = new THREE.Vector3();
    const direction = new THREE.Vector3();
    for (let i = 0; i < samples; i++) {
      at.set(from.x + (random() - 0.5) * width, from.y + (random() - 0.5) * height, from.z + (random() - 0.5) * depth);
      if (!this.sees(from, at)) at.copy(from);
      for (const bulb of lamp.bulbs) {
        const distance = direction.copy(bulb).sub(at).length();
        direction.divideScalar(distance);
        const arriving = lamp.strength(direction, distance) / (4 * Math.PI * samples);
        if (arriving > 1e-8 && this.sees(at, bulb)) keep(direction, arriving);
      }
    }
  }

  private sees(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const { shadow } = this;
    shadow.origin.copy(from);
    shadow.direction.copy(to).sub(from);
    const distance = shadow.direction.length();
    shadow.direction.divideScalar(distance);
    return !this.bvh.raycastFirst(shadow, THREE.DoubleSide, 0, distance - 0.004);
  }

  /** Follows one ray from wall to wall, adding up what every lamp sends back along it. True if it began behind a surface. */
  private follow(from: THREE.Vector3, direction: THREE.Vector3, random: () => number, found: Float64Array): boolean {
    const { ray, normals, solidOf, shades } = this;
    const { lamps, solids } = this.room;
    const carried = new Array<number>(shades).fill(1);
    const normal = new THREE.Vector3();
    const toBulb = new THREE.Vector3();
    ray.origin.copy(from);
    ray.direction.copy(direction);
    let beganBehind = false;
    for (let bounce = 0; bounce < MOST_BOUNCES; bounce++) {
      const hit = this.bvh.raycastFirst(ray, THREE.DoubleSide);
      if (!hit) break;
      const corner = hit.face!.a;
      normal.fromArray(normals, corner * 3);
      if (normal.dot(ray.direction) > 0) {
        if (bounce === 0) beganBehind = true;
        normal.negate();
      }
      const paint = solids[solidOf[corner]!]!.shades;
      for (let shade = 0; shade < shades; shade++) carried[shade]! *= paint[shade]!;
      ray.origin.copy(hit.point).addScaledVector(normal, 0.002);
      for (let i = 0; i < lamps.length; i++) {
        const { bulbs, strength } = lamps[i]!;
        // Of a string of bulbs, one is tried: likelier the more it matters here.
        let total = 0;
        let chosen: THREE.Vector3 | null = null;
        for (const bulb of bulbs) {
          const distance = toBulb.copy(bulb).sub(ray.origin).length();
          const facing = toBulb.divideScalar(distance).dot(normal);
          if (facing <= 0) continue;
          const arriving = strength(toBulb.negate(), distance) * facing;
          if (arriving < 1e-7) continue;
          total += arriving;
          if (bulbs.length === 1 || random() * total < arriving) chosen = bulb;
        }
        if (!chosen || !this.sees(ray.origin, chosen)) continue;
        for (let shade = 0; shade < shades; shade++) found[i * shades + shade]! += (carried[shade]! * total) / Math.PI;
      }
      const survives = Math.min(1, Math.max(...carried) * 2);
      if (random() >= survives) break;
      for (let shade = 0; shade < shades; shade++) carried[shade]! /= survives;
      // Off again in a random direction, likelier the more it faces the way the wall does.
      const [height, around] = [2 * random() - 1, 2 * Math.PI * random()];
      const flat = Math.sqrt(1 - height * height);
      ray.direction.set(Math.cos(around) * flat, Math.sin(around) * flat, height).add(normal).normalize();
    }
    return beganBehind;
  }
}

// ---- Storing ----

/** Gives a buried probe the light of its neighbours, so a wall never drags in darkness or what is behind it. */
function fillBuried(light: Float32Array, isBuried: Uint8Array, [nx, ny, nz]: ProbeGrid["probes"]): void {
  const size = light.length / isBuried.length;
  const known = isBuried.map((buried) => 1 - buried);
  while (known.includes(0)) {
    const before = known.slice();
    if (!before.includes(1)) throw new Error("Every probe is inside something. The room's walls probably face outwards.");
    for (let index = 0; index < before.length; index++) {
      if (before[index]) continue;
      const [x, y, z] = [index % nx, Math.floor(index / nx) % ny, Math.floor(index / (nx * ny))];
      const sum = new Float32Array(size);
      let total = 0;
      for (let i = 0; i < 27; i++) {
        const [dx, dy, dz] = [(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1];
        const [ox, oy, oz] = [x + dx, y + dy, z + dz];
        if (ox < 0 || oy < 0 || oz < 0 || ox >= nx || oy >= ny || oz >= nz) continue;
        const other = ox + nx * (oy + ny * oz);
        if (!before[other]) continue;
        const weight = 1 / (dx * dx + dy * dy + dz * dz);
        total += weight;
        for (let at = 0; at < size; at++) sum[at]! += light[other * size + at]! * weight;
      }
      if (total === 0) continue;
      for (let at = 0; at < size; at++) light[index * size + at] = sum[at]! / total;
      known[index] = 1;
    }
  }
}

/** Every lamp in every shade: first all the amounts as half floats, then all the directions as three bytes. */
function packed(light: Float32Array, sources: number, { grid, isMirrored }: Room): Uint8Array {
  const count = probeCount(grid);
  const file = new Uint8Array(count * sources * 5);
  const amounts = new Uint16Array(file.buffer, 0, count * sources);
  for (let source = 0; source < sources; source++) {
    for (let probe = 0; probe < count; probe++) {
      const from = (probe * sources + source) * KEPT;
      const mean = light[from]!;
      // A lamp stops counting a hall and a half away, and shouldn't be seen to.
      const away = ((Math.floor(probe / (grid.probes[0] * grid.probes[1])) + 0.5) / grid.probes[2]) * grid.to[2];
      const fade = isMirrored ? 1 - smoothstep(away, 11, 19.2) : 1;
      const at = source * count + probe;
      amounts[at] = THREE.DataUtils.toHalfFloat(mean * Math.PI * fade);
      for (let axis = 0; axis < 3; axis++) file[count * sources * 2 + at * 3 + axis] = Math.round((clamp(light[from + 1 + axis]! / Math.max(mean, 1e-9), -1, 1) + 1) * 127.5);
    }
  }
  return file;
}

// ---- Handing it out ----

interface Job {
  room: RoomName;
  rays: number;
  part: number;
  parts: number;
}
type Traced = { probe: number; light: Float32Array; isBuried: boolean }[];

async function bake(name: RoomName, rays: number): Promise<void> {
  const started = Date.now();
  const room = ROOMS[name]();
  const count = probeCount(room.grid);
  const sources = room.lamps.length * room.solids[0]!.shades.length;
  const light = new Float32Array(count * sources * KEPT);
  const isBuried = new Uint8Array(count);
  const parts = availableParallelism();
  const trace = (part: number) =>
    new Promise<void>((done, fail) => {
      const job: Job = { room: name, rays, part, parts };
      const worker = new Worker(new URL(import.meta.url), { workerData: job });
      worker.on("error", fail);
      worker.on("message", (results: Traced) => {
        for (const result of results) {
          light.set(result.light, result.probe * sources * KEPT);
          isBuried[result.probe] = result.isBuried ? 1 : 0;
        }
        done();
      });
    });
  await Promise.all(Array.from({ length: parts }, (_, part) => trace(part)));
  fillBuried(light, isBuried, room.grid.probes);
  const file = packed(light, sources, room);
  await writeFile(new URL(`${name}.bin`, FOLDER), file);
  const buried = isBuried.reduce((sum, value) => sum + value, 0);
  console.log(`${name}.bin: ${Math.round(file.length / 1024)} kB, ${count} probes of which ${buried} inside something, ${Math.round((Date.now() - started) / 1000)} s`);
}

if (isMainThread) {
  const [only = "all", rays = "2048"] = process.argv.slice(2);
  const names = (Object.keys(ROOMS) as RoomName[]).filter((name) => only === "all" || only === name);
  if (names.length === 0 || !(Number(rays) > 0)) throw new Error(`Can't bake "${only}" with ${rays} rays. Use \`pnpm bake:light [hall|hub|all] [rays per probe]\`.`);
  await mkdir(FOLDER, { recursive: true });
  for (const name of names) await bake(name, Number(rays));
} else {
  const { room, rays, part, parts } = workerData as Job;
  const tracer = new Tracer(ROOMS[room]());
  const results: Traced = [];
  for (let probe = part; probe < probeCount(tracer.room.grid); probe += parts) results.push({ probe, ...tracer.probe(probe, rays) });
  parentPort!.postMessage(results);
}
