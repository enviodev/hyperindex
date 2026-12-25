import * as THREE from "three";
import { approach } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { Grip } from "../play/hands.ts";
import { Paper } from "../cabin/indexer-toy-parts.ts";
import { MACHINE } from "../story/machine-words.ts";
import { board, cord, cutOut, PAINT, plain, put, turned, Workbench } from "../world/workshop.ts";

/** Metres. Its origin is on the desk, in the middle of its mouth, and it faces +z. */
const TUNNEL = { width: 0.46, height: 0.4, depth: 0.42, mouth: { half: 0.125, high: 0.17 } };
const GAUGE = 0.05;
const RAILS = { from: -0.4, to: 0.34, y: 0.012 };
/** Where the wagon waits in the dark, and where it comes out to. */
const WAGON = { hides: -0.29, waits: 0.13 };
const CARD = { width: 0.62, height: 0.4 };

function archShape(): THREE.Shape {
  const { width, height, mouth: { half, high } } = TUNNEL;
  const side = width / 2;
  // A hill that somebody has cut out by hand: not quite the same on both sides.
  const shape = new THREE.Shape().moveTo(-side, 0).bezierCurveTo(-side * 1.02, height * 0.62, -side * 0.62, height, -side * 0.06, height * 1.0).bezierCurveTo(side * 0.55, height * 1.01, side * 0.98, height * 0.7, side, 0).lineTo(half, 0).lineTo(half, high);
  return shape.absarc(0, high, half, 0, Math.PI, false).lineTo(-half, 0).closePath() as THREE.Shape;
}

async function makeWagon(): Promise<THREE.Group> {
  const bench = new Workbench("the wagon of the way through")
    .add("paint", put(board(0.13, 0.016, 0.2, 0.005), 0, 0.045, 0), PAINT.red, 0.6)
    .add("paint", put(board(0.13, 0.06, 0.014, 0.005), 0, 0.078, 0.093), PAINT.yellow, 0.6)
    .add("paint", put(board(0.13, 0.05, 0.014, 0.005), 0, 0.073, -0.093), PAINT.yellow, 0.6)
    .add("wood", put(turned(0.022, 0.026, 0.02, 20, 0.004), 0, 0.09, 0.106, { tilt: Math.PI / 2 }));
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.012, 0.045, 0.18, 0.004), side * 0.06, 0.072, 0), PAINT.teal, 0.6);
    for (const z of [-0.062, 0.062]) bench.add("paint", put(turned(0.026, 0.026, 0.014, 20, 0.004), side * GAUGE, 0.036, z, { lean: Math.PI / 2 }), PAINT.navy, 0.5);
  }
  return bench.glue();
}

/** A toy tunnel at the end of the desk. It is dark until somebody has their answer: then a wagon rolls out, and that is the way to the game. */
export class WayThrough {
  readonly group = new THREE.Group();
  readonly grip: Grip;
  /** Hangs on the wall, where the page puts it. */
  readonly card = new Paper(CARD.width, CARD.height, { paper: "#fbf1d4", edge: "#c9a46a" });
  private readonly wagon: THREE.Group;
  private readonly sign = new Paper(0.15, 0.066, { paper: "#f2bd4a", edge: "#8a3a1c" });
  private readonly lamp = new THREE.MeshBasicMaterial({ color: "#1a1008" });
  private readonly light = new THREE.PointLight("#ffc070", 0, 0.9, 2);
  private readonly isCalm: boolean;
  private out = 0;
  private cardAt = 0;
  private time = 0;
  /** The lamp lights up, the wagon comes out, and the card is there. */
  isOpen = false;

  static async load(isCalm: boolean, onPress: () => void): Promise<WayThrough> {
    const { width, height, depth, mouth: { half, high } } = TUNNEL;
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const bench = new Workbench("the way through")
      .add("paint", cutOut(archShape(), depth, 0.01).translate(0, 0, -depth), PAINT.green, 0.5)
      .add("paint", put(board(width * 1.02, 0.02, depth * 1.02, 0.006), 0, 0.004, -depth / 2), PAINT.cream, 0.5);
    // Bricks round the mouth, one of each colour that was left.
    const colors = [PAINT.red, PAINT.cream, PAINT.orange, PAINT.yellow, PAINT.pink, PAINT.cream, PAINT.red];
    for (const [i, color] of colors.entries()) {
      const angle = (i / (colors.length - 1)) * Math.PI;
      bench.add("paint", put(board(0.05, 0.036, 0.026, 0.006), Math.cos(angle) * (half + 0.02), high + Math.sin(angle) * (half + 0.02), 0.004, { lean: angle }), color, 0.5);
    }
    // Two bushes, and a cloud on a stick.
    bench.add("paint", put(plain(new THREE.IcosahedronGeometry(0.032, 2)), -0.17, 0.02, 0.02), PAINT.green, 0.3).add("paint", put(plain(new THREE.IcosahedronGeometry(0.024, 2)), 0.18, 0.015, 0.025), PAINT.green, 0.3);
    bench.add("wood", cord([[0.12, height - 0.05, -0.1], [0.13, height + 0.06, -0.1], [0.12, height + 0.1, -0.1]], 0.004));
    for (const [x, y, size] of [[0.09, 0.11, 0.028], [0.125, 0.122, 0.036], [0.162, 0.108, 0.026]] as const) bench.add("paint", put(plain(new THREE.SphereGeometry(size, 16, 12).scale(1, 0.85, 0.4)), x, height + y, -0.1), "#fff6e6", 0);
    for (const side of [-1, 1]) bench.add("wood", put(board(0.012, 0.014, RAILS.to - RAILS.from, 0.003), side * GAUGE, RAILS.y, (RAILS.from + RAILS.to) / 2));
    for (let z = 0.03; z < RAILS.to; z += 0.058) bench.add("wood", put(board(0.15, 0.008, 0.022, 0.003), 0, 0.004, z, { turn: Math.sin(z * 90) * 0.05 }));
    const [still, wagon] = await Promise.all([bench.glue(), makeWagon()]);
    return new WayThrough(isCalm, still, wagon, onPress);
  }
  private constructor(isCalm: boolean, still: THREE.Group, wagon: THREE.Group, onPress: () => void) {
    this.isCalm = isCalm;
    this.wagon = wagon;
    const { depth, mouth: { half, high } } = TUNNEL;
    const dark = new THREE.Mesh(new THREE.PlaneGeometry(half * 2.1, high + half * 1.05).translate(0, (high + half) / 2, -depth + 0.012), new THREE.MeshBasicMaterial({ color: "#120a06" }));
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.017, 16, 12), this.lamp);
    lamp.position.set(0, 0.09, 0.117);
    const { sign } = this;
    sign.write([{ text: MACHINE.goIn, size: 52 }], 3);
    sign.mesh.position.set(0, 0.142, 0.103);
    sign.mesh.rotation.x = -0.12;
    wagon.add(sign.mesh);
    // This gives what it is told a paint of its own, so the lamp comes after it: that is still to be lit.
    markMoving(wagon);
    wagon.add(lamp);
    this.light.position.set(0, 0.16, 0.24);
    this.group.add(still, dark, wagon, this.light);
    this.card.mesh.visible = false;
    const way = this;
    this.grip = {
      id: "way-through", verb: "press", on: this.group, object: wagon, radius: 0.16,
      get enabled() {
        return way.isOpen && way.out > 0.9;
      },
      onPress,
    };
    this.update(0);
  }
  /** What the card says once `isOpen`. */
  write(answer: string, speed: string): void {
    this.card.write([{ text: answer, size: 74, color: "#b3261c" }, { text: speed, size: 36 }, { text: " ", size: 12 }, { text: MACHINE.behind, size: 50, color: "#14494b" }], 26);
  }
  update(dt: number): void {
    const { isOpen, isCalm, wagon } = this;
    this.time += dt;
    this.out = isCalm ? Number(isOpen) : approach(this.out, Number(isOpen), 2.6, dt);
    this.cardAt = isCalm ? Number(isOpen) : approach(this.cardAt, Number(isOpen), 5, dt);
    // It has waited long enough, and rolls a little by itself.
    const eager = isCalm || this.out < 0.98 ? 0 : 0.012 * Math.max(0, Math.sin(this.time * 1.3));
    wagon.position.set(0, RAILS.y - 0.004, WAGON.hides + (WAGON.waits - WAGON.hides) * this.out + eager);
    this.lamp.color.set("#1a1008").lerp(new THREE.Color(4, 2.8, 1.4), this.out);
    this.sign.mesh.visible = this.out > 0.3;
    this.light.intensity = this.out * 0.16;
    this.card.mesh.visible = this.cardAt > 0.02;
    this.card.mesh.scale.setScalar(Math.max(1e-3, this.cardAt));
  }
}
