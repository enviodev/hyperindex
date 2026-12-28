import * as THREE from "three";
import { markMoving } from "../engine/raytrace-surface.ts";
import { FONTS } from "../engine/text.ts";
import { board, Label, PAINT, put, scrap, Workbench } from "../world/workshop.ts";

/** Metres. Its lower edge is at the origin, and its front faces +z. */
export const ENVELOPE = { wide: 0.27, high: 0.17 };
const [PAPER, FLAP] = ["#dcae74", "#c8945a"] as const;
/** One note sticks out for so many dollars, and there is room for this many. */
const DOLLARS_A_NOTE = 14;
const NOTES = 9;

/** Brown, open, with a yellow stamp: how much is in it is written on it, and can be seen from how much sticks out. */
export class EnvelopeModel {
  readonly group = new THREE.Group();
  private readonly notes: readonly THREE.Object3D[];
  private readonly back: THREE.Object3D;
  private readonly front: THREE.Object3D;
  private readonly amount: Label;
  private readonly slip: Label;
  private written = "";

  static async load(): Promise<EnvelopeModel> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const { wide, high } = ENVELOPE;
    const [front, back, ...notes] = await Promise.all([
      new Workbench("front of an envelope").add("card", put(board(wide, high, 0.008, 0.003), 0, high / 2, 0), PAPER)
        .add("paint", put(board(0.044, 0.05, 0.004, 0.001), wide / 2 - 0.034, high - 0.036, 0.005), PAINT.yellow, 0).glue(),
      new Workbench("back of an envelope").add("card", put(board(wide, high, 0.006, 0.003), 0, high / 2, 0), FLAP)
        .add("card", put(board(wide * 0.72, 0.075, 0.005, 0.002), 0, high + 0.028, -0.012, { tilt: -0.35 }), FLAP).glue(),
      ...Array.from({ length: NOTES }, (_, i) => new Workbench(`a note ${i}`).add("paint", put(board(wide * 0.78, high * 0.9, 0.004, 0.001), 0, 0, 0), i % 2 ? "#8fcf8a" : "#6fb872", 0)
        .add("paint", put(board(0.05, 0.05, 0.005, 0.02), 0, high * 0.28, 0), "#e9f7dc", 0).glue()),
    ]);
    return new EnvelopeModel(front!, back!, notes);
  }
  private constructor(front: THREE.Group, back: THREE.Group, notes: readonly THREE.Group[]) {
    [this.front, this.back, this.notes] = [front, back, notes];
    this.amount = new Label([{ text: "$100", size: 88, font: FONTS.hand, weight: 400 }], 0.19, 0.1, { background: PAPER, ink: "#4a2413" }, 0.35);
    this.amount.mesh.position.set(-0.03, ENVELOPE.high * 0.42, 0.0052);
    front.add(this.amount.mesh);
    this.slip = new Label([{ text: "1 ENVELOPE", size: 50, weight: 700 }, { text: "kept for you", size: 40, font: FONTS.hand, weight: 400 }], 0.26, 0.15, { background: "#ffd0da", ink: "#5a2f4a", border: "#e0566f" }, 0.35);
    this.slip.mesh.position.set(0, 0.085, 0);
    this.group.add(front, back, ...notes, this.slip.mesh);
    markMoving(this.group);
    this.write(100);
  }
  /** Only the shop's slip for it is here. */
  showSlip(): void {
    this.written = "";
    for (const part of [this.front, this.back, ...this.notes]) part.visible = false;
    this.slip.mesh.visible = true;
  }
  write(dollars: number): void {
    const text = `$${dollars}`;
    if (text === this.written) return;
    this.slip.mesh.visible = false;
    this.front.visible = this.back.visible = true;
    this.written = text;
    this.amount.write([{ text, size: 88, font: FONTS.hand, weight: 400 }]);
    const inside = Math.min(NOTES, Math.ceil(dollars / DOLLARS_A_NOTE));
    const thick = 0.006 + inside * 0.007;
    this.front.position.z = thick / 2;
    this.back.position.z = -thick / 2;
    for (const [i, note] of this.notes.entries()) {
      note.visible = i < inside;
      const across = inside > 1 ? i / (inside - 1) - 0.5 : 0;
      note.position.set(across * 0.03, ENVELOPE.high * (0.72 + 0.1 * Math.cos(i * 2.4)), (across * 0.7) * thick);
      note.rotation.z = -across * 0.42 + Math.sin(i * 5) * 0.05;
    }
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
