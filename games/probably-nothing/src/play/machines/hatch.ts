import * as THREE from "three";
import { approach, clamp } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { board, buttonShape, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

export interface HatchLook {
  front: string;
  trim: string;
  /** The stripes of its shutter. */
  shutter: readonly [string, string];
  /** What is on the counter, to the right: a bell to press, or a cushion to put somebody on. */
  counter: "bell" | "cushion";
  /** Whether a tin funnel stands to the left, for whole stacks of paper. */
  hopper: boolean;
}
const HOLE = { width: 0.66, height: 0.36, y: 0.4 };
const FRONT = { width: 1.24, height: 0.86, z: -0.12 };
const SHELF = { y: 0.2, z: 0.02 };
const SLATS = 7;
const WINDOW_TOP = HOLE.y + HOLE.height / 2;

/** A window with a counter, a shutter, and somebody behind it who would rather you came back later. */
export class Hatch extends Machine {
  /** Told each time the bell is pressed, whether or not the shutter is up. */
  onRing: (() => void) | null = null;
  /** Told when something put in the hopper, on the cushion or under the glass has arrived there. */
  onTaken: ((grip: Grip, socket: "hopper" | "cushion" | "counter") => void) | null = null;
  private readonly slats: THREE.Object3D[];
  private readonly eyes: THREE.Object3D;
  private readonly bell: THREE.Object3D | null;
  private readonly sign: Label;
  private shut = 0;
  private goal = 0;
  private seconds = 1;
  private shutFor = 0;
  private time = 0;
  private rung = 9;

  static async load(sounds: MachineSounds, look: HatchLook, sign: TextLine[]): Promise<Hatch> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const { front, trim, shutter, counter, hopper } = look;
    const bench = new Workbench("hatch");
    const wall = roundedShape(FRONT.width, FRONT.height, 0.03);
    wall.holes.push(new THREE.Path(roundedShape(HOLE.width, HOLE.height, 0.02).getPoints(6).map(({ x, y }) => new THREE.Vector2(x, y + HOLE.y - FRONT.height / 2)).reverse()));
    bench.add("paint", put(cutOut(wall, 0.05, 0.008), 0, FRONT.height / 2, FRONT.z - 0.05), front, 0.6);
    // A frame round the window, and the dark behind it.
    for (const side of [-1, 1]) {
      bench.add("paint", put(board(0.045, HOLE.height + 0.05, 0.04, 0.01), side * (HOLE.width / 2 + 0.018), HOLE.y, FRONT.z + 0.01), trim, 0.6);
      bench.add("paint", put(board(0.055, FRONT.height, 0.1, 0.014), side * (FRONT.width / 2 + 0.01), FRONT.height / 2, FRONT.z - 0.02), trim, 0.7);
      bench.add("matt", put(board(0.02, 0.42, 0.18, 0.002), side * 0.36, HOLE.y, FRONT.z - 0.13), "#2a1b16");
    }
    bench.add("matt", put(board(0.74, 0.44, 0.02, 0.002), 0, HOLE.y, FRONT.z - 0.23), "#1c1210").add("matt", put(board(0.74, 0.02, 0.2, 0.002), 0, HOLE.y - 0.2, FRONT.z - 0.13), "#3a261c").add("matt", put(board(0.74, 0.02, 0.2, 0.002), 0, HOLE.y + 0.21, FRONT.z - 0.13), "#1c1210");
    bench.add("paint", put(board(1.0, 0.03, 0.26, 0.012), 0, SHELF.y - 0.015, SHELF.z), trim, 0.8);
    for (const x of [-0.4, 0.4]) bench.add("paint", put(board(0.04, 0.17, 0.16, 0.012), x, SHELF.y - 0.115, SHELF.z - 0.03), front, 0.6);
    // A striped awning made of card.
    for (let i = 0; i < 9; i++) bench.add("paint", put(board(0.142, 0.012, 0.2, 0.005), (i - 4) * 0.142, 0.905, FRONT.z + 0.07, { tilt: 0.5 }), i % 2 ? PAINT.cream : front, 0.5).add("paint", put(lathed(0.07, 0.07, 0.012, 22, 0.004), (i - 4) * 0.142, 0.862, FRONT.z + 0.158, { tilt: Math.PI / 2 }), i % 2 ? PAINT.cream : front, 0.5);
    if (counter === "cushion") {
      bench.add("velvet", put(plain(new THREE.SphereGeometry(0.14, 28, 14).scale(1, 0.32, 0.8), 0.4), 0.3, SHELF.y + 0.035, SHELF.z + 0.01), "#a8324a");
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) bench.add("knit", put(plain(new THREE.SphereGeometry(0.018, 10, 8)), 0.3 + x * 0.115, SHELF.y + 0.03, SHELF.z + 0.01 + z * 0.085), PAINT.yellow);
    }
    if (hopper) {
      const funnel = new THREE.LatheGeometry([[0.03, 0], [0.032, 0.09], [0.13, 0.2], [0.137, 0.2], [0.137, 0.21], [0.126, 0.21]].map(([x, y]) => new THREE.Vector2(x, y)), 32);
      bench.add("gold", put(plain(funnel), -0.86, 0.2, FRONT.z + 0.08), "#cfc8b8");
      bench.add("gold", put(plain(new THREE.TorusGeometry(0.135, 0.007, 8, 32)), -0.86, 0.41, FRONT.z + 0.08, { tilt: Math.PI / 2 }), "#cfc8b8");
      bench.add("gold", put(lathed(0.032, 0.032, 0.26, 18, 0.004), -0.73, 0.2, FRONT.z + 0.08, { lean: Math.PI / 2 }), "#b8b0a0").add("gold", put(lathed(0.034, 0.034, 0.05, 18, 0.004), -0.86, 0.2, FRONT.z + 0.08), "#b8b0a0");
      for (const [x, z] of [[-0.1, 0], [0.09, 0.07], [0.09, -0.07]] as const) bench.add("wood", put(board(0.02, 0.32, 0.02, 0.004), -0.86 + x, 0.16, FRONT.z + 0.08 + z));
    }
    const slat = (i: number) => new Workbench(`slat ${i}`).add("paint", put(board(HOLE.width + 0.02, HOLE.height / SLATS + 0.004, 0.014, 0.005), 0, 0, 0), shutter[i % 2], 0.4).glue();
    const eyes = new Workbench("eyes");
    for (const side of [-1, 1]) eyes.add("gloss", put(plain(new THREE.SphereGeometry(0.04, 18, 12).scale(1, 1, 0.5)), side * 0.048, 0, 0), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.019, 12, 10).scale(1, 1, 0.4)), side * 0.048, -0.006, 0.018), "#17120f");
    const bell = new Workbench("bell");
    bell.add("paint", put(lathed(0.07, 0.075, 0.018, 28, 0.005), 0, 0.009, 0), PAINT.navy, 0.5);
    bell.add("gold", put(plain(new THREE.SphereGeometry(0.062, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2)), 0, 0.018, 0), "#f0c04a").add("gold", put(lathed(0.012, 0.012, 0.02, 14, 0.004), 0, 0.09, 0), "#f0c04a").add("gloss", put(buttonShape().scale(0.034, 0.05, 0.034), 0, 0.098, 0), PAINT.red);
    return new Hatch(sounds, await bench.glue(), await Promise.all(Array.from({ length: SLATS }, (_, i) => slat(i))), await eyes.glue(), counter === "bell" ? await bell.glue() : null, look, sign);
  }
  private constructor(sounds: MachineSounds, frame: THREE.Group, slats: THREE.Group[], eyes: THREE.Group, bell: THREE.Group | null, look: HatchLook, sign: TextLine[]) {
    super(sounds);
    this.group.add(frame);
    this.slats = slats.map((slat) => this.moving(slat, 0, 0, FRONT.z - 0.045));
    this.eyes = this.moving(eyes, 0, HOLE.y + 0.03, FRONT.z - 0.19);
    this.bell = bell && this.moving(bell, 0.36, SHELF.y, SHELF.z + 0.05);
    if (this.bell) this.grips.push({ id: "bell", on: this.group, object: this.bell, radius: 0.09, enabled: true, verb: "press", onPress: () => this.ring() });
    this.sign = new Label(sign, 0.98, 0.17, { background: "#f6ecd2", ink: "#3a2a1c", border: "#3a2a1c", wear: 0.3 }, 0.14);
    this.sign.mesh.position.set(0, 0.715, FRONT.z + 0.003);
    this.group.add(this.sign.mesh);
    const socket = (id: "hopper" | "cushion" | "counter", at: THREE.Vector3) => this.sockets.push({ id, on: this.group, at, accepts: () => id !== "counter" || this.shut < 0.1 });
    if (look.hopper) socket("hopper", new THREE.Vector3(-0.86, 0.42, FRONT.z + 0.08));
    if (look.counter === "cushion") socket("cushion", new THREE.Vector3(0.3, SHELF.y + 0.075, SHELF.z + 0.01));
    socket("counter", new THREE.Vector3(-0.08, SHELF.y + 0.005, SHELF.z));
    this.placeSlats();
  }

  /** Changes what the sign over the window says. */
  say(sign: TextLine[]): void {
    this.sign.write(sign);
  }
  /** Pulls the shutter down, and up again after some seconds. Without them it stays down. */
  close(seconds = Infinity, taking = 0.35): void {
    this.shutFor = seconds;
    this.goal = 1;
    this.seconds = taking;
  }
  open(taking = 0.8): void {
    this.goal = 0;
    this.seconds = taking;
  }
  get isShut(): boolean {
    return this.shut === 1;
  }
  get isOpen(): boolean {
    return this.shut === 0;
  }
  /** Slides something out of the dark onto the counter, `place` metres to the right of its middle. */
  offer(object: THREE.Object3D, place = 0, then?: () => void): void {
    this.moving(object, place * 0.6, SHELF.y + 0.005, FRONT.z - 0.16);
    this.send(object, new THREE.Vector3(place, SHELF.y + 0.005, SHELF.z + 0.03), { seconds: 0.7, hop: 0, turn: turned(0, place * 0.5), ...(then ? { then } : {}) });
  }
  /** Slides something in under the glass. It isn't seen again. */
  take(object: THREE.Object3D, then?: () => void): void {
    this.send(object, new THREE.Vector3(0, SHELF.y + 0.005, FRONT.z - 0.17), {
      seconds: 0.7, hop: 0,
      then: () => {
        object.visible = false;
        then?.();
      },
    });
  }
  /** Lets a stack of paper fall down the funnel. */
  swallow(object: THREE.Object3D): void {
    this.send(object, new THREE.Vector3(-0.86, 0.22, FRONT.z + 0.08), {
      seconds: 0.45, hop: 0.05,
      then: () => {
        object.visible = false;
        this.sounds.rattle(6, 0.5, "box");
      },
    });
  }
  /** For the `onDrop` of whatever a job lets the player carry here. */
  received(grip: Grip, id: string): void {
    if (id === "hopper") this.swallow(grip.object);
    this.onTaken?.(grip, id as "hopper" | "cushion" | "counter");
  }

  private ring(): void {
    this.rung = 0;
    this.sounds.bell(0.7);
    this.onRing?.();
  }
  private placeSlats(): void {
    const high = HOLE.height / SLATS;
    for (const [i, slat] of this.slats.entries()) {
      // Each hangs from the one above, so the lowest starts first and those above follow. Rolled up, they wait behind the wall.
      const down = this.shut * SLATS - i;
      slat.position.y = WINDOW_TOP - high / 2 - i * high + Math.max(0, 1 - this.shut) * HOLE.height;
      slat.visible = down > 0 && slat.position.y < WINDOW_TOP + high * 0.5;
      slat.position.z = FRONT.z - 0.045;
    }
  }
  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.rung += dt;
    const before = this.shut;
    this.shut = clamp(before + ((this.goal - before > 0 ? 1 : -1) * dt) / this.seconds, 0, 1);
    if (this.goal === 0 && this.shut < 0.001) this.shut = 0;
    if (Math.floor(this.shut * SLATS) !== Math.floor(before * SLATS)) this.sounds.ratchet(1 - this.shut);
    if (before < 1 && this.shut === 1) this.sounds.impact(0.6, 3, "box");
    this.placeSlats();
    if (this.shut === 1 && (this.shutFor -= dt) <= 0) this.open();
    // While the shutter is down there is nothing to press: the bell has sunk into its ring.
    if (this.bell) {
      this.bell.position.y = SHELF.y - 0.06 * this.shut;
      this.grips[0]!.enabled = this.shut === 0;
      this.bell.rotation.z = Math.sin(this.rung * 60) * 0.09 * Math.exp(-this.rung * 9);
    }
    // Whoever it is blinks, and looks at the bell when it rings.
    const { eyes } = this;
    const look = this.rung < 1.2 ? 0.07 : Math.sin(this.time * 0.7) * 0.05;
    eyes.position.x = approach(eyes.position.x, look, 5, dt);
    eyes.scale.y = this.time % 3.7 > 3.55 ? 0.1 : 1;
  }
  override dispose(): void {
    super.dispose();
    this.sign.dispose();
  }
}
