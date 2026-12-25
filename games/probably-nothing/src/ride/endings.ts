import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Chapter } from "../../shared/chapters.ts";
import type { CardId } from "../collapse/cards.ts";
import { approach, clamp } from "../engine/math.ts";
import { drawnHome } from "../cabin/crayon.ts";
import { canvasTexture, FONTS, plateTexture } from "../engine/text.ts";
import { LIGHT_THE_PLATE } from "../story/job-lines.ts";
import { DOOR } from "../story/script.ts";
import { beam, HALF_WIDTH } from "../world/surfaces.ts";
import { Machine } from "./machine.ts";
import { toySurface } from "../world/toys.ts";
import { Label, PAINT } from "../world/workshop.ts";
import type { Ride } from "./ride.ts";
import { Outside } from "./outside.ts";
import { LastLight, Spot } from "./spot.ts";

/** What is at the end of the line. */
export interface Ending {
  /** Metres before the end of the tunnel that the cart stops. Less than nothing is out of the other side. */
  readonly stopShort: number;
  /** Metres between the end of the tunnel and what the lamp falls on there, if it isn't the same place. */
  readonly depth?: number;
  /** 0 to 1: how much of the torch it leaves. All of it, if it doesn't say. */
  readonly torch?: number;
  start(ride: Ride): void;
  update(ride: Ride, dt: number): void;
  /** The cart has stopped. Resolves when it is time to go. */
  arrive(ride: Ride): Promise<void>;
  dispose?(): void;
}

export const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
export const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

export async function loadEnding(look: string, chapter: Chapter, { found }: { found: readonly CardId[] }): Promise<Ending> {
  const materials = { rock: toySurface("card"), metal: toySurface("paint", { color: PAINT.blue }), green: toySurface("paint", { color: PAINT.green }), planks: toySurface("wood") };
  if (look === "head") return new SteelDoor(materials);
  if (look === "locks") return new DeepGallery(materials);
  if (look === "morning") return Outside.load(found);
  return new BufferStop(materials, chapter.seedWords, look === "letters");
}
type Materials = Record<"rock" | "metal" | "green" | "planks", THREE.MeshStandardMaterial>;

/** Shuts the line off from wall to wall, whatever the walls are like. */
export function endWall(material: THREE.Material, z: number, hole?: THREE.Path): THREE.Mesh {
  const [half, high] = [HALF_WIDTH + 0.9, 6.2];
  const shape = new THREE.Shape([[-half, 0], [half, 0], [half, high], [-half, high]].map(([x, y]) => new THREE.Vector2(x, y)));
  if (hole) shape.holes.push(hole);
  const geometry = new THREE.ShapeGeometry(shape);
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 3.25, uv.getY(i) / 3.25);
  const wall = solid(geometry, material);
  wall.position.z = z;
  return wall;
}

/** One of the words, painted on a board, to be read from a moving wagon. */
function wordSign(word: string): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  return new Label([{ text: word, size: 450, font: FONTS.hand, weight: 700 }], SIGN.width, SIGN.height, { background: "#d9b67c", ink: "#2b1710", wear: 0.1 }, 0).mesh;
}
const SIGN = { width: 1.5, height: 0.56 };

/** A wooden stop, a cardboard wall, and most of the time a word on it. */
class BufferStop implements Ending {
  readonly stopShort = 5.2;
  private readonly materials: Materials;
  private readonly words: string[];
  private readonly plates: { spot: Spot; plate: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>; glow: number }[] = [];
  private readonly machine: Machine | null;
  private asks: LastLight | null = null;
  constructor(materials: Materials, words: string[], machineBehind: boolean) {
    this.materials = materials;
    this.words = words;
    this.machine = machineBehind ? new Machine() : null;
  }
  start(ride: Ride): void {
    const z = ride.tunnel.endZ;
    const { rock, metal, planks } = this.materials;
    const { scene } = ride;
    scene.add(solid(mergeGeometries([beam(1.9, 0.3, 0.34, 0, 0.86, z + 1.6), beam(0.24, 1.1, 0.24, -0.6, 0.5, z + 1.5), beam(0.24, 1.1, 0.24, 0.6, 0.5, z + 1.5)]), planks));
    const red = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.25, 0.12) }));
    red.position.set(0, 1.12, z + 1.7);
    scene.add(red);
    if (this.machine) {
      // Bars, and the dark, and something gold a good way down it.
      const bars: THREE.BufferGeometry[] = [];
      for (let x = -HALF_WIDTH; x <= HALF_WIDTH; x += 0.42) bars.push(new THREE.CylinderGeometry(0.045, 0.045, 4.6, 10).translate(x, 2.3, z).toNonIndexed());
      for (const y of [0.4, 1.9, 3.4]) bars.push(beam(HALF_WIDTH * 2, 0.12, 0.08, 0, y, z));
      scene.add(solid(mergeGeometries(bars), metal), endWall(rock, z - 13));
      const dark = toySurface("felt", { color: "#46304f" });
      scene.add(solid(new THREE.BoxGeometry(HALF_WIDTH * 2 + 1.8, 6.2, 13).translate(0, 3.09, z - 6.5), Object.assign(dark, { side: THREE.BackSide })));
      this.machine.group.position.set(0.5, 3.75, z - 7.5);
      this.machine.group.scale.setScalar(1.15);
      scene.add(this.machine.group);
    } else {
      const drawing = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.74), new THREE.MeshStandardMaterial({ map: canvasTexture(drawnHome()), transparent: true, roughness: 1, depthWrite: false }));
      drawing.position.set(0, 1.9, z + 0.03);
      drawing.receiveShadow = true;
      scene.add(endWall(rock, z), drawing);
    }
    for (const [i, word] of this.words.entries()) {
      const plate = wordSign(word);
      const x = (i - (this.words.length - 1) / 2) * 1.8;
      plate.position.set(x, 1.95, z + (this.machine ? 0.07 : 0.34));
      scene.add(solid(beam(SIGN.width + 0.12, SIGN.height + 0.12, this.machine ? 0.03 : 0.3, x, 1.95, z + (this.machine ? 0.04 : 0.17)), planks), plate);
      const spot = new Spot(plate.position.clone(), 0.7);
      this.plates.push({ spot, plate, glow: 0 });
      ride.spots.push(spot);
    }
  }
  update(ride: Ride, dt: number): void {
    this.asks?.update(ride, dt);
    const glint = (this.asks?.glint ?? 0) * 0.6;
    for (const entry of this.plates) {
      entry.glow = approach(entry.glow, entry.spot.read ? 0.16 : entry.spot.share * 0.08 + glint * 0.7, entry.spot.read ? 4 : 9, dt);
      entry.plate.material.emissiveIntensity = entry.glow;
    }
    if (this.machine) {
      this.machine.awake = approach(this.machine.awake, 0.35, 0.4, dt);
      this.machine.update(dt);
    }
  }
  async arrive(ride: Ride): Promise<void> {
    const { audio, talk } = ride.services;
    this.asks = new LastLight(this.plates.map(({ spot }) => spot), LIGHT_THE_PLATE);
    for (const { spot } of this.plates) void spot.lit().then(() => audio.plate());
    await Promise.all(this.plates.map(({ spot }) => spot.lit()));
    await Promise.all([talk.say([]), wait(this.words.length ? 1.6 : 2.5)]);
    while (talk.busy) await wait(0.2);
    await wait(0.6);
  }
}

/** The Rate Limiter, and what it was shut on. */
class SteelDoor implements Ending {
  readonly stopShort = 6.6;
  private readonly materials: Materials;
  private readonly door = new THREE.Group();
  private readonly bulb = new THREE.MeshBasicMaterial();
  private readonly lamp = new THREE.PointLight("#ff2a18", 5, 12, 2);
  private readonly machine = new Machine();
  private readonly shown = new THREE.Color(4, 0.25, 0.15);
  private readonly goal = new THREE.Color(4, 0.25, 0.15);
  private readonly hatch: Spot;
  private readonly date: Spot;
  private readonly plate: THREE.Mesh;
  private asks: LastLight | null = null;
  private slide = 0;
  private opening = false;

  constructor(materials: Materials) {
    this.materials = materials;
    this.hatch = new Spot(new THREE.Vector3(), 3.2);
    this.date = new Spot(new THREE.Vector3(), 0.9);
    const now = new Date();
    const map = plateTexture(
      [
        { text: now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }), size: 82 },
        { text: String(now.getFullYear()), size: 170 },
        { text: now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), size: 82 },
      ],
      768,
      480,
      { background: "#d9b161", ink: "#1f1503", border: "#3b290c", wear: 0.05 },
    );
    this.plate = solid(new THREE.PlaneGeometry(1.25, 0.78), new THREE.MeshStandardMaterial({ map, metalness: 0.7, roughness: 0.25, emissiveMap: map, emissive: "#ffd9a0", emissiveIntensity: 0.12 }));
  }
  start(ride: Ride): void {
    const z = ride.tunnel.endZ;
    const { rock, green, metal } = this.materials;
    const { scene } = ride;
    const doorway = new THREE.Path([[-1.45, 0], [-1.45, 3], [1.45, 3], [1.45, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
    scene.add(endWall(rock, z, doorway), endWall(rock, z - 12));
    scene.add(solid(mergeGeometries([beam(0.3, 3.3, 0.4, -1.55, 1.65, z), beam(0.3, 3.3, 0.4, 1.55, 1.65, z), beam(3.6, 0.32, 0.44, 0, 3.12, z)]), metal));
    const slabs = [beam(3, 3, 0.16, 0, 1.5, 0)];
    for (const x of [-1.2, -0.4, 0.4, 1.2]) slabs.push(beam(0.12, 2.9, 0.12, x, 1.5, 0.12));
    for (const y of [0.35, 1.05, 2.6]) slabs.push(beam(2.9, 0.12, 0.14, 0, y, 0.12));
    this.door.add(solid(mergeGeometries(slabs), green));
    const slot = solid(beam(0.62, 0.17, 0.05, 0, 1.78, 0.2), metal);
    const dark = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.08), new THREE.MeshBasicMaterial({ color: "#000" }));
    dark.position.set(0, 1.78, 0.23);
    const label = plateTexture([{ text: "PLEASE TAKE A NUMBER", size: 72 }], 720, 130, { background: "#ddd6c2", ink: "#1f1c18", border: "#1f1c18", wear: 1 });
    const notice = solid(new THREE.PlaneGeometry(0.9, 0.163), new THREE.MeshStandardMaterial({ map: label, roughness: 0.6 }));
    notice.position.set(0, 1.42, 0.2);
    this.door.add(slot, dark, notice);
    this.door.position.z = z - 0.2;
    scene.add(this.door);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.085, 20, 14), this.bulb);
    bulb.position.set(0, 3.42, z + 0.3);
    const cage = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.012, 8, 24), this.materials.metal);
    cage.position.copy(bulb.position);
    this.lamp.position.set(0, 3.35, z + 0.7);
    scene.add(bulb, cage, this.lamp);
    this.plate.position.set(2.32, 1.75, z + 0.14);
    this.plate.rotation.y = -0.22;
    scene.add(this.plate);
    this.machine.group.position.set(0, 3.3, z - 6);
    scene.add(this.machine.group);
    this.hatch.position.set(0, 1.78, z);
    this.date.position.copy(this.plate.position);
  }
  update(ride: Ride, dt: number): void {
    this.asks?.update(ride, dt);
    this.shown.lerp(this.goal, 1 - Math.exp(-2.5 * dt));
    this.bulb.color.copy(this.shown);
    this.lamp.color.copy(this.shown).multiplyScalar(0.25);
    if (this.opening) this.slide = Math.min(1.25, this.slide + dt * 0.24);
    this.door.position.x = -this.slide;
    this.machine.awake = clamp(this.slide, 0, 1);
    this.machine.update(dt);
    if (ride.hallIndex > 24) ride.services.audio.setRigs(0.04);
  }
  async arrive(ride: Ride): Promise<void> {
    const { audio, talk } = ride.services;
    audio.gateMusic(0.15, 3);
    audio.horn();
    await talk.say(DOOR.opening);
    ride.spots.push(this.hatch);
    this.asks = new LastLight([this.hatch], DOOR.opening[1]!);
    await this.hatch.lit();
    this.goal.set(3, 1.5, 0.3);
    audio.clunk();
    await talk.say(DOOR.limiter);
    ride.spots.push(this.date);
    this.asks = new LastLight([this.date], LIGHT_THE_PLATE);
    await this.date.lit();
    audio.plate();
    audio.gateMusic(0, 1);
    await talk.say(DOOR.date);
    this.opening = true;
    audio.door(5);
    audio.cryo(0.17);
    await wait(3.4);
    await talk.say(DOOR.after);
    await wait(0.6);
  }
}

/** Where it hangs. */
class DeepGallery implements Ending {
  readonly stopShort = 6.5;
  private readonly machine = new Machine();
  private readonly materials: Materials;
  constructor(materials: Materials) {
    this.materials = materials;
  }
  start(ride: Ride): void {
    const z = ride.tunnel.endZ;
    ride.scene.add(endWall(this.materials.rock, z - 0.2));
    this.machine.group.position.set(0, 3.35, z + 1.7);
    this.machine.group.scale.setScalar(1.05);
    this.machine.awake = 1;
    ride.scene.add(this.machine.group);
  }
  update(_ride: Ride, dt: number): void {
    this.machine.update(dt);
  }
  async arrive(ride: Ride): Promise<void> {
    const { talk, audio } = ride.services;
    while (talk.busy) await wait(0.2);
    audio.gateMusic(1, 2);
    await wait(5.5);
  }
}

