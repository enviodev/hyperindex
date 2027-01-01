import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { CardId } from "../collapse/cards.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { drawnHome } from "../cabin/crayon.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { Breathing } from "../cabin/dark-breathing.ts";
import { BOARD_MIDDLE, Switchboard } from "../play/machines/switchboard.ts";
import { BEHIND_THE_BARS, type Caller, DOOR, SWITCHBOARD } from "../story/script.ts";
import { REST_SECONDS } from "../story/talk.ts";
import { beam, HALF_WIDTH } from "../world/surfaces.ts";
import { LitWire } from "./lit-wire.ts";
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

/** Seconds that the curtain takes to close after a ride. Whoever has the last word may still finish it meanwhile. */
export const CURTAIN_SECONDS = 1.1;

export const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** The waits of an ending that somebody may leave before it is over. From then on none of them ends: nothing more is said about a place in the room. */
export class Waits {
  private isLeft = false;
  readonly wait = (seconds: number) => new Promise<void>((done) => setTimeout(() => this.isLeft || done(), seconds * 1000));
  leave(): void {
    this.isLeft = true;
  }
}
export const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

export async function loadEnding(look: string, { found }: { found: readonly CardId[] }): Promise<Ending> {
  const materials = { rock: toySurface("card"), metal: toySurface("paint", { color: PAINT.blue }), green: toySurface("paint", { color: PAINT.green }), planks: toySurface("wood") };
  if (look === "head") return new SteelDoor(materials);
  if (look === "locks") return DeepGallery.load(materials);
  if (look === "morning") return Outside.load(found);
  if (look === "letters") return BarsInTheDark.load(materials);
  return new BufferStop(materials);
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

/** The floor, the walls and the ceiling behind the end of the line, seen from inside only, and a wall before the back of it. */
function darkRoom(rock: THREE.Material, z: number, deep: number): THREE.Mesh[] {
  const dark = Object.assign(toySurface("felt", { color: "#46304f" }), { side: THREE.BackSide });
  // No shadows: seen from inside, it would lie in stripes of its own.
  return [new THREE.Mesh(new THREE.BoxGeometry(HALF_WIDTH * 2 + 1.8, 6.2, deep).translate(0, 3.09, z - deep / 2), dark), endWall(rock, z - deep + 0.04)];
}

/** What wagons are stopped by, and the red lamp on it. */
function woodenStop(z: number, planks: THREE.Material): THREE.Object3D[] {
  const red = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.25, 0.12) }));
  red.position.set(0, 1.12, z + 1.7);
  return [solid(mergeGeometries([beam(1.9, 0.3, 0.34, 0, 0.86, z + 1.6), beam(0.24, 1.1, 0.24, -0.6, 0.5, z + 1.5), beam(0.24, 1.1, 0.24, 0.6, 0.5, z + 1.5)]), planks), red];
}
/** A wooden stop before a cardboard wall with a drawing on it. */
class BufferStop implements Ending {
  readonly stopShort = 5.2;
  private readonly materials: Materials;
  constructor(materials: Materials) {
    this.materials = materials;
  }
  start({ scene, tunnel: { endZ: z } }: Ride): void {
    const drawing = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.74), new THREE.MeshStandardMaterial({ map: canvasTexture(drawnHome()), transparent: true, roughness: 1, depthWrite: false }));
    drawing.position.set(0, 1.9, z + 0.03);
    drawing.receiveShadow = true;
    scene.add(...woodenStop(z, this.materials.planks), endWall(this.materials.rock, z), drawing);
  }
  update(): void {}
  async arrive({ services: { talk } }: Ride): Promise<void> {
    // Long enough to see the drawing.
    await wait(0.8);
    while (talk.busy) await wait(0.2);
    await wait(0.4);
  }
}

/** Where the Helpline's wire goes in between two bars: metres from the middle, and over the floor. */
const WIRE_AT = { x: 0.69, y: 3 };
/** Metres from one of its clips to the next, behind the bars. */
const CLIPS_IN_THE_DARK = { from: 2.05, apart: 3, count: 4, larger: 1.5 };
/** Seconds: each comes up and goes out as slowly as that, one begins after another, so that the light walks away from whoever looks, and then it is dark. */
const WALKING_LIGHT = { each: 3.4, apart: 1.2, dark: 2.4, still: 0.3 };
/** 0 to 1: how brightly each clip shines, so long after the wagon has come to a stand. Where nothing moves they all come on together, and stay. */
export function walkingLight(time: number, isCalm: boolean): number[] {
  const { each, apart, dark, still } = WALKING_LIGHT, { count } = CLIPS_IN_THE_DARK;
  const at = time % ((count - 1) * apart + each + dark);
  return Array.from({ length: count }, (_, i) => (isCalm ? still * smoothstep(0, 2, time) : 0.5 - 0.5 * Math.cos(clamp((at - i * apart) / each, 0, 1) * Math.PI * 2)));
}
/** How loud somebody asleep in the dark is, 0 to 1, and seconds until anybody says so. */
const ASLEEP = { level: 0.5, unspoken: 1.6 };
/** Radians: how far a breath blows the card out from the bars, how it hangs where nothing moves, and to the side. */
const SWINGS = { out: 0.17, still: 0.06, lean: 0.03 };
const CARD_ON_THE_BARS = { wide: 0.96, high: 0.46, x: 0.84, y: 1.62, string: 0.17 };
/** A wooden stop before bars, and the dark behind them. Something in there breathes. What it is comes later: nothing here may give it away. */
class BarsInTheDark implements Ending {
  readonly stopShort = 5.2;
  private readonly waits = new Waits();
  private readonly materials: Materials;
  private readonly wire: LitWire;
  private readonly card = new THREE.Group();
  /** What the last clip throws on the wall at the very back. */
  private readonly glow = new THREE.PointLight("#ff3a22", 0, 8, 1.2);
  private breathing: Breathing | null = null;
  /** Seconds that the wagon has stood here. */
  private stood = 0;

  static async load(materials: Materials): Promise<BarsInTheDark> {
    // Down from over the vault, in between two bars, and on into the dark.
    const inside = Array.from({ length: 7 }, (_, i) => [WIRE_AT.x - i * 0.03, WIRE_AT.y - Math.sin((i / 6) * Math.PI) * 0.12, -i * 1.6] as const);
    return new BarsInTheDark(materials, await LitWire.load([[1.7, 4.7, 0.3], [1.15, 3.7, 0.36], ...inside], 0.03, CLIPS_IN_THE_DARK));
  }
  private constructor(materials: Materials, wire: LitWire) {
    this.materials = materials;
    this.wire = wire;
  }
  start({ scene, tunnel: { endZ: z }, services: { audio } }: Ride): void {
    const { rock, metal, planks } = this.materials;
    const bars: THREE.BufferGeometry[] = [];
    for (let x = -HALF_WIDTH; x <= HALF_WIDTH; x += 0.42) bars.push(new THREE.CylinderGeometry(0.045, 0.045, 4.6, 10).translate(x, 2.3, z).toNonIndexed());
    for (const y of [0.4, 1.9, 3.4]) bars.push(beam(HALF_WIDTH * 2, 0.12, 0.08, 0, y, z));
    scene.add(...woodenStop(z, planks), solid(mergeGeometries(bars), metal), ...darkRoom(rock, z, 13));

    const { wide, high, x, y, string } = CARD_ON_THE_BARS;
    const { mesh } = new Label([{ text: "PLEASE", size: 170, font: FONTS.sign, weight: 700 }, { text: "HOLD", size: 170, font: FONTS.sign, weight: 700 }], wide, high, { background: "#f3e7c9", ink: "#8f2a20", border: "#8f2a20" }, 0.12);
    mesh.position.y = -string - high / 2;
    mesh.castShadow = true;
    this.card.add(mesh, ...[-1, 1].map((side) => solid(beam(0.012, string + 0.03, 0.012, side * wide * 0.36, -string / 2, -0.006), planks)));
    this.card.name = "a card on the bars";
    this.card.position.set(x, y + high / 2 + string, z + 0.09);
    this.wire.group.position.z = z;
    this.glow.position.set(WIRE_AT.x - 0.2, WIRE_AT.y, z - 9.6);
    scene.add(this.card, this.wire.group, this.glow);
    this.breathing = new Breathing(audio, 0);
  }
  update(ride: Ride, dt: number): void {
    if (ride.arrived) this.stood += dt;
    const isCalm = ride.services.gfx.reducedMotion;
    const breathing = this.breathing!;
    breathing.level = this.stood > 0 ? ASLEEP.level : 0;
    breathing.update(dt);
    const shares = walkingLight(this.stood, isCalm);
    this.wire.light(shares);
    this.glow.intensity = 9 * shares.at(-1)!;
    this.card.rotation.set(isCalm ? -SWINGS.still : -SWINGS.out * (breathing.swell / ASLEEP.level), 0, SWINGS.lean);
  }
  async arrive({ services: { talk, audio } }: Ride): Promise<void> {
    audio.gateMusic(0.25, 1.5);
    await this.waits.wait(ASLEEP.unspoken);
    while (talk.busy) await this.waits.wait(0.2);
    await talk.say(BEHIND_THE_BARS);
    await this.waits.wait(0.8);
  }
  dispose(): void {
    this.waits.leave();
    this.breathing?.dispose();
  }
}
/** At the end of the line, and what was behind it. */
class SteelDoor implements Ending {
  readonly stopShort = 6.6;
  private readonly waits = new Waits();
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
  private breathing: Breathing | null = null;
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
    scene.add(endWall(rock, z, doorway), ...darkRoom(rock, z, 12));
    scene.add(solid(mergeGeometries([beam(0.3, 3.3, 0.4, -1.55, 1.65, z), beam(0.3, 3.3, 0.4, 1.55, 1.65, z), beam(3.6, 0.32, 0.44, 0, 3.12, z)]), metal));
    const slabs = [beam(3, 3, 0.16, 0, 1.5, 0)];
    for (const x of [-1.2, -0.4, 0.4, 1.2]) slabs.push(beam(0.12, 2.9, 0.12, x, 1.5, 0.12));
    for (const y of [0.35, 1.05, 2.6]) slabs.push(beam(2.9, 0.12, 0.14, 0, y, 0.12));
    const label = new Label([{ text: "THE HELPLINE", size: 250, font: FONTS.sign, weight: 700 }, { text: "please don't knock", size: 156, font: FONTS.hand, weight: 400 }], 2.5, 0.92, { background: "#f3e7c9", ink: "#8f2a20", border: "#8f2a20" }, 0.1);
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
    this.breathing = new Breathing(ride.services.audio, 0);
  }
  update(ride: Ride, dt: number): void {
    this.breathing!.update(dt);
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
    // Whoever was behind the bars is behind this, until it opens.
    this.breathing!.level = 0.3;
    void talk.say(DOOR.shut, { after: REST_SECONDS });
    ride.spots.push(this.sign);
    this.asks = new LastLight([this.sign], DOOR.shut[0]!);
    await this.sign.lit();
    this.goal.set(3, 1.5, 0.3);
    audio.clunk();
    audio.gateMusic(0, 1);
    this.opening = true;
    this.breathing!.hold();
    audio.door(5);
    audio.cryo(0.17);
    await this.waits.wait(3.4);
    await talk.say(DOOR.open);
    await this.waits.wait(0.6);
  }
  dispose(): void {
    this.waits.leave();
    this.breathing?.dispose();
  }
}

/** Seconds in which the view goes from the switchboard up to the machine behind it: any faster, and it would turn faster than a head does. */
const LOOKS_UP = 2.4;
/** Metres before the end that the switchboard stands. */
const BOARD_BEFORE_THE_END = 4.9;
/** Over the wagon from behind, and into the top of the machine. From there back, so that the light runs the way that a call goes. */
const WIRE_OVERHEAD = { points: [[0.12, 3.42, 1.75], [0.2, 3.7, 2.3], [0.3, 3.3, 4.2], [0.34, 3.75, 7], [0.34, 3.6, 10], [0.34, 3.9, 13]], clips: { from: 0.7, apart: 0.8, count: 13 } } as const;
/** Seconds: from one clip to the next, and that the machine takes to be glad. */
const CALL_RUNS = { apart: 0.1, fades: 0.25, together: 1.2 };
/** Seconds: how long nobody has touched the plug when it stirs, and when it goes by itself. */
const PATIENCE = { stirs: 6, helps: 14 };
const NOBODY_CHOSE: Caller = "envelope";
/** From the plug to the first word, and what of the last word may still be said while the curtain closes. */
const PICKS_UP = 0.4;
const LAST_WORD = CURTAIN_SECONDS - 0.2;
/** How high over the floor the driver looks to see all of the machine. */
const HEART_OF_IT = 2.2;
/** Where it hangs, with nothing left to open. Somebody calls, and the player puts them through. */
class DeepGallery implements Ending {
  readonly stopShort = 6.5;
  private readonly waits = new Waits();
  private readonly machine = new Machine();
  private readonly materials: Materials;
  private readonly wire: LitWire;
  private readonly board: Switchboard;
  /** It has been said what the plug is for. */
  private isAsked = false;
  /** Seconds since then in which nobody had it. */
  private untouched = 0;
  private hasStirred = false;
  /** Seconds since somebody was put through. */
  private since: number | null = null;
  /** Where the view is led to, and what it goes between. */
  private readonly looksAt = { now: new THREE.Vector3(), board: new THREE.Vector3(), machine: new THREE.Vector3() };

  static async load(materials: Materials): Promise<DeepGallery> {
    const { points, clips } = WIRE_OVERHEAD;
    return new DeepGallery(materials, await LitWire.load(points, 0.03, clips), await Switchboard.load());
  }
  private constructor(materials: Materials, wire: LitWire, board: Switchboard) {
    this.materials = materials;
    this.wire = wire;
    this.board = board;
  }
  start(ride: Ride): void {
    const { scene, hands, tunnel: { endZ: z }, services: { save, audio } } = ride;
    const { machine, wire, board } = this;
    scene.add(endWall(this.materials.rock, z - 0.2));
    machine.group.position.set(0, 3.35, z + 1.7);
    machine.group.scale.setScalar(1.05);
    machine.awake = 1;
    wire.group.position.z = z;
    board.group.position.z = z + BOARD_BEFORE_THE_END;
    this.looksAt.machine.copy(machine.group.position).setY(HEART_OF_IT);
    this.looksAt.board.copy(board.group.position).y += BOARD_MIDDLE;
    scene.add(machine.group, wire.group, board.group);
    for (const grip of board.grips) hands.add(grip);
    board.onAsked = (caller) => this.putThrough(ride, caller);
    board.onConnected = (caller) => {
      this.since = 0;
      hands.breathing = [];
      ride.onLever = null;
      ride.glanceAt = this.looksAt.now;
      audio.clunk(0.6);
      save.data.helps = caller;
      save.write();
    };
    ride.sounds.willNearDarkHall();
  }
  update(ride: Ride, dt: number): void {
    const { board, machine, wire } = this;
    const isCalm = ride.services.gfx.reducedMotion;
    board.update(dt, isCalm);
    if (this.isAsked && this.since === null) this.remind(ride, dt);
    const since = this.since === null ? 0 : (this.since += dt);
    this.looksAt.now.lerpVectors(this.looksAt.board, this.looksAt.machine, Math.min(1, since / LOOKS_UP));
    machine.warmth = smoothstep(0, CALL_RUNS.together, since);
    machine.update(dt);
    wire.light(wire.lit.map((_, i) => (isCalm ? machine.warmth : smoothstep(0, CALL_RUNS.fades, since - i * CALL_RUNS.apart))));
    ride.sounds.nearDarkHall(ride.remaining);
  }
  /** The plug goes there by itself. Asking again while it is on its way doesn't send it off again. */
  private putThrough({ hands }: Ride, caller: Caller): void {
    const { plug } = this.board;
    if (!hands.isOnItsWay(plug)) hands.help({ do: "carry", grip: plug, to: this.board.socketOf(caller) });
  }
  /** For whoever doesn't find it, or is no longer there. */
  private remind(ride: Ride, dt: number): void {
    const { hands } = ride;
    const { plug } = this.board;
    this.untouched = hands.held === plug || hands.isOnItsWay(plug) ? 0 : this.untouched + dt;
    if (this.untouched > PATIENCE.stirs && !this.hasStirred) {
      this.hasStirred = true;
      hands.stir(plug);
      hands.showPlace({ do: "carry", grip: plug, to: this.board.socketOf(NOBODY_CHOSE) }, 3);
    }
    if (this.untouched > PATIENCE.helps) this.putThrough(ride, NOBODY_CHOSE);
  }
  async arrive(ride: Ride): Promise<void> {
    const { board } = this;
    const { hands, services: { talk, audio } } = ride;
    while (talk.busy) await this.waits.wait(0.2);
    audio.gateMusic(1, 2);
    await this.waits.wait(0.8);
    void talk.say(SWITCHBOARD.calling, { after: REST_SECONDS }).then(() => (this.isAsked = true));
    // From the first word, for whoever is quick: the plug goes in, and is answered once it has been said what it is for.
    while (!talk.line && !this.isAsked) await this.waits.wait(0.1);
    board.isOpen = true;
    hands.breathing = [board.plug];
    ride.onLever = () => this.putThrough(ride, NOBODY_CHOSE);
    ride.glanceAt = this.looksAt.now;
    ride.slip.print({ what: SWITCHBOARD.slip }, [], true);
    while (this.since === null || !this.isAsked) await this.waits.wait(0.1);
    await this.waits.wait(Math.max(0, PICKS_UP - this.since));
    ride.slip.takeOff(false);
    let isAnswered = false;
    void talk.say(SWITCHBOARD.answered).then(() => (isAnswered = true));
    while (!isAnswered && !(audio.areVoicesHeard && talk.line === SWITCHBOARD.answered[0] && talk.secondsLeft < LAST_WORD)) await this.waits.wait(0.1);
  }
  dispose(): void {
    this.waits.leave();
    this.board.dispose();
  }
}
