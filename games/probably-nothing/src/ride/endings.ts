import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { CardId } from "../collapse/cards.ts";
import { approach, clamp } from "../engine/math.ts";
import { drawnHome } from "../cabin/crayon.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { BIG_COMPUTER, DOOR, NO_OLD_LOCKS } from "../story/script.ts";
import { REST_SECONDS } from "../story/talk.ts";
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

export async function loadEnding(look: string, { found }: { found: readonly CardId[] }): Promise<Ending> {
  const materials = { rock: toySurface("card"), metal: toySurface("paint", { color: PAINT.blue }), green: toySurface("paint", { color: PAINT.green }), planks: toySurface("wood") };
  if (look === "head") return new SteelDoor(materials);
  if (look === "locks") return new DeepGallery(materials);
  if (look === "morning") return Outside.load(found);
  return new BufferStop(materials, look === "letters");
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

/** The floor, the walls and the ceiling behind the end of the line, seen from inside only. */
function darkRoom(z: number, deep: number): THREE.Mesh {
  const dark = Object.assign(toySurface("felt", { color: "#46304f" }), { side: THREE.BackSide });
  // No shadows: seen from inside, it would lie in stripes of its own.
  return new THREE.Mesh(new THREE.BoxGeometry(HALF_WIDTH * 2 + 1.8, 6.2, deep).translate(0, 3.09, z - deep / 2), dark);
}

/** A wooden stop before a cardboard wall with a drawing on it, or, once, before a large computer in the dark. */
class BufferStop implements Ending {
  readonly stopShort = 5.2;
  private readonly materials: Materials;
  private readonly machine: Machine | null;
  constructor(materials: Materials, machineBehind: boolean) {
    this.materials = materials;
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
      scene.add(solid(mergeGeometries(bars), metal), endWall(rock, z - 13), darkRoom(z, 13));
      this.machine.group.position.set(0.5, 3.75, z - 7.5);
      this.machine.group.scale.setScalar(1.15);
      scene.add(this.machine.group);
    } else {
      const drawing = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.74), new THREE.MeshStandardMaterial({ map: canvasTexture(drawnHome()), transparent: true, roughness: 1, depthWrite: false }));
      drawing.position.set(0, 1.9, z + 0.03);
      drawing.receiveShadow = true;
      scene.add(endWall(rock, z), drawing);
    }
  }
  update(_ride: Ride, dt: number): void {
    if (!this.machine) return;
    this.machine.awake = approach(this.machine.awake, 0.35, 0.4, dt);
    this.machine.update(dt);
  }
  async arrive({ services: { talk } }: Ride): Promise<void> {
    // Long enough to see the drawing, or the dark.
    await wait(this.machine ? 2 : 0.8);
    while (talk.busy) await wait(0.2);
    if (this.machine) await talk.say(BIG_COMPUTER);
    await wait(this.machine ? 1 : 0.4);
  }
}
/** At the end of the line, and what was behind it. */
class SteelDoor implements Ending {
  readonly stopShort = 6.6;
  private readonly materials: Materials;
  private readonly door = new THREE.Group();
  private readonly bulb = new THREE.MeshBasicMaterial();
  private readonly lamp = new THREE.PointLight("#ff2a18", 5, 12, 2);
  private readonly machine = new Machine();
  /** What the machine is seen by, once the door is open. */
  private readonly glow = new THREE.PointLight("#8fd8ff", 0, 9, 1.6);
  private readonly shown = new THREE.Color(4, 0.25, 0.15);
  private readonly goal = new THREE.Color(4, 0.25, 0.15);
  private readonly sign = new Spot(new THREE.Vector3(), 3.2);
  private asks: LastLight | null = null;
  private slide = 0;
  private opening = false;

  constructor(materials: Materials) {
    this.materials = materials;
  }
  start(ride: Ride): void {
    const z = ride.tunnel.endZ;
    const { rock, green, metal } = this.materials;
    const { scene } = ride;
    const doorway = new THREE.Path([[-1.45, 0], [-1.45, 3], [1.45, 3], [1.45, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
    scene.add(endWall(rock, z, doorway), endWall(rock, z - 12), darkRoom(z, 12));
    scene.add(solid(mergeGeometries([beam(0.3, 3.3, 0.4, -1.55, 1.65, z), beam(0.3, 3.3, 0.4, 1.55, 1.65, z), beam(3.6, 0.32, 0.44, 0, 3.12, z)]), metal));
    const slabs = [beam(3, 3, 0.16, 0, 1.5, 0)];
    for (const x of [-1.2, -0.4, 0.4, 1.2]) slabs.push(beam(0.12, 2.9, 0.12, x, 1.5, 0.12));
    for (const y of [0.35, 1.05, 2.6]) slabs.push(beam(2.9, 0.12, 0.14, 0, y, 0.12));
    const label = new Label([{ text: "THE HELPLINE", size: 250, font: FONTS.sign, weight: 700 }, { text: "please don't knock", size: 136, font: FONTS.hand, weight: 400 }], 2.5, 0.92, { background: "#f3e7c9", ink: "#8f2a20", border: "#8f2a20" }, 0.1);
    label.mesh.position.set(0, 1.78, 0.21);
    this.door.add(solid(mergeGeometries(slabs), green), label.mesh);
    // It slides away behind the wall, with everything that is on it.
    this.door.position.z = z - 0.28;
    scene.add(this.door);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.085, 20, 14), this.bulb);
    bulb.position.set(0, 3.42, z + 0.3);
    const cage = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.012, 8, 24), this.materials.metal);
    cage.position.copy(bulb.position);
    this.lamp.position.set(0, 3.35, z + 0.7);
    scene.add(bulb, cage, this.lamp);
    this.machine.group.position.set(0.25, 3.1, z - 3.6);
    this.glow.position.set(0.9, 1.7, z - 1.2);
    scene.add(this.machine.group, this.glow);
    this.sign.position.set(0, 1.78, z);
    ride.sounds.willNearDarkHall();
  }
  update(ride: Ride, dt: number): void {
    this.asks?.update(ride, dt);
    this.shown.lerp(this.goal, 1 - Math.exp(-2.5 * dt));
    this.bulb.color.copy(this.shown);
    this.lamp.color.copy(this.shown).multiplyScalar(0.25);
    if (this.opening) this.slide = Math.min(1.9, this.slide + dt * 0.36);
    this.door.position.x = -this.slide;
    this.machine.awake = clamp(this.slide, 0, 1);
    this.glow.intensity = 14 * this.machine.awake;
    this.machine.update(dt);
    ride.sounds.nearDarkHall(ride.remaining);
    if (ride.hallIndex > 24) ride.services.audio.setRigs(0.15);
  }
  async arrive(ride: Ride): Promise<void> {
    const { audio, talk } = ride.services;
    audio.gateMusic(0.15, 3);
    void talk.say(DOOR.shut, { after: REST_SECONDS });
    ride.spots.push(this.sign);
    this.asks = new LastLight([this.sign], DOOR.shut[0]!);
    await this.sign.lit();
    this.goal.set(3, 1.5, 0.3);
    audio.clunk();
    audio.gateMusic(0, 1);
    this.opening = true;
    audio.door(5);
    audio.cryo(0.17);
    await wait(3.4);
    await talk.say(DOOR.open);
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
    ride.sounds.willNearDarkHall();
  }
  update(ride: Ride, dt: number): void {
    this.machine.update(dt);
    ride.sounds.nearDarkHall(ride.remaining);
  }
  async arrive(ride: Ride): Promise<void> {
    const { talk, audio } = ride.services;
    while (talk.busy) await wait(0.2);
    audio.gateMusic(1, 2);
    await wait(2);
    await talk.say(NO_OLD_LOCKS, { after: REST_SECONDS });
    await wait(1);
  }
}

