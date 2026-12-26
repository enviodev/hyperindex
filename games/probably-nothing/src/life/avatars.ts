import * as THREE from "three";
import { eggFront, face } from "../world/face.ts";
import { board, plain, put, tapered, turned, type Workbench } from "../world/workshop.ts";

// Everybody a doll knows, it knows as a small square picture. So the picture is its head: a block with
// somebody carved in its front. Who that is goes with the colour of its coat, and hangs on its chest too.
// They are who people of these years talk about. None is a collection's picture, or one of the toys in `src/toys`.

export const AVATARS = ["bear", "bull", "whale", "dog", "moon", "crab", "parrot", "penguin", "turtle", "egg"] as const;
export type AvatarId = (typeof AVATARS)[number];

/** The block. It stands on the neck, which is the origin. */
const BLOCK = { wide: 0.56, tall: 0.49, deep: 0.4, y: 0.222 };
const FRONT = BLOCK.deep / 2;
const [INK, WHITE, CREAM, GOLD, RED, GREEN] = ["#2a1a1c", "#fff6e6", "#fff0d2", "#f2b632", "#e0432f", "#3f9f62"] as const;
type Three = readonly [x: number, y: number, z: number];

const box = ([wide, tall, deep]: Three, x: number, y: number, z: number, lean = 0) => put(board(wide, tall, deep, Math.min(wide, tall, deep) * 0.24), x, y, z, { lean });
const egg = (radii: Three, x: number, y: number, z: number, lean = 0, sides = 16) => put(plain(new THREE.SphereGeometry(1, sides, Math.round(sides * 0.65)).scale(...radii), 0.5), x, y, z, { lean });
const cone = (radius: number, tall: number, x: number, y: number, z: number, { lean = 0, tilt = 0, sides = 14, flat = 1 } = {}) => put(plain(new THREE.ConeGeometry(radius, tall, sides).scale(1, 1, flat), 0.5), x, y, z, { lean, tilt });
const disc = (radius: number, deep: number, x: number, y: number, z: number) => put(turned(radius, radius, deep, 22, deep * 0.3), x, y, z, { tilt: Math.PI / 2 });

/** The heads are carved by hand, one colour a piece. */
class Carving {
  private readonly bench: Workbench;
  private readonly place: THREE.Matrix4;
  constructor(bench: Workbench, place = new THREE.Matrix4()) {
    [this.bench, this.place] = [bench, place];
  }
  add(color: THREE.ColorRepresentation, ...pieces: THREE.BufferGeometry[]): this {
    for (const piece of pieces) this.bench.add("paint", piece.applyMatrix4(this.place), color, 0);
    return this;
  }
  /** The same on the left and on the right. */
  both(color: THREE.ColorRepresentation, piece: (side: -1 | 1) => THREE.BufferGeometry): this {
    return this.add(color, piece(-1), piece(1));
  }
  /** A round head that comes out of the picture, and its eyes. */
  head(color: string, { wide = 0.21, tall = 0.19, deep = 0.15, y = 0.2, eyes = 0.02, hasCheeks = false, hasEyes = true} = {}): this {
    this.add(color, egg([wide, tall, deep], 0, y, FRONT, 0, 24));
    const front = eggFront(wide, tall, deep);
    if (hasEyes) face(this.bench, "paint", { at: [0, y, FRONT], width: wide * 2, front, eyes, isPlain: true, hasCheeks });
    return this;
  }
}

/** Who is in the picture. The front of the block is at `FRONT`, and its middle 0.22 m up. */
const PICTURES: Record<AvatarId, { behind: string; carve(carving: Carving): void }> = {
  // Everything goes down.
  bear: { behind: "#f3a48d", carve: (it) => {
    it.both("#7a4d36", (side) => egg([0.09, 0.09, 0.055], side * 0.17, 0.395, FRONT + 0.04)).both("#e3a87f", (side) => egg([0.052, 0.052, 0.03], side * 0.17, 0.392, FRONT + 0.08));
    it.head("#7a4d36").add("#e9bd94", egg([0.1, 0.075, 0.06], 0, 0.125, FRONT + 0.125)).add(INK, egg([0.036, 0.026, 0.024], 0, 0.158, FRONT + 0.178));
    it.both(INK, (side) => box([0.075, 0.018, 0.02], side * 0.09, 0.285, FRONT + 0.128, side * 0.4));
  } },
  // Everything goes up, and its eyes stay red until it does.
  bull: { behind: "#8fd3a4", carve: (it) => {
    it.both("#fff0cf", (side) => tapered([[side * 0.13, 0.33, FRONT], [side * 0.27, 0.36, FRONT + 0.02], [side * 0.345, 0.45, FRONT + 0.03], [side * 0.325, 0.55, FRONT + 0.03]], 0.055, 0.014, { along: 12, sides: 10 }));
    it.both("#9a5535", (side) => egg([0.085, 0.042, 0.035], side * 0.225, 0.265, FRONT + 0.02, side * -0.3));
    it.head("#b8683f", { hasEyes: false }).add("#7d412a", egg([0.09, 0.055, 0.06], 0, 0.365, FRONT + 0.05));
    it.add("#f2c8a0", egg([0.125, 0.08, 0.07], 0, 0.105, FRONT + 0.115)).both("#5a3024", (side) => egg([0.018, 0.022, 0.012], side * 0.048, 0.118, FRONT + 0.182));
    it.add(GOLD, plain(new THREE.TorusGeometry(0.04, 0.012, 8, 18).translate(0, 0.065, FRONT + 0.185), 0.4));
    it.both("#ff2a1c", (side) => disc(0.042, 0.03, side * 0.088, 0.225, FRONT + 0.14)).both("#ffd9c4", (side) => disc(0.02, 0.03, side * 0.088, 0.225, FRONT + 0.148));
    it.both("#ff4a34", (side) => cone(0.026, 0.2, side * 0.1, 0.222, FRONT + 0.25, { tilt: Math.PI / 2 }));
  } },
  // Has most of it. When it turns over, everybody gets wet.
  whale: { behind: "#ffe0a3", carve: (it) => {
    it.head("#3d7fc4", { wide: 0.235, tall: 0.175, y: 0.185, eyes: 0.045 }).add("#eaf4ff", egg([0.19, 0.08, 0.075], 0, 0.092, FRONT + 0.095, 0, 22));
    for (const x of [-0.09, -0.03, 0.03, 0.09]) it.add("#a9c9e6", box([0.009, 0.06, 0.012], x, 0.082, FRONT + 0.168 - Math.abs(x) * 0.12));
    it.both("#2f69a8", (side) => egg([0.1, 0.045, 0.03], side * 0.25, 0.12, FRONT + 0.05, side * -0.5));
    it.both("#8fdcff", (side) => tapered([[0, 0.34, FRONT + 0.05], [side * 0.02, 0.45, FRONT + 0.05], [side * 0.09, 0.52, FRONT + 0.05], [side * 0.15, 0.48, FRONT + 0.05]], 0.026, 0.02, { along: 14, sides: 9 })).both("#8fdcff", (side) => egg([0.028, 0.034, 0.028], side * 0.155, 0.45, FRONT + 0.05));
  } },
  // It was a joke, and then it was money.
  dog: { behind: "#7cc6e6", carve: (it) => {
    it.both("#c9813a", (side) => cone(0.09, 0.19, side * 0.155, 0.415, FRONT + 0.05, { lean: side * -0.3, flat: 0.6 })).both("#fff0dc", (side) => cone(0.048, 0.11, side * 0.15, 0.4, FRONT + 0.09, { lean: side * -0.3, flat: 0.5 }));
    it.head("#e09a4c").both("#fff3e0", (side) => egg([0.085, 0.07, 0.05], side * 0.105, 0.125, FRONT + 0.085)).both("#fff3e0", (side) => egg([0.032, 0.018, 0.02], side * 0.085, 0.285, FRONT + 0.115, side * 0.3));
    it.add("#fff3e0", egg([0.085, 0.065, 0.07], 0, 0.12, FRONT + 0.12)).add(INK, egg([0.033, 0.024, 0.022], 0, 0.155, FRONT + 0.182)).add("#ef7f8a", egg([0.026, 0.042, 0.02], 0.022, 0.066, FRONT + 0.165));
    it.add(INK, box([0.09, 0.01, 0.012], 0, 0.108, FRONT + 0.186));
  } },
  // Everybody was going there.
  moon: { behind: "#33407a", carve: (it) => {
    it.head("#ffe9a8", { wide: 0.215, tall: 0.205, y: 0.215, hasCheeks: true });
    const front = eggFront(0.215, 0.205, 0.15);
    for (const [x, y, size] of [[-0.12, 0.1, 0.036], [0.11, 0.115, 0.03], [0.02, 0.135, 0.02], [-0.06, -0.12, 0.028], [0.13, -0.085, 0.022]] as const) it.add("#e3bd62", egg([size, size * 0.9, 0.014], x, 0.215 + y, FRONT + front(x, y) - 0.003));
    it.add(INK, plain(new THREE.TorusGeometry(0.03, 0.007, 6, 12, Math.PI).rotateZ(Math.PI).translate(0, 0.17, FRONT + 0.147), 0.4));
    for (const [x, y, size] of [[-0.215, 0.405, 0.022], [0.21, 0.375, 0.016], [0.215, 0.06, 0.02], [-0.21, 0.05, 0.014]] as const) it.add("#ffffff", box([size, size, 0.02], x, y, FRONT + 0.01, Math.PI / 4));
  } },
  // Neither up nor down.
  crab: { behind: "#8fd8d2", carve: (it) => {
    it.both("#c9431f", (side) => tapered([[side * 0.15, 0.13, FRONT + 0.06], [side * 0.26, 0.17, FRONT + 0.09], [side * 0.27, 0.29, FRONT + 0.1]], 0.03, 0.026, { along: 10, sides: 9 }));
    it.both("#ee6338", (side) => egg([0.075, 0.09, 0.05], side * 0.26, 0.36, FRONT + 0.1, side * 0.2)).both("#8fd8d2", (side) => cone(0.036, 0.11, side * 0.25, 0.425, FRONT + 0.115, { lean: Math.PI + side * 0.15, flat: 1.6 }));
    it.head("#ee6338", { wide: 0.2, tall: 0.13, y: 0.145, hasEyes: false }).add("#ffb48f", egg([0.12, 0.045, 0.04], 0, 0.08, FRONT + 0.1));
    it.both("#ee6338", (side) => put(turned(0.018, 0.022, 0.12, 10), side * 0.072, 0.28, FRONT + 0.07)).both(WHITE, (side) => egg([0.055, 0.058, 0.05], side * 0.072, 0.345, FRONT + 0.08));
    // One each way.
    it.both(INK, (side) => egg([0.027, 0.031, 0.02], side * 0.09, 0.345, FRONT + 0.122)).both("#ffffff", (side) => egg([0.009, 0.01, 0.006], side * 0.09 - 0.008, 0.357, FRONT + 0.14));
    it.add(INK, box([0.09, 0.011, 0.012], 0, 0.15, FRONT + 0.148));
    for (const x of [-0.13, -0.05, 0.05, 0.13]) it.add("#c9431f", egg([0.02, 0.05, 0.03], x, 0.035, FRONT + 0.06, x * 3));
  } },
  // Says it again, and louder.
  parrot: { behind: "#ffd35c", carve: (it) => {
    for (const [i, x] of [-0.07, 0, 0.07].entries()) it.add(["#e8443a", "#ff7a3d", "#3f8fdc"][i]!, egg([0.032, 0.1, 0.03], x, 0.43 - Math.abs(x) * 0.4, FRONT + 0.05, -x * 5));
    it.head("#e8443a", { hasEyes: false }).both("#fff8ea", (side) => egg([0.085, 0.092, 0.04], side * 0.1, 0.21, FRONT + 0.1)).both(INK, (side) => egg([0.032, 0.038, 0.02], side * 0.1, 0.22, FRONT + 0.137)).both("#ffffff", (side) => egg([0.011, 0.012, 0.008], side * 0.1 - 0.01, 0.234, FRONT + 0.154));
    // Its beak is never shut.
    it.add("#2f2a3d", egg([0.05, 0.035, 0.05], 0, 0.098, FRONT + 0.125)).add("#ef7f8a", egg([0.03, 0.014, 0.03], 0, 0.11, FRONT + 0.155));
    it.add("#ffb52e", tapered([[0, 0.23, FRONT + 0.13], [0, 0.215, FRONT + 0.2], [0, 0.16, FRONT + 0.235], [0, 0.12, FRONT + 0.22]], 0.055, 0.012, { along: 12, sides: 12 }));
    it.both("#3f8fdc", (side) => egg([0.045, 0.09, 0.04], side * 0.205, 0.12, FRONT + 0.03, side * 0.3));
  } },
  // Keeps its keys where it is cold.
  penguin: { behind: "#bfe9fb", carve: (it) => {
    it.head("#2f3d63", { hasEyes: false }).both("#fffaf0", (side) => egg([0.1, 0.125, 0.05], side * 0.07, 0.185, FRONT + 0.105)).add("#fffaf0", egg([0.13, 0.08, 0.05], 0, 0.115, FRONT + 0.1));
    it.both(INK, (side) => egg([0.032, 0.038, 0.02], side * 0.085, 0.215, FRONT + 0.146)).both("#ffffff", (side) => egg([0.011, 0.012, 0.008], side * 0.085 - 0.01, 0.229, FRONT + 0.163)).both("#f6a5a5", (side) => egg([0.03, 0.02, 0.012], side * 0.135, 0.155, FRONT + 0.127));
    it.add("#f59a33", cone(0.04, 0.09, 0, 0.165, FRONT + 0.185, { tilt: Math.PI / 2 }));
    it.add("#e2503f", egg([0.185, 0.1, 0.14], 0, 0.36, FRONT + 0.005, 0, 22)).add(WHITE, tapered([[-0.19, 0.315, FRONT + 0.055], [-0.1, 0.32, FRONT + 0.135], [0.1, 0.32, FRONT + 0.135], [0.19, 0.315, FRONT + 0.055]], 0.032, 0.032, { along: 16, sides: 10 }), egg([0.045, 0.045, 0.045], 0, 0.47, FRONT + 0.02));
  } },
  // Bought once, and has not moved since.
  turtle: { behind: "#f7b9a0", carve: (it) => {
    it.add("#3f7d4c", egg([0.245, 0.22, 0.09], 0, 0.245, FRONT, 0, 22));
    for (const turn of [-1.25, -0.62, 0, 0.62, 1.25]) it.add("#6fae5f", egg([0.05, 0.036, 0.022], Math.sin(turn) * 0.195, 0.245 + Math.cos(turn) * 0.172, FRONT + 0.05, -turn));
    it.head("#a4d06a", { wide: 0.165, tall: 0.145, y: 0.19, deep: 0.18, hasCheeks: true, eyes: 0.03 });
    it.both("#7fb04c", (side) => egg([0.055, 0.02, 0.03], side * 0.078, 0.257, FRONT + 0.148, side * 0.12)).add("#4d7a35", box([0.1, 0.01, 0.014], 0, 0.125, FRONT + 0.163)).both("#4d7a35", (side) => egg([0.007, 0.009, 0.006], side * 0.02, 0.182, FRONT + 0.18));
    it.both("#a4d06a", (side) => egg([0.06, 0.045, 0.05], side * 0.19, 0.045, FRONT + 0.055));
  } },
  // Came today, and has no picture yet.
  egg: { behind: "#b9a6ea", carve: (it) => {
    it.head("#fff3df", { wide: 0.165, tall: 0.205, y: 0.215, eyes: -0.015, hasCheeks: true });
    const front = eggFront(0.165, 0.205, 0.15);
    for (const [x, y, size] of [[-0.075, 0.1, 0.026], [0.06, 0.125, 0.02], [0.1, 0.06, 0.026], [-0.01, 0.075, 0.016]] as const) it.add("#7ec4b0", egg([size, size, 0.01], x, 0.215 + y, FRONT + front(x, y)));
    // The first crack.
    for (const [i, x] of [-0.03, 0.0, 0.03, 0.06].entries()) it.add("#a5835e", box([0.042, 0.008, 0.01], x, 0.385 + (i % 2) * 0.006, FRONT + front(x, 0.172) + 0.002, i % 2 ? -0.75 : 0.75));
    it.add("#d9a25a", egg([0.2, 0.05, 0.12], 0, 0.035, FRONT + 0.02));
    for (const [i, x] of [-0.16, -0.08, 0, 0.08, 0.16].entries()) it.add("#b97f3d", box([0.09, 0.014, 0.02], x, 0.04 + (i % 2) * 0.02, FRONT + 0.125 - Math.abs(x) * 0.3, i % 2 ? 0.35 : -0.3));
  } },
};

/** A block for a head, with a fat frame round whoever is in it. */
export function avatarHead(id: AvatarId): (bench: Workbench) => void {
  return (bench) => {
    const { wide, tall, deep, y } = BLOCK;
    const { behind, carve } = PICTURES[id];
    bench.add("paint", put(board(wide, tall, deep, 0.06), 0, y, 0), behind, 0.35);
    for (const side of [-1, 1]) {
      bench.add("paint", put(board(wide + 0.02, 0.055, 0.09, 0.024), 0, y + side * (tall / 2 - 0.022), FRONT - 0.005), CREAM, 0.5);
      bench.add("paint", put(board(0.055, tall + 0.01, 0.09, 0.024), side * (wide / 2 - 0.022), y, FRONT - 0.005), CREAM, 0.5);
    }
    carve(new Carving(bench));
    // Many have their backs to the line, and a block without anything on it is a box.
    for (const [turn, out, size] of [[Math.PI, deep / 2, 1.9], [Math.PI / 2, wide / 2, 1.45], [-Math.PI / 2, wide / 2, 1.45]] as const) {
      const onTheBlock = new THREE.Matrix4().makeRotationY(turn).setPosition(Math.sin(turn) * out, y, Math.cos(turn) * out);
      EMBLEMS[id](new Carving(bench, onTheBlock.multiply(new THREE.Matrix4().makeScale(size, size, 1)).multiply(new THREE.Matrix4().makeTranslation(0, -UP, -OUT))));
    }
  };
}

// ---- What it is known by ----

/** How far out the chest is, and how high its middle. */
const CHEST = { z: 0.178, y: 0.345 };
const { z: OUT, y: UP } = CHEST;
/** What a price did, from left to right. */
const candles = (it: Carving, heights: readonly number[], color: string) => {
  it.add(WHITE, box([0.24, 0.19, 0.03], 0, UP, OUT));
  for (const [i, up] of heights.entries()) it.add(color, box([0.042, 0.075, 0.02], (i - 1) * 0.068, UP + up, OUT + 0.018), box([0.01, 0.125, 0.014], (i - 1) * 0.068, UP + up, OUT + 0.014));
};
const coin = (it: Carving) => {
  it.add("#c98a1c", disc(0.1, 0.03, 0, UP, OUT)).add(GOLD, disc(0.084, 0.03, 0, UP, OUT + 0.008));
  // A B with two strokes.
  it.add(WHITE, box([0.02, 0.1, 0.016], -0.026, UP, OUT + 0.026), ...[-1, 0, 1].map((k) => box([0.058, 0.018, 0.016], 0.002, UP + k * 0.041, OUT + 0.026)), ...[-1, 1].map((k) => box([0.018, 0.034, 0.016], 0.033, UP + k * 0.021, OUT + 0.026)));
  it.add(WHITE, ...[-1, 1].flatMap((up) => [-0.012, 0.012].map((x) => box([0.01, 0.024, 0.016], x, UP + up * 0.06, OUT + 0.026))));
};
/** The gem of the notebook that runs machines: two halves with a gap between them. */
const gem = (it: Carving, light: string, dark: string) => {
  const half = (side: number, points: readonly (readonly [number, number])[]) => {
    const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x * side, y)));
    return put(plain(new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.004, bevelSegments: 1 }), 0.4), 0, UP, OUT - 0.012);
  };
  for (const [side, color] of [[-1, light], [1, dark]] as const) it.add(color, half(side, [[0, 0.115], [0.068, 0.0], [0, -0.038]]), half(side, [[0, -0.062], [0.066, -0.022], [0, -0.115]]));
};
const tube = (radius: number, thick: number, x: number, y: number, arc = Math.PI * 2) => plain(new THREE.TorusGeometry(radius, thick, 8, 22, arc).translate(x, y, OUT + 0.012), 0.4);
const EMBLEMS: Record<AvatarId, (carving: Carving) => void> = {
  bear: (it) => candles(it, [0.035, 0, -0.035], RED),
  bull: (it) => candles(it, [-0.035, 0, 0.035], GREEN),
  whale: coin,
  // A paw on it, and it was worth something.
  dog: (it) => void it.add("#c98a1c", disc(0.1, 0.03, 0, UP, OUT)).add("#ffd54a", disc(0.084, 0.03, 0, UP, OUT + 0.008)).add("#8f5a14", egg([0.036, 0.03, 0.014], 0, UP - 0.02, OUT + 0.024), ...[[-0.045, 0.012], [-0.016, 0.036], [0.016, 0.036], [0.045, 0.012]].map(([x, y]) => egg([0.014, 0.018, 0.012], x!, UP + y!, OUT + 0.024))),
  moon: (it) => void it.add("#fff6ea", egg([0.042, 0.095, 0.035], 0, UP + 0.01, OUT)).add(RED, cone(0.034, 0.06, 0, UP + 0.095, OUT + 0.006), ...[-1, 1].map((side) => box([0.034, 0.06, 0.022], side * 0.048, UP - 0.055, OUT + 0.008, side * 0.4))).add("#6fc0ee", egg([0.018, 0.018, 0.014], 0, UP + 0.03, OUT + 0.03)).add("#ffb52e", cone(0.026, 0.06, 0, UP - 0.105, OUT + 0.006, { lean: Math.PI })),
  crab: (it) => candles(it, [0, 0.004, 0], "#e0912f"),
  parrot: (it) => void it.add("#fff6ea", put(plain(new THREE.CylinderGeometry(0.075, 0.026, 0.12, 18), 0.4), 0.02, UP, OUT + 0.02, { lean: -Math.PI / 2 })).add(RED, egg([0.022, 0.078, 0.04], 0.082, UP, OUT + 0.02), box([0.05, 0.05, 0.04], -0.06, UP, OUT + 0.02), box([0.024, 0.06, 0.024], -0.045, UP - 0.045, OUT + 0.02, -0.2)),
  penguin: (it) => void it.add("#f4fcff", ...[0, 1, 2].flatMap((k) => { const turn = (k * Math.PI) / 3; return [box([0.02, 0.21, 0.022], 0, 0, 0), ...[-1, 1].flatMap((end) => [-1, 1].map((side) => box([0.014, 0.05, 0.02], side * 0.017, end * 0.07, 0, side * end * -0.8)))].map((bar) => bar.rotateZ(turn).translate(0, UP, OUT + 0.01)); })),
  turtle: (it) => void it.add("#dfe6ee", tube(0.046, 0.014, 0, UP + 0.035, Math.PI)).add(GOLD, box([0.14, 0.11, 0.045], 0, UP - 0.02, OUT + 0.01)).add("#7a4d12", egg([0.016, 0.016, 0.01], 0, UP - 0.008, OUT + 0.034), box([0.013, 0.04, 0.012], 0, UP - 0.03, OUT + 0.032)),
  egg: (it) => gem(it, "#8fa2f5", "#5b6fd6"),
};
export const avatarChest = (id: AvatarId) => (bench: Workbench): void => EMBLEMS[id](new Carving(bench));

/** The colour of the coat that each of them has at home. */
const COATS: Record<AvatarId, THREE.Color> = Object.fromEntries(Object.entries({ bear: "#e2604e", bull: "#5fa364", whale: "#4a82bd", dog: "#f2b93c", egg: "#f0909c", parrot: "#a58ad0", moon: "#46538f", turtle: "#3f9f9a", penguin: "#5fb08a", crab: "#fff0d8" }).map(([id, color]) => [id, new THREE.Color(color)])) as Record<AvatarId, THREE.Color>;
const known = new Map<number, AvatarId>();
/** Who comes in a coat of this colour: whoever has the nearest one, so that a doll who comes back is the same one. */
export function avatarIn(coat: THREE.Color): AvatarId {
  const color = coat.getHex();
  let id = known.get(color);
  if (id) return id;
  const away = (other: AvatarId) => (COATS[other].r - coat.r) ** 2 + (COATS[other].g - coat.g) ** 2 + (COATS[other].b - coat.b) ** 2;
  known.set(color, (id = AVATARS.reduce((best, other) => (away(other) < away(best) ? other : best))));
  return id;
}
