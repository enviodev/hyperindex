import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import type { Grip, Hands } from "../play/hands.ts";
import type { Daylight } from "../world/daylight.ts";
import { cord, PAINT, plain, put, Workbench } from "../world/workshop.ts";
import { Breathing } from "./dark-breathing.ts";
import { List } from "./dark-list.ts";
import { BACK, WINDOW } from "./floor-plan.ts";

/** What there is to do in the dark, on top of what the room has already. */
export type DarkThing = "paper" | "next" | "tear" | "blanket";

/** Seconds that the wire takes to the floor. */
const WIRE_FALLS = 0.4;

/** What the blanket leaves of the window: one strip of sun, over the radio and along the desk. */
export const SLIT = { x: -1.51, y: 1.62, z: BACK, width: 0.24, height: 0.74, side: "ahead", bars: [0, 0] } as const;
/** Degrees. From the slit straight to GM-9, and then the way it always comes. */
export const SUN_FROM = { slit: -59, window: -51 } as const;

const ROD = WINDOW.y + WINDOW.height / 2 + 0.14;
const BLANKET = { left: WINDOW.x - 0.62, right: SLIT.x - SLIT.width / 2 + 0.02, slants: 0.13, long: 1.16, z: BACK + 0.175 };
const DROPS = 0.75;
/** Where the paper goes: between two of the stove's graphics cards. */
const STOVE_MOUTH = new THREE.Vector3(-2.05, 0.5, -0.18);

/** It hangs over the rod by its top edge, with the right one askew. */
function blanket(): THREE.BufferGeometry {
  const { left, right, slants, long } = BLANKET;
  const cloth = new THREE.PlaneGeometry(1, 1, 60, 30);
  const position = cloth.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const [across, down] = [position.getX(i) + 0.5, 0.5 - position.getY(i)];
    const end = right - slants * down + 0.02 * Math.sin(down * 9);
    position.setXYZ(i, left + (end - left) * across - WINDOW.x, -down * long * (1 - 0.05 * Math.sin(across * 7)), (0.018 + 0.022 * down) * Math.sin(across * 26 + down * 1.5) + 0.03 * Math.sin(Math.min(1, down * 14) * (Math.PI / 2)));
  }
  cloth.computeVertexNormals();
  return cloth;
}

/** The wire on the floor, from the ball that it was pulled out by to a plug that was never in anything. */
const looseWire = () => new Workbench("loose-wire")
  .add("paint", put(plain(new THREE.SphereGeometry(0.045, 24, 18)), 0, 0.045, 0), PAINT.red)
  .add("matt", cord([[0, 0.05, 0], [0.12, 0.012, 0.03], [0.2, 0.012, 0.16], [0.08, 0.016, 0.24], [-0.06, 0.012, 0.16], [-0.02, 0.026, 0.04], [-0.16, 0.012, 0.03], [-0.27, 0.02, 0.12]], 0.009, 70), PAINT.navy)
  .add("paint", put(plain(new THREE.BoxGeometry(0.075, 0.045, 0.06)), -0.305, 0.0235, 0.145, { turn: 0.6 }), PAINT.yellow)
  .add("matt", put(plain(new THREE.CapsuleGeometry(0.006, 0.05, 4, 10).rotateZ(Math.PI / 2)), -0.352, 0.024, 0.192, { turn: 0.6 }), "#33271d")
  .add("matt", put(plain(new THREE.CapsuleGeometry(0.006, 0.05, 4, 10).rotateZ(Math.PI / 2)), -0.37, 0.024, 0.165, { turn: 0.6 }), "#33271d")
  .glue();

/** The room after the head ride: a blanket over the window, somebody breathing, and what the player does about it. */
export class DarkRoom {
  readonly list: List;
  /** 1 while the lamp over the room still burns. */
  bulb = 1;
  isBulbOut = false;
  /** The paper burns, or has. */
  isStoveLit = false;
  stove = 0;
  /** 0 in the dark, 1 with the window open again. */
  dawn = 0;
  /** Something to lean in to. */
  isReading = false;
  private since: number | null = null;
  private time = 0;
  private readonly breathing: Breathing;
  private readonly hangsAt: THREE.Vector3;
  private readonly parts: Parts;

  static async load(parts: Omit<Parts, "cloth" | "pompom" | "wire" | "list">): Promise<DarkRoom> {
    const pompom = new Workbench("pompom").add("paint", plain(new THREE.SphereGeometry(0.035, 24, 18)), PAINT.red).add("matt", cord([[0, 0.02, 0], [0.01, 0.07, -0.01], [-0.01, 0.13, -0.02]], 0.004, 12), "#33271d");
    const [cloth, ball, wire, list] = await Promise.all([new Workbench("window-blanket").add("denim", plain(blanket(), 0.6)).glue(), pompom.glue(), looseWire(), List.load(() => parts.audio.strike())]);
    return new DarkRoom({ ...parts, cloth, pompom: ball, wire, list });
  }
  private constructor(parts: Parts) {
    this.parts = parts;
    const { scene, cloth, pompom, wire, list, hands, lamp, touch } = parts;
    this.list = list;
    this.hangsAt = lamp.position.clone();
    this.breathing = new Breathing(parts.audio, 0.4);
    cloth.position.set(WINDOW.x, ROD + 0.02, BLANKET.z);
    wire.visible = false;
    scene.add(cloth, pompom, wire, list.group);
    list.onRead = () => touch("paper");
    const corner = new THREE.Vector3(BLANKET.right - BLANKET.slants - 0.06, ROD - BLANKET.long - 0.11, BLANKET.z + 0.05);
    const pulls = { on: scene, verb: "pull", radius: 0.07, springsBack: false } as const;
    hands.add({ ...pulls, id: "blanket", madeOf: "felt", object: pompom, get enabled() { return parts.isAsked("blanket"); }, path: (t) => corner.clone().add(new THREE.Vector3(0.05 * t, -0.24 * t, 0.12 * t)), onDone: () => touch("blanket") });
    hands.add({
      ...pulls, on: list.group, id: "tear", madeOf: "paper", object: list.handle,
      get enabled() {
        return list.handle.visible;
      },
      path: list.handlePath,
      onDone: () => touch("tear"),
    });
  }

  breathes(level: number): void {
    this.breathing.level = level;
  }
  /** It is in nobody's hand any more, and in no wall. */
  dropWire({ x, y, z }: THREE.Vector3): void {
    const { wire } = this.parts;
    wire.position.set(x, y, z);
    wire.visible = true;
    this.wireFell = this.time;
    this.wireFrom = y;
  }
  private wireFell = 0;
  private wireFrom = 0;
  private more: Grip | null = null;
  /** The next piece has stuck, and only its top looks out. */
  offerMore(lines: string[]): void {
    const { hands, touch } = this.parts;
    if (this.more) hands.remove(this.more);
    this.more = { id: "next", verb: "pull", madeOf: "paper", on: this.list.group, radius: 0.16, enabled: true, springsBack: false, onDone: () => touch("next"), ...this.list.offer(lines) };
    hands.add(this.more);
  }
  tear(): void {
    if (this.more) this.parts.hands.remove(this.more);
    this.isReading = false;
    this.list.tear();
  }
  async burn(): Promise<void> {
    await this.list.throwInto(STOVE_MOUTH);
    this.isStoveLit = true;
  }
  letSunIn(): void {
    this.since = this.time;
    this.parts.pompom.visible = false;
  }

  update(dt: number, camera: THREE.Camera, pointing: THREE.Ray): void {
    this.time += dt;
    const { lamp, cloth, wire, daylight, isStill } = this.parts;
    wire.position.y = this.wireFrom * (1 - Math.min(1, (this.time - this.wireFell) / WIRE_FALLS) ** 2);
    this.bulb = clamp(this.bulb + (this.isBulbOut ? -dt / 1.8 : 0), 0, 1);
    this.stove = approach(this.stove, this.isStoveLit ? 1 : 0, 1.1, dt);
    this.breathing.update(dt);
    // It hangs from the ceiling, and moves with somebody's breath.
    const sways = isStill ? 0 : 0.045 * this.breathing.swell;
    lamp.rotation.z = sways;
    lamp.position.set(this.hangsAt.x + Math.sin(sways) * 0.66, this.hangsAt.y, this.hangsAt.z);
    this.list.update(dt, camera, this.list.pointedAt(pointing));
    if (this.since === null) return;
    this.dawn = clamp(this.dawn + dt / 1.6, 0, 1);
    daylight.sunSide = SUN_FROM.slit + (SUN_FROM.window - SUN_FROM.slit) * smoothstep(0, 1, this.dawn);
    const t = clamp((this.time - this.since) / DROPS, 0, 1);
    // Down the wall, and over the floor below the window.
    const low = t * t;
    cloth.position.set(WINDOW.x + 0.05 * low, ROD + 0.02 - (ROD - 0.06) * low, BLANKET.z);
    cloth.rotation.set(-1.45 * low, 0.18 * low, 0);
    cloth.scale.setY(1 - 0.45 * low);
  }
  dispose(): void {
    this.breathing.dispose();
    this.list.dispose();
  }
}

interface Parts {
  scene: THREE.Scene;
  hands: Hands;
  audio: GameAudio;
  daylight: Daylight;
  /** The dead lamp over the middle of the room. */
  lamp: THREE.Object3D;
  isStill: boolean;
  touch(id: DarkThing): void;
  /** This is what to do now. Pulled any sooner, it would be down before anybody was glad of it. */
  isAsked(id: DarkThing): boolean;
  cloth: THREE.Object3D;
  pompom: THREE.Object3D;
  wire: THREE.Object3D;
  list: List;
}
