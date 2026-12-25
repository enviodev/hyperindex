import * as THREE from "three";
import { Sheet } from "../collapse/wax.ts";
import { approach } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { drawMarks, isOver, type Marks } from "../together/todays-result.ts";
import { board, PAINT, plain, put, Workbench } from "../world/workshop.ts";
import { paperMaterial } from "./indexer-toy-parts.ts";

const BOX = { width: 0.23, height: 0.17, depth: 0.17, thick: 0.006 };
/** Thousandths of a metre, less a margin that keeps the edges of the cardboard in sight. */
const FRONT = { width: 214, height: 154 };
/** Strokes for boxes opened, in fives. More than these don't fit, and nobody counts them there. */
const MOST_STROKES = 25;
/** How far its lid stands open: a finger's width for whoever hasn't looked today, and wide once they have. */
const LID = { ajar: 0.16, open: 2.1 };

/** A cardboard box with TODAY on it in crayon. Its origin is under it, and it faces +z. */
export class TodaysBox {
  readonly group = new THREE.Group();
  private readonly front: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly lid: THREE.Group;
  private lidGoal: number = LID.ajar;

  static async load(marks: Marks, count: number): Promise<TodaysBox> {
    const { width, height, depth, thick } = BOX;
    const walls = new Workbench("today's box").add("card", put(board(width, thick, depth, 0.001), 0, thick / 2, 0), "#c99a62");
    for (const side of [-1, 1]) walls.add("card", put(board(width, height, thick, 0.001), 0, height / 2, side * (depth / 2)), "#d3a56c").add("card", put(board(thick, height, depth, 0.001), side * (width / 2), height / 2, 0), "#c2925a");
    walls.add("paint", put(plain(new THREE.PlaneGeometry(width - thick, depth - thick).rotateX(-Math.PI / 2)), 0, height * 0.55, 0), "#2b1a10", 0);
    const lid = new Workbench("today's lid").add("card", put(board(width + 0.012, thick, depth + 0.012, 0.001), 0, 0, depth / 2), "#d9ae77").add("paint", put(board(0.022, thick + 0.003, depth + 0.016, 0.001), 0, 0, depth / 2), PAINT.red, 0.2);
    return new TodaysBox(await walls.glue(), await lid.glue(), marks, count);
  }
  private constructor(walls: THREE.Group, lid: THREE.Group, marks: Marks, count: number) {
    const { height, depth } = BOX;
    this.lid = lid;
    lid.position.set(0, height + 0.004, -depth / 2);
    this.front = new THREE.Mesh(new THREE.PlaneGeometry(FRONT.width / 1000, FRONT.height / 1000), paperMaterial(document.createElement("canvas")));
    this.front.position.set(0, height / 2, depth / 2 + BOX.thick / 2 + 0.0006);
    this.front.receiveShadow = true;
    this.group.add(walls, lid, this.front);
    this.show(marks, count);
    lid.rotation.x = -this.lidGoal;
  }
  /** What is written on it: TODAY, and a question mark until there are marks to put there. Under it is a stroke for every box ever opened. */
  show(marks: Marks, count: number): void {
    const sheet = new Sheet({ ...FRONT, scale: 3, seed: "today", paper: "#dcb27c" });
    sheet.write("TODAY", FRONT.width / 2, 56, 58, "black", { align: "center", press: 1 });
    if (marks.length > 0) drawMarks(sheet, marks, { x: 40, y: 70, size: 38, step: { x: 48, y: 0 } });
    else sheet.write("?", FRONT.width / 2, 126, 76, "red", { align: "center", press: 1 });
    const strokes = Math.min(count, MOST_STROKES);
    for (let i = 0; i < strokes; i++) {
      const [five, one] = [Math.floor(i / 5), i % 5];
      const left = 14 + five * 40;
      if (one === 4) sheet.line([[left - 4, 146], [left + 28, 128]], "blue", 4, 1);
      else sheet.line([[left + one * 7, 128], [left + one * 7, 146]], "blue", 4, 1);
    }
    const { material } = this.front;
    material.map!.dispose();
    material.map = material.emissiveMap = canvasTexture(sheet.canvas());
    this.lidGoal = isOver(marks) ? LID.open : LID.ajar;
  }
  /** While what was in it is being played with. */
  open(): void {
    this.lidGoal = LID.open;
  }
  update(dt: number): void {
    this.lid.rotation.x = approach(this.lid.rotation.x, -this.lidGoal, 5, dt);
  }
}

/** A leaf at the end of the desk for it to stand on. Its top is at y = 0, and its left edge at x = 0. */
export const deskLeaf = (width: number, depth: number): Promise<THREE.Group> =>
  new Workbench("desk leaf")
    .add("paint", put(board(width, 0.026, depth, 0.008), width / 2, -0.013, 0), PAINT.yellow, 0.6)
    .add("wood", put(board(0.03, 0.17, 0.03, 0.004), width * 0.36, -0.1, 0, { lean: 0.85 }))
    .glue();
