import * as THREE from "three";
import { approach, clamp } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { board, cutOut, Label, PAINT, plain, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";

const TRIM = PAINT.cream;
/** The stripes of its shutter, and what is painted across them. */
const SHUTTER = { stripes: ["#e9d6ac", "#d9c28f"], words: [{ text: "CLOSED", size: 150, font: FONTS.hand, weight: 400 }] };
const HOLE = { width: 0.66, height: 0.36, y: 0.4 };
const FRONT = { width: 1.24, height: 0.86, z: -0.12 };
const SHELF = { y: 0.2, z: 0.02 };
const SLATS = 7;
const SLAT = { width: HOLE.width + 0.02, height: HOLE.height / SLATS, thick: 0.014 };
const WINDOW_TOP = HOLE.y + HOLE.height / 2;
const SIGN_FLIPS_IN = 0.36;
/** What whoever is behind it does with their eyes, and where those are then. */
const GAZES = { about: { x: 0, y: 0 }, down: { x: 0, y: -0.035 }, away: { x: 0.13, y: 0.01 }, hiding: { x: 0.02, y: -0.24 } };
type Gaze = keyof typeof GAZES;

/** A window with a counter, a shutter, and somebody behind it who would rather you came back later. */
export class Hatch extends Machine {
  /** Null: there is nobody there. */
  gaze: Gaze | null = "about";
  private readonly slats: THREE.Object3D[];
  private readonly eyes: THREE.Object3D;
  private readonly sign: Label;
  private readonly lettering: Label;
  private nextSign: { words: TextLine[]; age: number; isWritten: boolean } | null = null;
  private shut = 0;
  private goal = 0;
  private seconds = 1;
  private time = 0;

  static async load(sounds: MachineSounds, front: string, sign: TextLine[]): Promise<Hatch> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const bench = new Workbench("hatch");
    const wall = roundedShape(FRONT.width, FRONT.height, 0.03);
    wall.holes.push(new THREE.Path(roundedShape(HOLE.width, HOLE.height, 0.02).getPoints(6).map(({ x, y }) => new THREE.Vector2(x, y + HOLE.y - FRONT.height / 2)).reverse()));
    bench.add("paint", put(cutOut(wall, 0.05, 0.008), 0, FRONT.height / 2, FRONT.z - 0.05), front, 0.6);
    // A frame round the window, and the dark behind it.
    for (const side of [-1, 1]) {
      bench.add("paint", put(board(0.045, HOLE.height + 0.05, 0.04, 0.01), side * (HOLE.width / 2 + 0.018), HOLE.y, FRONT.z + 0.01), TRIM, 0.6);
      bench.add("paint", put(board(0.055, FRONT.height, 0.1, 0.014), side * (FRONT.width / 2 + 0.01), FRONT.height / 2, FRONT.z - 0.02), TRIM, 0.7);
      bench.add("matt", put(board(0.02, 0.42, 0.18, 0.002), side * 0.36, HOLE.y, FRONT.z - 0.13), "#2a1b16");
    }
    bench.add("matt", put(board(0.74, 0.44, 0.02, 0.002), 0, HOLE.y, FRONT.z - 0.23), "#1c1210").add("matt", put(board(0.74, 0.02, 0.2, 0.002), 0, HOLE.y - 0.2, FRONT.z - 0.13), "#3a261c").add("matt", put(board(0.74, 0.02, 0.2, 0.002), 0, HOLE.y + 0.21, FRONT.z - 0.13), "#1c1210");
    bench.add("paint", put(board(1.0, 0.03, 0.26, 0.012), 0, SHELF.y - 0.015, SHELF.z), TRIM, 0.8);
    for (const x of [-0.4, 0.4]) bench.add("paint", put(board(0.04, 0.17, 0.16, 0.012), x, SHELF.y - 0.115, SHELF.z - 0.03), front, 0.6);
    // A striped awning made of card.
    for (let i = 0; i < 9; i++) bench.add("paint", put(board(0.142, 0.012, 0.2, 0.005), (i - 4) * 0.142, 0.905, FRONT.z + 0.07, { tilt: 0.5 }), i % 2 ? PAINT.cream : front, 0.5).add("paint", put(turned(0.07, 0.07, 0.012, 22, 0.004), (i - 4) * 0.142, 0.862, FRONT.z + 0.158, { tilt: Math.PI / 2 }), i % 2 ? PAINT.cream : front, 0.5);
    const slat = (i: number) => new Workbench(`slat ${i}`).add("paint", put(board(SLAT.width, SLAT.height + 0.004, SLAT.thick, 0.005), 0, 0, 0), SHUTTER.stripes[i % 2], 0.4).glue();
    const eyes = new Workbench("eyes");
    for (const side of [-1, 1]) eyes.add("gloss", put(plain(new THREE.SphereGeometry(0.04, 18, 12).scale(1, 1, 0.5)), side * 0.048, 0, 0), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.019, 12, 10).scale(1, 1, 0.4)), side * 0.048, -0.006, 0.018), "#17120f");
    return new Hatch(sounds, await bench.glue(), await Promise.all(Array.from({ length: SLATS }, (_, i) => slat(i))), await eyes.glue(), sign);
  }
  private constructor(sounds: MachineSounds, frame: THREE.Group, slats: THREE.Group[], eyes: THREE.Group, sign: TextLine[]) {
    super(sounds);
    this.group.add(frame);
    this.slats = slats.map((slat) => this.moving(slat, 0, 0, FRONT.z - 0.045));
    this.eyes = this.moving(eyes, 0, HOLE.y + 0.03, FRONT.z - 0.19);
    this.sign = new Label(sign, 0.98, 0.17, { background: "#f6ecd2", ink: "#3a2a1c", border: "#3a2a1c", wear: 0.3 }, 0.14);
    this.sign.mesh.position.set(0, 0.715, FRONT.z + 0.003);
    this.group.add(this.sign.mesh);
    this.lettering = new Label(SHUTTER.words, SLAT.width, HOLE.height, { background: SHUTTER.stripes[0]!, ink: "#3a2a1c" }, 0.1);
    for (const [i, slat] of this.slats.entries()) slat.add(this.lineOf(this.lettering, i));
    this.placeSlats();
  }

  /** The part of the lettering that is on one slat, so that it rolls up with it. */
  private lineOf({ mesh }: Label, i: number): THREE.Mesh {
    const geometry = new THREE.PlaneGeometry(SLAT.width - 0.012, SLAT.height - 0.002);
    const uv = geometry.getAttribute("uv");
    for (let corner = 0; corner < uv.count; corner++) uv.setY(corner, 1 - (i + 1 - uv.getY(corner)) / SLATS);
    const line = new THREE.Mesh(geometry, mesh.material);
    line.position.z = SLAT.thick / 2 + 0.001;
    return line;
  }

  /** Turns the sign over the window round. */
  say(words: TextLine[]): void {
    this.nextSign = { words, age: 0, isWritten: false };
  }
  close(taking = 0.35): void {
    this.goal = 1;
    this.seconds = taking;
  }
  /** Lifts it this far by hand, from 0 to 1. */
  lift(part: number): void {
    this.shut = this.goal = 1 - part;
  }
  open(taking = 0.8): void {
    this.goal = 0;
    this.seconds = taking;
  }
  get isShut(): boolean {
    return this.shut === 1;
  }
  private placeSlats(): void {
    for (const [i, slat] of this.slats.entries()) {
      slat.position.y = WINDOW_TOP - (i + 0.5) * SLAT.height + (1 - this.shut) * HOLE.height;
      // Rolled up, it waits behind the wall.
      slat.visible = slat.position.y < WINDOW_TOP + SLAT.height / 2;
    }
  }
  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    const before = this.shut;
    this.shut = before + clamp(this.goal - before, -dt / this.seconds, dt / this.seconds);
    if (Math.floor(this.shut * SLATS) !== Math.floor(before * SLATS)) this.sounds.ratchet(1 - this.shut);
    if (before < 1 && this.shut === 1) this.sounds.impact(0.6, 3, "box");
    this.placeSlats();
    this.turnSign(dt);
    const { eyes, gaze } = this;
    eyes.visible = gaze !== null;
    const { x, y } = GAZES[gaze ?? "hiding"];
    const look = x + (gaze === "about" ? Math.sin(this.time * 0.7) * 0.05 : 0);
    eyes.position.x = approach(eyes.position.x, look, 5, dt);
    eyes.position.y = approach(eyes.position.y, HOLE.y + 0.03 + y, 4, dt);
    eyes.scale.y = this.time % 3.7 > 3.55 ? 0.1 : 1;
  }
  private turnSign(dt: number): void {
    const { nextSign, sign } = this;
    if (!nextSign) return;
    nextSign.age += dt;
    const part = Math.min(1, nextSign.age / SIGN_FLIPS_IN);
    if (part >= 0.5 && !nextSign.isWritten) {
      nextSign.isWritten = true;
      sign.write(nextSign.words);
      this.sounds.impact(0.05, 1.6, "box");
    }
    sign.mesh.scale.y = Math.max(0.02, Math.abs(Math.cos(part * Math.PI)));
    if (part === 1) this.nextSign = null;
  }
  override dispose(): void {
    super.dispose();
    this.sign.dispose();
    this.lettering.dispose();
  }
}
