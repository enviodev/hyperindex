import * as THREE from "three";
import { board, cutOut, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { ball, cutTorus, dogHead } from "./shapes.ts";

/** What is stamped on a coin. It is what the coin is about, and stands out of it like the numbers on a die. */
export type Stamp = "bitcoin" | "dollar" | "cat" | "yam" | "lemon" | "loaf" | "dog" | "dogInAHat" | "press" | "plain";

const ORANGE = "#f7931a";
const BLUE = "#3f86dd";
const GOLD = "#ffc83d";
const WHITE = "#fff8ec";
const INK = "#4a3a6a";

/** The letter with its two strokes, leaning a little to the right, 1.4 high. */
function bitcoinSign(): THREE.BufferGeometry[] {
  const [down, up] = [-Math.PI / 2, Math.PI / 2];
  const letter = new THREE.Shape().moveTo(-0.45, -0.7).lineTo(0.1, -0.7).absarc(0.1, -0.33, 0.37, down, up, false).lineTo(0.05, 0.04).absarc(0.05, 0.37, 0.33, down, up, false).lineTo(-0.45, 0.7).closePath() as THREE.Shape;
  letter.holes.push(new THREE.Path().moveTo(-0.16, -0.46).lineTo(0.08, -0.46).absarc(0.08, -0.33, 0.13, down, up, false).lineTo(-0.16, -0.2).closePath() as THREE.Path);
  letter.holes.push(new THREE.Path().moveTo(-0.16, 0.26).lineTo(0.03, 0.26).absarc(0.03, 0.37, 0.11, down, up, false).lineTo(-0.16, 0.48).closePath() as THREE.Path);
  const strokes = [-0.24, 0.06].flatMap((x) => [-0.8, 0.8].map((y) => put(board(0.15, 0.28, 0.1, 0.04), x, y, 0.05)));
  return [cutOut(letter, 0.1, 0.02), ...strokes].map((piece) => piece.rotateZ(-0.24));
}
function dollarSign(): THREE.BufferGeometry[] {
  const curve = new THREE.CatmullRomCurve3(([[0.34, 0.34], [0.12, 0.52], [-0.22, 0.47], [-0.31, 0.2], [0, 0], [0.31, -0.2], [0.22, -0.47], [-0.12, -0.52], [-0.34, -0.34]] as const).map(([x, y]) => new THREE.Vector3(x, y, 0.04)));
  return [plain(new THREE.TubeGeometry(curve, 26, 0.095, 7)), ...[-0.65, 0.65].map((y) => put(board(0.17, 0.28, 0.12, 0.05), 0, y, 0.04))];
}
const STAMPS: Record<Stamp, (add: (geometry: THREE.BufferGeometry, color: string) => void) => void> = {
  plain: () => {},
  bitcoin: (add) => bitcoinSign().forEach((piece) => add(piece.scale(0.72, 0.72, 0.72), WHITE)),
  dollar: (add) => {
    for (const piece of dollarSign()) add(piece.scale(0.62, 0.62, 0.62), WHITE);
    for (const side of [0, Math.PI]) add(cutTorus(0.66, 0.062, Math.PI * 0.72).rotateZ(side - Math.PI * 0.36), WHITE);
  },
  cat: (add) => {
    add(ball(0.42, 0, -0.08, 0, [1.12, 0.92, 0.3]), WHITE);
    for (const side of [-1, 1]) {
      add(put(plain(new THREE.ConeGeometry(0.17, 0.34, 8)).scale(1, 1, 0.5), side * 0.27, 0.36, 0.02, { lean: -side * 0.3 }), WHITE);
      add(ball(0.055, side * 0.17, -0.05, 0.125, [1, 1.3, 0.5]), INK);
      for (const y of [-0.16, -0.26]) add(put(board(0.26, 0.028, 0.03, 0.012), side * 0.46, y, 0.1, { lean: side * (y + 0.21) * 2 }), INK);
    }
    add(ball(0.05, 0, -0.17, 0.135, [1.2, 0.8, 0.5]), "#ee8a7a");
  },
  yam: (add) => {
    add(ball(0.3, 0, 0, 0.02, [1.75, 1, 0.4]).rotateZ(0.5), "#ee7f4c");
    for (const x of [-0.24, 0.02, 0.26]) add(put(board(0.03, 0.16, 0.03, 0.012), x, x * 0.54 + 0.04, 0.13, { lean: 0.3 }), "#c25a35");
  },
  lemon: (add) => {
    add(ball(0.34, 0, 0, 0.02, [1.3, 1, 0.4]).rotateZ(0.4), "#fff27a");
    for (const side of [-1, 1]) add(ball(0.11, side * 0.42, side * 0.18, 0.03, [1, 0.8, 0.6]), "#fff27a");
    add(ball(0.17, 0.2, 0.43, 0.06, [1.3, 0.55, 0.4]).rotateZ(-0.1), "#5fa364");
  },
  loaf: (add) => {
    add(ball(0.33, 0, -0.04, 0.02, [1.55, 1, 0.45]), "#d98d4a");
    for (const x of [-0.24, 0, 0.24]) add(put(board(0.06, 0.34, 0.04, 0.018), x, 0.02, 0.14, { lean: -0.4 }), WHITE);
  },
  dog: (add) => dogHead(add, { size: 0.86, deep: 0.35 }),
  dogInAHat: (add) => dogHead(add, { size: 0.8, deep: 0.35, hat: "#f79ab5" }),
  press: (add) => {
    add(put(board(0.78, 0.8, 0.14, 0.05), 0, -0.02, 0.03), "#fff0a8");
    add(put(board(0.9, 0.16, 0.18, 0.06), 0, -0.42, 0.04), "#d9483b");
    add(put(board(0.9, 0.16, 0.18, 0.06), 0, 0.42, 0.04), "#d9483b");
    add(cutTorus(0.21, 0.055, Math.PI * 2).translate(0, 0.04, 0.12), "#d9483b");
    add(put(board(0.4, 0.05, 0.04, 0.02), 0, 0.04, 0.12), "#d9483b");
    add(put(board(0.05, 0.4, 0.04, 0.02), 0, 0.04, 0.12), "#d9483b");
  },
};

/** A fat coin standing up, its middle at the origin. The same on both sides. */
export function coin(stamp: Stamp, radius: number): Promise<THREE.Group> {
  const bench = new Workbench(`coin ${stamp}`);
  const [metal, rim] = stamp === "bitcoin" ? [ORANGE, "#ffb85c"] : stamp === "dollar" ? [BLUE, "#8dbdf5"] : [GOLD, "#ffe08a"];
  const thick = 0.17;
  bench.add("gloss", put(turned(1, 1, thick * 2, 36, 0.1), 0, 0, 0, { tilt: Math.PI / 2 }).scale(radius, radius, radius), metal);
  for (const back of [false, true]) {
    const add = (geometry: THREE.BufferGeometry, color: string) => void bench.add("gloss", geometry.translate(0, 0, thick - 0.01).rotateY(back ? Math.PI : 0).scale(radius, radius, radius), color);
    add(cutTorus(0.87, 0.07, Math.PI * 2), rim);
    STAMPS[stamp](add);
  }
  return bench.glue();
}
