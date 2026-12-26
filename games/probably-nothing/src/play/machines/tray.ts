import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, cord, Label, PAINT, plain, put, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Metres from where the wagon stands to the middle of the tray, and how high its floor is. */
export const TRAY = { ahead: 2.8, y: 0.97, width: 2.4, depth: 0.62 };
/** High enough for the wagon, and whoever is in it, to go under. */
const UP = 1.95;
const SECONDS = 1.5;

/** A shoebox lid that comes down on four strings, across the track, with something on it to do. */
export class Tray extends Machine {
  /** What jobs stand their things on. Its origin is the middle of the lid's floor. */
  readonly top = new THREE.Group();
  private readonly label: Label;
  private lowered = 0;
  private goal: 0 | 1 = 0;
  private sway = 0;

  static async load(sounds: MachineSounds, words: string): Promise<Tray> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const { width, depth } = TRAY;
    const bench = new Workbench("tray");
    bench.add("card", put(board(width, 0.022, depth, 0.005, 2.4), 0, -0.011, 0));
    for (const side of [-1, 1]) {
      bench.add("card", put(board(width, 0.09, 0.018, 0.005, 2.4), 0, 0.022, side * (depth / 2)));
      bench.add("card", put(board(0.018, 0.09, depth, 0.005, 2.4), side * (width / 2), 0.022, 0));
      // Corners never hold by themselves.
      for (const end of [-1, 1]) bench.add("matt", put(board(0.11, 0.05, 0.004, 0.001), side * (width / 2 - 0.045), 0.03, end * (depth / 2 + 0.01), { lean: side * end * 0.08 }), "#e9d9a6").add("matt", put(board(0.004, 0.05, 0.1, 0.001), side * (width / 2 + 0.01), 0.032, end * (depth / 2 - 0.04)), "#e9d9a6");
      for (const end of [-1, 1]) {
        const [x, z] = [side * (width / 2 - 0.05), end * (depth / 2 - 0.05)];
        bench.add("knit", cord([[x, -0.03, z], [x, 0.6, z], [x * 0.995, 1.8, z], [x * 0.99, 3.4, z * 0.8]], 0.009, 30), PAINT.red);
        bench.add("paint", put(plain(new THREE.SphereGeometry(0.028, 16, 12)), x, -0.045, z), PAINT.yellow);
        bench.add("knit", put(plain(new THREE.TorusGeometry(0.014, 0.009, 8, 14)), x, 0.02, z, { tilt: 1.2 }), PAINT.red);
      }
    }
    return new Tray(sounds, await bench.glue(), words);
  }
  private constructor(sounds: MachineSounds, lid: THREE.Group, words: string) {
    super(sounds);
    this.top.add(lid);
    // On the side that faces the wagon, in marker pen.
    this.label = new Label([{ text: words, size: 79, font: FONTS.hand, weight: 400 }], 1.2, 0.086, { background: "#cfa76c", ink: "#3a2a1c" }, 0.06);
    this.label.mesh.position.set(-0.49, 0.022, TRAY.depth / 2 + 0.0105);
    this.label.mesh.rotation.z = 0.008;
    this.top.add(this.label.mesh);
    this.moving(this.top, 0, TRAY.y + UP, 0);
  }

  /** Comes down in front of a wagon that stands at `z`. */
  arrive(z: number): void {
    this.group.position.set(0, 0, z - TRAY.ahead);
    this.goal = 1;
    this.sounds.creak(SECONDS);
  }
  /** Goes up again with everything on it, out of the wagon's way. */
  leave(): void {
    this.goal = 0;
    this.sounds.creak(SECONDS);
  }
  get isDown(): boolean {
    return this.lowered === 1;
  }
  get isAway(): boolean {
    return this.lowered === 0;
  }
  override update(dt: number): void {
    super.update(dt);
    const before = this.lowered;
    this.lowered = clamp(before + (this.goal ? dt : -dt) / SECONDS, 0, 1);
    if (before < 1 && this.lowered === 1) this.sounds.thump();
    this.sway += dt;
    const height = 1 - smoothstep(0, 1, this.lowered);
    this.top.position.y = TRAY.y + UP * height;
    // It hangs, so it swings a little until it has settled.
    this.top.rotation.z = Math.sin(this.sway * 2.3) * (0.004 + 0.03 * height);
    this.top.visible = this.goal === 1 || this.lowered > 0;
    // Right under the roof nobody can read it.
    this.label.mesh.visible = this.lowered > 0.1;
  }
  override dispose(): void {
    super.dispose();
    this.label.dispose();
  }
}
