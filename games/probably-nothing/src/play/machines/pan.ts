import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { type ModelId, place } from "../../world/assets.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** What the crowd was really paying when the land went on sale. */
const REAL_FEE = 8226;
const EIGHTH = REAL_FEE / 8;
/** Eighths a needle shows before anybody has put a button down. */
const BARE = 5;
const MOST_BUTTONS = 4;
const SITTING_AT_FIRST = 6;
const FIRST_YAWN = 1.5;
const NEXT_YAWN = 2;

export interface Crowding {
  buttons: number;
  /** How many have got bored and climbed off. */
  left: number;
}
/** What it takes, what there is, and how many sit on the bench. A button lifts both by as much, so only waiting closes the gap. */
export const readings = ({ buttons, left }: Crowding): { mark: number; needle: number; sitting: number } => ({
  mark: Math.round(REAL_FEE + (buttons - left) * EIGHTH),
  needle: Math.round((BARE + buttons) * EIGHTH),
  sitting: SITTING_AT_FIRST + buttons * 2 - left,
});
export const isEnough = (crowding: Crowding): boolean => crowding.buttons > 0 && readings(crowding).needle >= readings(crowding).mark;

const RULER = { x: -0.22, z: -0.15, bottom: 0.14, height: 0.72, from: 3000, to: 13000 };
const DISH = { x: -0.68, z: -0.04, top: 0.36 };
const BENCH = { x: 0.6, z: -0.1, top: 0.52 };
const BEAM = 1.0;
const SEATS = 7;
const onRuler = (fee: number) => RULER.bottom + ((fee - RULER.from) / (RULER.to - RULER.from)) * RULER.height;
const CROWD: { model: ModelId; height: number }[] = [
  { model: "rubber_duck_toy", height: 0.12 }, { model: "carved_wooden_elephant", height: 0.115 }, { model: "garden_gnome", height: 0.17 }, { model: "concrete_cat_statue", height: 0.15 },
];

/** Scales for a fee: a needle that buttons push up, and a mark on a rope with everybody else on its other end. */
export class Pan extends Machine {
  onWon: (() => void) | null = null;
  readonly crowding: Crowding = { buttons: 0, left: 0 };
  private readonly dish: THREE.Object3D;
  private readonly needle: THREE.Object3D;
  private readonly mark: THREE.Object3D;
  private readonly bench: THREE.Object3D;
  private readonly ropes: { up: THREE.Mesh; down: THREE.Mesh };
  private readonly arm: THREE.Object3D;
  private readonly soldOut: THREE.Object3D;
  private readonly labels: Label[];
  private readonly sitters: THREE.Object3D[];
  private yawnIn = FIRST_YAWN;
  private isRunning = false;
  private isWon = false;
  private isSoldOut = false;

  static async load(sounds: MachineSounds): Promise<Pan> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const frame = new Workbench("pan");
    frame.add("paint", put(board(2.2, 0.05, 0.3, 0.016), 0, 0.026, -0.12), PAINT.teal, 0.6);
    for (const x of [-0.42, 1.02]) frame.add("paint", put(board(0.06, BEAM, 0.07, 0.014), x, BEAM / 2, RULER.z - 0.04), PAINT.red, 0.7);
    frame.add("paint", put(board(1.62, 0.06, 0.08, 0.016), 0.3, BEAM, RULER.z - 0.04), PAINT.yellow, 0.7);
    for (const x of [RULER.x + 0.2, BENCH.x]) frame.add("paint", put(lathed(0.05, 0.05, 0.03, 26, 0.008), x, BEAM, RULER.z + 0.02, { tilt: Math.PI / 2 }), PAINT.navy, 0.5).add("gold", put(lathed(0.012, 0.012, 0.05, 12), x, BEAM, RULER.z + 0.025, { tilt: Math.PI / 2 }), "#e6c25a");
    // The ruler, with a line for every thousand.
    frame.add("wood", put(board(0.22, RULER.height + 0.1, 0.022, 0.006), RULER.x, RULER.bottom + RULER.height / 2, RULER.z));
    for (let fee = RULER.from; fee <= RULER.to; fee += 500) frame.add("matt", put(board(fee % 1000 ? 0.05 : 0.09, 0.005, 0.003, 0.001), RULER.x - 0.1 + (fee % 1000 ? 0.025 : 0.045), onRuler(fee), RULER.z + 0.012), "#3a2a1c");
    frame.add("paint", put(board(0.09, 0.34, 0.09, 0.014), DISH.x, 0.2, DISH.z), PAINT.navy, 0.6).add("paint", put(lathed(0.1, 0.13, 0.05, 28), DISH.x, 0.07, DISH.z), PAINT.yellow, 0.6);
    // A post for the arm across the gate.
    frame.add("paint", put(board(0.07, 0.28, 0.07, 0.012), 1.08, 0.16, 0.17), PAINT.cream, 0.7);

    const dish = new Workbench("dish");
    dish.add("gold", plain(new THREE.LatheGeometry([[0, 0], [0.1, 0.004], [0.175, 0.016], [0.195, 0.034], [0.2, 0.034], [0.18, 0.008], [0.1, -0.006], [0, -0.01]].map(([x, y]) => new THREE.Vector2(x, y)), 40)), "#e0b24a");
    dish.add("wood", put(lathed(0.02, 0.02, 0.2, 14, 0.003), 0, -0.1, 0));
    const pointer = (id: string, color: string, side: 1 | -1) => new Workbench(id).add("paint", put(cutOut(new THREE.Shape().moveTo(0, 0).lineTo(side * 0.07, 0.052).lineTo(side * 0.25, 0.052).lineTo(side * 0.25, -0.052).lineTo(side * 0.07, -0.052).lineTo(0, 0), 0.022), 0, 0, 0), color, 0.35);
    const bench = new Workbench("bench");
    for (const z of [-0.075, 0.075]) bench.add("paint", put(board(0.74, 0.024, 0.13, 0.008), 0, z < 0 ? 0.05 : 0, z), z < 0 ? PAINT.blue : PAINT.orange, 0.6);
    for (const x of [-0.34, 0.34]) bench.add("paint", put(board(0.03, 0.09, 0.27, 0.008), x, 0.02, 0), PAINT.cream, 0.6).add("knit", cord([[x, 0.06, 0], [x * 0.55, 0.2, 0], [0, 0.32, 0]], 0.008), PAINT.red);
    const arm = new Workbench("arm");
    for (let i = 0; i < 9; i++) arm.add("paint", put(board(0.115, 0.046, 0.028, 0.006), -0.055 - i * 0.112, 0, 0), i % 2 ? PAINT.cream : PAINT.red, 0.5);
    arm.add("paint", put(lathed(0.05, 0.05, 0.05, 24), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.navy, 0.5);
    const string = () => new THREE.CylinderGeometry(0.006, 0.006, 1, 7).translate(0, -0.5, 0);
    const rope = () => new Workbench("rope").add("knit", plain(string(), 0.3), PAINT.red).glue();
    const clock = place("alarm_clock_01", { height: 0.2, only: (material) => !material.includes("glass") });
    const sitters = Array.from({ length: SITTING_AT_FIRST + MOST_BUTTONS * 2 }, (_, i) => place(CROWD[(i * 3 + (i >> 2)) % CROWD.length]!.model, { height: CROWD[(i * 3 + (i >> 2)) % CROWD.length]!.height }));
    return new Pan(sounds, {
      frame: await frame.glue(), dish: await dish.glue(), needle: await pointer("needle", PAINT.blue, -1).glue(), mark: await pointer("mark", PAINT.red, 1).glue(), bench: await bench.glue(), arm: await arm.glue(),
      up: await rope(), down: await rope(), clock: await clock, sitters: await Promise.all(sitters),
    });
  }
  private constructor(sounds: MachineSounds, made: Record<"frame" | "dish" | "needle" | "mark" | "bench" | "arm" | "up" | "down" | "clock", THREE.Group> & { sitters: THREE.Group[] }) {
    super(sounds);
    this.group.add(made.frame);
    made.clock.position.set(0.98, BEAM + 0.03, RULER.z - 0.03);
    made.clock.rotation.y = -0.2;
    this.group.add(made.clock);
    const label = (text: string, size: number, width: number, height: number, background: string, at: readonly [number, number, number]) => {
      const made = new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background, ink: background === PAINT.red ? "#fffaf0" : "#3a2a1c" }, 0.14);
      made.mesh.position.set(...at);
      return made;
    };
    const numbers = [4000, 6000, 8000, 10000, 12000].map((fee) => label(`${fee / 1000}`, 44, 0.06, 0.046, "#d9b98c", [RULER.x + 0.035, onRuler(fee), RULER.z + 0.0125]));
    const enough = label("ENOUGH", 58, 0.18, 0.075, PAINT.red, [0.152, 0, 0.0235]);
    const yours = label("YOURS", 58, 0.17, 0.075, "#bcd6ee", [-0.155, 0, 0.0235]);
    const sign = label("SOLD OUT", 120, 0.56, 0.17, "#f6ecd2", [0, -0.2, 0]);
    this.labels = [...numbers, enough, yours, sign];
    for (const { mesh } of numbers) this.group.add(mesh);
    this.dish = this.moving(made.dish, DISH.x, DISH.top, DISH.z);
    this.needle = this.moving(made.needle.add(yours.mesh), RULER.x - 0.02, 0, RULER.z + 0.014);
    this.mark = this.moving(made.mark.add(enough.mesh), RULER.x + 0.03, 0, RULER.z + 0.016);
    this.bench = this.moving(made.bench, BENCH.x, 0, BENCH.z);
    this.ropes = { up: this.moving(made.up, RULER.x + 0.17, BEAM - 0.02, RULER.z + 0.026).children[0] as THREE.Mesh, down: this.moving(made.down, BENCH.x, BEAM - 0.02, BENCH.z).children[0] as THREE.Mesh };
    this.arm = this.moving(made.arm, 1.08, 0.27, 0.215);
    const strings = [-0.2, 0.2].map(() => new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.13, 6), this.ropes.up.material));
    for (const [i, string] of strings.entries()) string.position.set(i ? 0.2 : -0.2, -0.06, -0.004);
    // Written on card, since nobody thought they would need it.
    const card = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.19, 0.008), this.ropes.up.material);
    card.position.set(0, -0.2, -0.006);
    this.soldOut = this.moving(new THREE.Group().add(card, ...strings, sign.mesh), 0.22, BEAM + 0.5, 0.09);
    this.soldOut.visible = false;
    this.sitters = made.sitters.map((sitter, i) => {
      const { x, y, z } = seat(i);
      sitter.position.set(x, y, z);
      this.bench.add(sitter);
      sitter.visible = i < SITTING_AT_FIRST;
      return sitter;
    });
    this.sockets.push({ id: "pan", on: this.group, at: new THREE.Vector3(DISH.x, DISH.top + 0.02, DISH.z), accepts: ({ id }) => id.startsWith("button-") && !this.isWon && this.crowding.buttons < MOST_BUTTONS });
    this.place(1);
  }

  /** People only get bored once it has begun. */
  begin(): void {
    this.isRunning = true;
  }
  get hasWon(): boolean {
    return this.isWon;
  }
  /** Takes a button that has landed on the pan. */
  take(button: THREE.Object3D): void {
    const i = this.crowding.buttons++;
    this.dish.attach(button);
    // Big enough to count from the wagon.
    button.scale.multiplyScalar(2);
    button.position.set(i === 0 ? -0.07 : 0.07 * (i % 2), 0.014 + i * 0.008, i > 1 ? 0.07 : -0.03);
    button.quaternion.copy(turned(0.1 * i, i));
    this.yawnIn = FIRST_YAWN;
    this.isRunning = true;
    this.sounds.tock(i);
    this.sounds.creak(0.4);
    this.seatCrowd();
  }
  /** Hangs up the sign. There was never enough of it. */
  sellOut(): void {
    this.isSoldOut = this.soldOut.visible = true;
    this.sounds.thump();
  }
  private seatCrowd(): void {
    const { sitting } = readings(this.crowding);
    for (const [i, sitter] of this.sitters.entries()) {
      if (i < sitting && !sitter.visible) {
        const { x, y, z } = seat(i);
        // They come from the right, one after the other.
        sitter.position.set(x + 0.35, y - 0.3, z + 0.25);
        sitter.visible = true;
      }
    }
  }
  private place(amount: number): void {
    const { mark, needle } = readings(this.crowding);
    this.mark.position.y += (onRuler(mark) - this.mark.position.y) * amount;
    this.needle.position.y += (onRuler(needle) - this.needle.position.y) * amount;
    // As much rope as it takes: what goes down on one end comes up on the other.
    this.bench.position.y = BENCH.top - (this.mark.position.y - onRuler(REAL_FEE));
    this.dish.position.y = DISH.top - this.crowding.buttons * 0.012;
    this.ropes.up.scale.y = BEAM - 0.02 - this.mark.position.y;
    this.ropes.down.scale.y = BEAM - 0.02 - this.bench.position.y - 0.32;
  }
  override update(dt: number): void {
    super.update(dt);
    if (this.isRunning && !this.isWon && (this.yawnIn -= dt) <= 0) {
      this.yawnIn = NEXT_YAWN;
      if (this.crowding.buttons > 0 || this.crowding.left < 2) {
        this.crowding.left++;
        this.sounds.squeak(0.7);
        this.seatCrowd();
      }
    }
    this.place(1 - Math.exp(-6 * dt));
    const { sitting } = readings(this.crowding);
    for (const [i, sitter] of this.sitters.entries()) {
      if (!sitter.visible) continue;
      const { x, y, z } = seat(i);
      if (i >= sitting) {
        // Off the edge, and away under the tray.
        sitter.position.x += dt * 0.5;
        sitter.position.z += dt * 0.35;
        sitter.position.y -= dt * 0.9;
        sitter.rotation.z -= dt * 2;
        sitter.visible = sitter.position.y > -0.55;
        continue;
      }
      sitter.rotation.z = approach(sitter.rotation.z, 0, 8, dt);
      sitter.position.set(approach(sitter.position.x, x, 7, dt), approach(sitter.position.y, y, 9, dt), approach(sitter.position.z, z, 7, dt));
    }
    if (!this.isWon && isEnough(this.crowding) && Math.abs(this.mark.position.y - onRuler(readings(this.crowding).mark)) < 0.01) {
      this.isWon = true;
      this.sounds.ratchet(1);
      this.onWon?.();
    }
    this.arm.rotation.z = approach(this.arm.rotation.z, this.isWon ? -1.35 : 0, 3.5, dt);
    this.soldOut.position.y = approach(this.soldOut.position.y, this.isSoldOut ? BEAM : BEAM + 0.5, 7, dt);
    this.soldOut.rotation.z = Math.sin(this.soldOut.position.y * 30) * 0.05 - 0.02;
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
  }
}
/** Two rows of them, the back one higher. */
const seat = (i: number) => ({ x: ((i % SEATS) - (SEATS - 1) / 2) * 0.1, y: i < SEATS ? 0.012 : 0.062, z: i < SEATS ? 0.075 : -0.075 });
