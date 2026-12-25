import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { PAINT, plain, Workbench } from "../world/workshop.ts";
import { HEAD, INK, MaskBench, type Where } from "./masks/mask-bench.ts";

// What is seen in the mirror of the dressing-up corner, and the board that it hangs on. The picture in a
// mirror is made of the same things as the wagon and stands behind its glass: nothing is drawn twice.

const bench = (seed: string): MaskBench => new MaskBench(new Workbench(seed));
const SKIN = "#ffd59a";

/** Whoever is in the wagon: a wooden peg with a face. It is nobody's likeness. The head is as large as a mask wants it, with its chin on y = 0. */
export async function makeYou(): Promise<{ whole: THREE.Group; head: THREE.Group; hat: THREE.Group; body: THREE.Group; hand: THREE.Group }> {
  const { y, radius } = HEAD;
  const [head, hat, body, hand, other] = await Promise.all([
    bench("you").ball([radius, radius * 0.97, radius * 0.94], SKIN, [0, y, 0], { around: 22 })
      .eyes({ z: 0.073, size: 0.0125 }).rosy(0.069, { apart: 0.09, y: 0.045, size: 0.0125 }).smile([0, 0.05, 0.0755], 0.0155, INK, 0.0025).glue(),
    bench("your hat").of("knit").ball([0.087, 0.062, 0.085], PAINT.red, [0, 0.108, -0.006], { around: 18, tilt: -0.12 }).ring(0.079, 0.0145, PAINT.cream, [0, 0.108, -0.004], { tilt: Math.PI / 2 - 0.1, sides: 24 })
      .of("plush").ball(0.026, PAINT.cream, [0, 0.182, -0.018], { around: 12 }).glue(),
    bench("your jumper").of("knit").drum(0.046, 0.078, 0.13, PAINT.navy, [0, -0.058, -0.01], { sides: 20 }).ring(0.04, 0.0125, PAINT.yellow, [0, -0.002, 0], { tilt: Math.PI / 2, sides: 18 }).ring(0.0625, 0.007, PAINT.cream, [0, -0.055, -0.01], { tilt: Math.PI / 2, sides: 22 }).glue(),
    makeHand(),
    makeHand(),
  ]);
  hand.position.set(-0.098, -0.092, 0.062);
  other.position.set(0.098, -0.092, 0.062);
  body.add(other);
  return { whole: new THREE.Group().add(head.add(hat), body, hand), head, hat, body, hand };
}
/** A mitten, holding on to the rim. */
const makeHand = () => bench("mitten").of("knit").ball([0.026, 0.021, 0.024], PAINT.red, [0, 0, 0], { around: 13 }).ball([0.01, 0.015, 0.012], PAINT.red, [0.022, 0.006, 0.004], { around: 9 }).glue();

/** The front of the wagon, from outside. Its rim is on y = 0. */
export const makeWagonFront = (): Promise<THREE.Group> => bench("wagon in the mirror")
  .slab([1.5, 0.5, 0.05], PAINT.red, [0, -0.27, 0], {}, 0.02).slab([1.56, 0.05, 0.12], PAINT.yellow, [0, -0.012, -0.01], {}, 0.02).slab([1.5, 0.05, 0.014], PAINT.cream, [0, -0.1, 0.03], {}, 0.005)
  .drum(0.074, 0.062, 0.05, PAINT.blue, [0, -0.13, 0.045], { tilt: Math.PI / 2, sides: 26 }).ring(0.067, 0.012, PAINT.yellow, [0, -0.13, 0.07], { sides: 26 }).ball([0.06, 0.06, 0.024], "#fff3c4", [0, -0.13, 0.068], { around: 18 })
  .glue();

/** What is behind whoever looks: a string of flags, and nothing else that would draw the eye. It is a long way off, so no shadow falls on it. */
export async function makeBehind(): Promise<THREE.Group> {
  const wall = bench("behind");
  const at = (x: number): Where => [x, 0.36 + x * x * 0.16, 0.03];
  wall.string([-1, -0.6, -0.2, 0.2, 0.6, 1].map(at), 0.006, "#8a5a34", 20);
  const colors = [PAINT.red, PAINT.yellow, PAINT.cream, PAINT.green, PAINT.pink, PAINT.orange];
  for (let i = 0; i < 11; i++) {
    const [x, y, z] = at(-0.9 + i * 0.18);
    wall.add(flag(), colors[i % colors.length]!, [x, y, z]);
  }
  const group = await wall.glue();
  return group.add(new THREE.Mesh(new THREE.PlaneGeometry(2.1, 1.5), new THREE.MeshBasicMaterial({ color: "#a9d9e4", fog: false })));
}
const flag = () => plain(new THREE.ExtrudeGeometry(new THREE.Shape([new THREE.Vector2(-0.055, 0), new THREE.Vector2(0.055, 0), new THREE.Vector2(0, -0.12)]), { depth: 0.008, bevelEnabled: false }));

/** A small one with a key in its back, who has smelled honey. It faces +z and stands on y = 0. */
export const makeRobot = (): Promise<THREE.Group> => bench("robot")
  .slab([0.062, 0.05, 0.046], "#7fb6d6", [0, 0.041, 0], {}, 0.012).slab([0.05, 0.036, 0.04], "#a9d3e8", [0, 0.085, 0.002], {}, 0.012)
  .ball([0.0085, 0.0085, 0.004], INK, [-0.012, 0.087, 0.0225], { around: 9 }).ball([0.0085, 0.0085, 0.004], INK, [0.012, 0.087, 0.0225], { around: 9 }).ball(0.003, "#fff", [-0.0145, 0.0905, 0.026], { around: 5 }).ball(0.003, "#fff", [0.0095, 0.0905, 0.026], { around: 5 })
  .string([[0, 0.1, 0], [0.004, 0.122, 0]], 0.0022, INK, 2).ball(0.008, PAINT.red, [0.004, 0.126, 0], { around: 8 })
  .slab([0.02, 0.018, 0.034], PAINT.yellow, [-0.016, 0.009, 0.004], {}, 0.006).slab([0.02, 0.018, 0.034], PAINT.yellow, [0.016, 0.009, 0.004], {}, 0.006)
  .ball(0.0115, PAINT.yellow, [-0.038, 0.046, 0.012], { around: 8 }).ball(0.0115, PAINT.yellow, [0.038, 0.046, 0.012], { around: 8 }).ring(0.012, 0.0042, PAINT.orange, [0.034, 0.05, -0.024], { sides: 9 })
  .glue();

/** Crayon on the glass. It faces out of the mirror. */
export const makeSmile = (): Promise<THREE.Group> => bench("smile on the glass")
  .smile([0, 0.02, 0], 0.19, PAINT.red, 0.014).ball([0.02, 0.03, 0.006], PAINT.red, [-0.12, 0.13, 0], { around: 10 }).ball([0.02, 0.03, 0.006], PAINT.red, [0.12, 0.13, 0], { around: 10 }).glue();

/** A square of cereal box, as large as one in the mirror looks through that mask. */
export const makeSquare = (): Promise<THREE.Group> => bench("one square").slab([0.12, 0.12, 0.012], PAINT.yellow, [0, 0, 0], {}, 0.005).glue();

export interface BoardSize {
  width: number;
  height: number;
  /** The opening of the mirror, and how far its middle is above the middle of the board. */
  mirror: { width: number; height: number; up: number };
}
/** The board that the way on is behind, with a hole where the mirror is, a frame round that, and a peg for each mask. The bulbs are apart, since they shine. */
export async function makeBoard({ width, height, mirror }: BoardSize, pegs: readonly { x: number; y: number }[]): Promise<THREE.Group> {
  const board = bench("dressing-up board");
  const [top, bottom] = [height / 2 - (mirror.up + mirror.height / 2), mirror.up - mirror.height / 2 + height / 2];
  const aside = (width - mirror.width) / 2;
  const wall = "#3f9aa3";
  for (const side of [-1, 1]) board.slab([aside, height, 0.05], wall, [(side * (mirror.width + aside)) / 2, 0, 0], {}, 0.02);
  if (top > 0.02) board.slab([mirror.width + 0.04, top, 0.05], wall, [0, height / 2 - top / 2, 0], {}, 0.02);
  if (bottom > 0.02) board.slab([mirror.width + 0.04, bottom, 0.05], wall, [0, -height / 2 + bottom / 2, 0], {}, 0.02);
  const thick = 0.085;
  for (const side of [-1, 1]) {
    board.slab([thick, mirror.height + thick * 1.7, 0.075], PAINT.yellow, [side * (mirror.width / 2 + thick * 0.36), mirror.up, 0.035], {}, 0.032);
    board.slab([mirror.width + thick * 1.7, thick, 0.074], PAINT.yellow, [0, mirror.up + side * (mirror.height / 2 + thick * 0.36), 0.035], {}, 0.032);
    // What it stands on.
    board.slab([0.09, 1.1, 0.07], PAINT.cream, [side * (width / 2 - 0.12), -height / 2 - 0.4, -0.05], {}, 0.02);
  }
  for (const { x, y } of pegs) board.drum(0.026, 0.032, 0.014, PAINT.cream, [x, y, 0.032], { tilt: Math.PI / 2, sides: 14 }).string([[x, y, 0.03], [x, y - 0.004, 0.09], [x, y + 0.022, 0.098]], 0.0095, PAINT.red, 5);
  const bulbs = bulbsRound(mirror);
  const group = await board.glue();
  return group.add(new THREE.Mesh(bulbs, new THREE.MeshBasicMaterial({ color: "#ffe7a3", fog: false })));
}
/** As in the room of somebody famous. */
function bulbsRound({ width, height, up }: BoardSize["mirror"]): THREE.BufferGeometry {
  const [x, y] = [width / 2 + 0.03, height / 2 + 0.03];
  return mergeGeometries([-1, -0.33, 0.33, 1].flatMap((share) => [-x, x].map((bx) => new THREE.SphereGeometry(0.026, 12, 8).translate(bx, up + share * y * 0.86, 0.088))))!;
}
