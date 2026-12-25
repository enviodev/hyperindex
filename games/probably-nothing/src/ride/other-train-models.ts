import * as THREE from "three";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import { roundedBox } from "../world/toys.ts";
import { cord, crumb, PAINT, plain, put, turned, Workbench } from "../world/workshop.ts";
import type { LoadId } from "./other-train-loads.ts";

// Each load is what its name says, in its own colours, on a board with that name in front. Only animals have faces.
// Whatever moves as one is one mesh, so letters are little sticks and not pictures. Measured in metres. A load
// stands on y = 0 and faces +z.

/** Each way, of a load. */
export const LOAD_SIZE = 0.56;
const INK = "#17110d";
const WHITE = "#fbf6ea";
const DUCK = "#f4c02f";
const BEAK = "#ea7a26";

type Color = THREE.ColorRepresentation;
type Where = readonly [x: number, y: number, z: number];
type Turned = { tilt?: number; lean?: number; turn?: number };

/** The halls are dim beside the line, and these are the newest toys in them. */
const FRESH = 1.2;

/** Puts down pieces in paint, or in one other stuff, so that it stays one mesh. */
class Bench {
  readonly workbench: Workbench;
  private readonly stuff: "paint" | "knit";
  /** Where what is added now stands. */
  private frame: THREE.Matrix4 | null = null;
  constructor(seed: string, stuff: "paint" | "knit" = "paint") {
    this.workbench = new Workbench(seed);
    this.stuff = stuff;
  }
  add(geometry: THREE.BufferGeometry, color: Color, [x, y, z]: Where, how: Turned = {}): this {
    const piece = put(geometry, x, y, z, how);
    if (this.frame) piece.applyMatrix4(this.frame);
    this.workbench.add(this.stuff, piece, new THREE.Color(color).multiplyScalar(FRESH), 0.12);
    return this;
  }
  /** Puts together somewhere else, and turned, what `make` adds round the origin. */
  apart([x, y, z]: Where, { tilt = 0, lean = 0, turn = 0 }: Turned, make: () => void): this {
    this.frame = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, turn, lean, "YXZ")).setPosition(x, y, z);
    make();
    this.frame = null;
    return this;
  }
  /** Round at its corners if they are big enough to be seen, and otherwise only cut off. */
  slab(size: Where, color: Color, at: Where, how?: Turned, bevel = 0.012): this {
    const most = Math.min(bevel, ...size.map((side) => side * 0.45));
    return this.add(plain(bevel > 0.03 ? roundedBox(...size, most) : cutCorners(size, most)), color, at, how);
  }
  /** Too small for anybody to see its corners. */
  chip(size: Where, color: Color, at: Where, how?: Turned): this {
    return this.add(plain(new THREE.BoxGeometry(...size)), color, at, how);
  }
  ball(size: number | Where, color: Color, at: Where, { around = 10, ...how }: Turned & { around?: number } = {}): this {
    const [x, y, z] = typeof size === "number" ? [size, size, size] : size;
    return this.add(plain(new THREE.SphereGeometry(1, around, Math.round(around * 0.6)).scale(x, y, z)), color, at, how);
  }
  /** Something round with sharp edges, for wheels and plates. */
  disc(radius: number, height: number, color: Color, at: Where, { sides = 12, ...how }: Turned & { sides?: number } = {}): this {
    return this.add(plain(new THREE.CylinderGeometry(radius, radius, height, sides)), color, at, how);
  }
  drum(top: number, bottom: number, height: number, color: Color, at: Where, { sides = 14, ...how }: Turned & { sides?: number } = {}): this {
    return this.add(turned(top, bottom, height, sides), color, at, how);
  }
  cone(radius: number, height: number, color: Color, at: Where, { sides = 10, ...how }: Turned & { sides?: number } = {}): this {
    return this.add(plain(new THREE.ConeGeometry(radius, height, sides)), color, at, how);
  }
  string(points: readonly Where[], radius: number, color: Color, segments = 10): this {
    return this.add(cord(points, radius, segments), color, [0, 0, 0]);
  }
  /** Low, wide apart and shiny. `gap` is from one to the other. */
  eyes([x, y, z]: Where, gap: number, size: number, { isAsleep = false, color = INK as Color } = {}): this {
    for (const side of [-1, 1]) {
      const at: Where = [x + (side * gap) / 2, y, z];
      if (isAsleep) this.add(plain(new THREE.TorusGeometry(size, size * 0.3, 3, 6, Math.PI)), color, at, { lean: Math.PI });
      else this.ball([size, size * 1.18, size * 0.6], color, at, { around: 7 }).chip([size * 0.6, size * 0.6, size * 0.3], "#fff", [at[0] - size * 0.32, y + size * 0.45, z + size * 0.5]);
    }
    return this;
  }
  smile([x, y, z]: Where, size: number, color: Color = INK): this {
    return this.add(plain(new THREE.TorusGeometry(size, size * 0.24, 3, 6, Math.PI * 0.8).rotateZ(Math.PI * 1.1)), color, [x, y, z]);
  }
  /** Letters out of matchsticks. `height` is of one, and the middle of the word is at the place. */
  word(text: string, height: number, color: Color, [x, y, z]: Where): this {
    const wide = height * 0.6;
    const from = x - ((text.length - 1) * wide * 1.42) / 2;
    for (const [i, letter] of [...text].entries()) for (const line of STICKS[letter]!) for (let at = 0; at + 3 < line.length; at += 2) {
      const [ax, ay, bx, by] = line.slice(at, at + 4) as [number, number, number, number];
      const [dx, dy] = [(bx - ax) * wide, (by - ay) * height];
      this.chip([Math.hypot(dx, dy) + height * 0.15, height * 0.19, 0.008], color, [from + i * wide * 1.42 + ((ax + bx) / 2) * wide, y + ((ay + by) / 2) * height, z], { lean: Math.atan2(dy, dx) });
    }
    return this;
  }
  /** The board that it stands on, and its name on the front edge of that. */
  named(name: string, color: Color, ink: Color): this {
    const letters = Math.min(0.058, 0.6 / name.length);
    return this.slab([0.56, 0.05, 0.36], color, [0, 0.025, 0.02], {}, 0.016).slab([Math.max(0.3, name.length * letters * 0.87 + 0.05), 0.098, 0.03], color, [0, 0.049, 0.212], { tilt: -0.2 }, 0.012)
      .apart([0, 0.049, 0.212], { tilt: -0.2 }, () => this.word(name, letters, ink, [0, 0, 0.017]));
  }
  /** A duck that sits, looking along +z. `size` is about how high it is. */
  duck([x, y, z]: Where, size: number): this {
    const at = (dx: number, dy: number, dz: number): Where => [x + dx * size, y + dy * size, z + dz * size];
    return this.ball([size * 0.36, size * 0.29, size * 0.42], DUCK, at(0, 0.28, -0.06), { around: 8 })
      .cone(size * 0.14, size * 0.3, DUCK, at(0, 0.42, -0.46), { tilt: -0.9, sides: 6 })
      .ball([size * 0.33, size * 0.31, size * 0.31], DUCK, at(0, 0.71, 0.08), { around: 9 })
      .ball([size * 0.17, size * 0.06, size * 0.15], BEAK, at(0, 0.64, 0.41), { around: 7 })
      .chip([size * 0.09, size * 0.12, size * 0.05], INK, at(-0.17, 0.75, 0.32)).chip([size * 0.09, size * 0.12, size * 0.05], INK, at(0.17, 0.75, 0.32));
  }
}
function cutCorners([width, height, depth]: Where, cut: number): THREE.BufferGeometry {
  const [x, y, z] = [width / 2, height / 2, depth / 2];
  const signs = [-1, 1];
  return new ConvexGeometry(signs.flatMap((i) => signs.flatMap((j) => signs.flatMap((k) => [[x, y - cut, z - cut], [x - cut, y, z - cut], [x - cut, y - cut, z]].map(([a, b, c]) => new THREE.Vector3(i * a!, j * b!, k * c!))))));
}
/** Matchsticks from corner to corner of each line, as x and y in turn, in shares of a letter and from its middle. */
const STICKS: Readonly<Record<string, readonly (readonly number[])[]>> = {
  A: [[-0.5, -0.5, 0, 0.5, 0.5, -0.5], [-0.25, -0.12, 0.25, -0.12]],
  B: [[-0.5, -0.5, -0.5, 0.5, 0.35, 0.42, 0.35, 0.08, -0.5, 0, 0.5, -0.1, 0.5, -0.42, -0.5, -0.5]],
  C: [[0.5, 0.36, 0.1, 0.5, -0.4, 0.36, -0.5, 0, -0.4, -0.36, 0.1, -0.5, 0.5, -0.36]],
  D: [[-0.5, -0.5, -0.5, 0.5, 0.25, 0.42, 0.5, 0, 0.25, -0.42, -0.5, -0.5]],
  E: [[0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5], [-0.5, 0, 0.35, 0]],
  G: [[0.5, 0.36, 0.1, 0.5, -0.4, 0.36, -0.5, 0, -0.4, -0.36, 0.1, -0.5, 0.5, -0.4, 0.5, -0.05, 0.05, -0.05]],
  I: [[0, -0.5, 0, 0.5]],
  K: [[-0.5, -0.5, -0.5, 0.5], [0.5, 0.5, -0.45, -0.05], [-0.15, 0.1, 0.5, -0.5]],
  L: [[-0.5, 0.5, -0.5, -0.5, 0.5, -0.5]],
  M: [[-0.5, -0.5, -0.5, 0.5, 0, -0.1, 0.5, 0.5, 0.5, -0.5]],
  N: [[-0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]],
  O: [[-0.2, 0.5, 0.2, 0.5, 0.5, 0.2, 0.5, -0.2, 0.2, -0.5, -0.2, -0.5, -0.5, -0.2, -0.5, 0.2, -0.2, 0.5]],
  P: [[-0.5, -0.5, -0.5, 0.5, 0.35, 0.45, 0.5, 0.22, 0.35, 0, -0.5, -0.05]],
  Q: [[-0.2, 0.5, 0.2, 0.5, 0.5, 0.2, 0.5, -0.2, 0.2, -0.5, -0.2, -0.5, -0.5, -0.2, -0.5, 0.2, -0.2, 0.5], [0.1, -0.2, 0.5, -0.55]],
  R: [[-0.5, -0.5, -0.5, 0.5, 0.35, 0.45, 0.5, 0.22, 0.35, 0, -0.5, -0.05], [0.05, -0.05, 0.5, -0.5]],
  S: [[0.5, 0.38, 0, 0.5, -0.45, 0.3, -0.3, 0.05, 0.3, -0.05, 0.45, -0.3, 0, -0.5, -0.5, -0.38]],
  T: [[-0.5, 0.5, 0.5, 0.5], [0, 0.5, 0, -0.5]],
  U: [[-0.5, 0.5, -0.5, -0.25, -0.2, -0.5, 0.2, -0.5, 0.5, -0.25, 0.5, 0.5]],
  V: [[-0.5, 0.5, 0, -0.5, 0.5, 0.5]],
  Y: [[-0.5, 0.5, 0, 0.02, 0.5, 0.5], [0, 0.02, 0, -0.5]],
  Z: [[-0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5]],
  1: [[-0.3, 0.28, 0, 0.5, 0, -0.5]],
  8: [[0, 0.02, -0.4, 0.2, -0.3, 0.46, 0, 0.5, 0.3, 0.46, 0.4, 0.2, 0, 0.02, -0.5, -0.2, -0.4, -0.46, 0, -0.5, 0.4, -0.46, 0.5, -0.2, 0, 0.02]],
  " ": [],
};

/** Whiter than paint can be: the lamps in here are warm, and under them plain white is brown. */
const CLEAN = new THREE.Color(1, 1.14, 1.4);
const FLOOR = 0.05;

const MAKERS: Record<LoadId, (bench: Bench) => void> = {
  sushi: (bench) => {
    bench.named("KATANA", "#b77a45", "#fff3d2");
    // A wooden sword on its stand.
    for (const side of [-1, 1]) bench.slab([0.03, 0.27, 0.05], "#7a4a2a", [side * 0.13, FLOOR + 0.13, -0.09]).slab([0.03, 0.05, 0.03], "#7a4a2a", [side * 0.13, FLOOR + 0.265, -0.055]);
    const blade = new THREE.Shape().moveTo(-0.09, -0.02).quadraticCurveTo(0.12, -0.012, 0.29, 0.066).quadraticCurveTo(0.295, 0.082, 0.262, 0.1).quadraticCurveTo(0.1, 0.03, -0.09, 0.022);
    bench.apart([-0.01, FLOOR + 0.285, -0.055], {}, () => {
      bench.add(plain(new THREE.ExtrudeGeometry(blade, { depth: 0.012, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1, curveSegments: 8 })), "#e9eef0", [0, 0, 0])
        .drum(0.045, 0.045, 0.02, PAINT.yellow, [-0.095, 0.001, 0.006], { lean: Math.PI / 2 }).slab([0.17, 0.04, 0.034], "#b3392f", [-0.19, 0.006, 0.006], { lean: -0.05 }, 0.014);
      for (let i = 0; i < 4; i++) bench.chip([0.018, 0.018, 0.004], "#fff3d2", [-0.245 + i * 0.037, 0.0085 - i * 0.002, 0.024], { lean: Math.PI / 4 });
    });
    // What it has cut.
    const rice = (x: number) => bench.slab([0.15, 0.07, 0.095], CLEAN, [x, FLOOR + 0.036, 0.095], {}, 0.032);
    rice(-0.175).slab([0.17, 0.042, 0.108], "#ef7c47", [-0.175, FLOOR + 0.085, 0.095], { lean: 0.03 }, 0.02);
    for (const dx of [-0.05, -0.008, 0.034]) bench.chip([0.011, 0.044, 0.111], "#ffd2ad", [-0.175 + dx, FLOOR + 0.087, 0.095], { lean: 0.35 });
    rice(0);
    for (const [i, dx] of [-0.055, -0.02, 0.016, 0.052].entries()) bench.ball([0.026, 0.026, 0.05], i % 2 ? "#ffe0cb" : "#f0835a", [dx, FLOOR + 0.08 + i * 0.002, 0.095], { around: 8 });
    for (const lean of [0.35, 0.95]) bench.slab([0.055, 0.012, 0.03], "#e4583a", [0.092, FLOOR + 0.078 + lean * 0.018, 0.095], { lean }, 0.005);
    // One roll, clean in two.
    for (const [x, turn] of [[0.145, 0.35], [0.236, -0.3]] as const) bench.apart([x, FLOOR + 0.045, 0.1], { turn }, () => bench.disc(0.045, 0.075, "#22342a", [0, 0, 0], { tilt: Math.PI / 2, sides: 18 }).disc(0.038, 0.005, CLEAN, [0, 0, 0.038], { tilt: Math.PI / 2, sides: 16 }).disc(0.018, 0.006, "#ef7c47", [0, 0, 0.0395], { tilt: Math.PI / 2, sides: 10 }));
  },

  judge: (bench) => {
    const purple = "#4d3fd6";
    bench.named("KLEROS", purple, CLEAN);
    for (const side of [-1, 1]) {
      const x = side * 0.225;
      bench.drum(0.033, 0.037, 0.4, CLEAN, [x, FLOOR + 0.22, -0.1], { sides: 12 });
      for (const y of [0.015, 0.425]) bench.slab([0.098, 0.03, 0.098], CLEAN, [x, FLOOR + y, -0.1]);
    }
    bench.slab([0.55, 0.045, 0.11], purple, [0, FLOOR + 0.462, -0.1]);
    // What it is about.
    bench.slab([0.23, 0.22, 0.02], PAINT.yellow, [0, FLOOR + 0.315, -0.09], {}, 0.008).slab([0.19, 0.18, 0.012], "#bfe0ea", [0, FLOOR + 0.315, -0.082], {}, 0.004);
    bench.apart([0, FLOOR + 0.305, -0.074], {}, () => {
      bench.ball([0.056, 0.052, 0.014], "#c98a4b", [0, 0.01, 0], { around: 14 });
      for (const side of [-1, 1]) bench.ball([0.02, 0.044, 0.012], "#8a5630", [side * 0.056, 0.006, 0.006], { lean: side * 0.3, around: 10 }).ball(0.0075, INK, [side * 0.021, 0.02, 0.013], { around: 8 });
      bench.ball([0.028, 0.022, 0.012], "#f6e2c0", [0, -0.014, 0.011], { around: 12 }).ball([0.011, 0.008, 0.007], INK, [0, -0.006, 0.021], { around: 8 }).slab([0.09, 0.022, 0.01], PAINT.red, [0, -0.052, 0.004], {}, 0.004);
    });
    bench.slab([0.36, 0.12, 0.1], purple, [0, FLOOR + 0.06, -0.03]).slab([0.4, 0.022, 0.13], "#6d61ea", [0, FLOOR + 0.13, -0.03]);
    bench.apart([0.09, FLOOR + 0.17, -0.02], { turn: 0.35 }, () => bench.string([[-0.12, -0.012, 0], [0, 0, 0]], 0.0085, "#a9713f", 2).drum(0.028, 0.028, 0.08, "#8a5630", [0.005, 0.004, 0], { tilt: Math.PI / 2, sides: 12 }));
    for (const [x, word] of [[-0.17, "YES"], [0, "YES"], [0.17, "NO"]] as const) {
      bench.duck([x, FLOOR - 0.006, 0.125], 0.13).string([[x + 0.055, FLOOR + 0.02, 0.15], [x + 0.055, FLOOR + 0.15, 0.15]], 0.005, "#7a4a2a", 2);
      bench.slab([0.105, 0.058, 0.01], CLEAN, [x + 0.022, FLOOR + 0.17, 0.155], {}, 0.004).word(word, 0.036, word === "NO" ? "#c9302c" : "#2f7d43", [x + 0.022, FLOOR + 0.17, 0.163]);
    }
  },

  passenger: (bench) => {
    const violet = "#5a37a8";
    bench.named("PIMLICO", violet, CLEAN);
    // The pump.
    bench.slab([0.18, 0.36, 0.13], violet, [-0.17, FLOOR + 0.18, -0.03], {}, 0.045).slab([0.2, 0.04, 0.15], CLEAN, [-0.17, FLOOR + 0.02, -0.03]).ball([0.062, 0.062, 0.062], CLEAN, [-0.17, FLOOR + 0.41, -0.03], { around: 16 });
    bench.slab([0.145, 0.085, 0.012], CLEAN, [-0.17, FLOOR + 0.27, 0.036], {}, 0.005).word("PAID", 0.036, "#2f7d43", [-0.17, FLOOR + 0.27, 0.0455]);
    for (const [i, y] of [0.185, 0.15, 0.115].entries()) bench.slab([0.12 - i * 0.02, 0.012, 0.01], "#8d6fd6", [-0.17, FLOOR + y, 0.035], {}, 0.004);
    bench.string([[-0.085, FLOOR + 0.23, -0.03], [-0.02, FLOOR + 0.29, -0.03], [0.0, FLOOR + 0.14, -0.05], [-0.01, FLOOR + 0.1, 0.0], [0.012, FLOOR + 0.118, 0.05]], 0.0105, "#33303a", 14).slab([0.03, 0.05, 0.026], PAINT.yellow, [0.005, FLOOR + 0.12, 0.055], { lean: -0.9 }, 0.008);
    // A small open car, and whoever drives it.
    const red = "#d9483b";
    bench.slab([0.27, 0.075, 0.15], red, [0.14, FLOOR + 0.075, 0.05], {}, 0.034).slab([0.1, 0.05, 0.13], red, [0.225, FLOOR + 0.115, 0.05], {}, 0.024).slab([0.06, 0.05, 0.13], red, [0.035, FLOOR + 0.115, 0.05], {}, 0.022);
    for (const x of [0.06, 0.22]) for (const side of [-1, 1]) bench.disc(0.042, 0.03, "#33303a", [x, FLOOR + 0.042, 0.05 + side * 0.075], { tilt: Math.PI / 2, sides: 18 }).disc(0.021, 0.036, CLEAN, [x, FLOOR + 0.042, 0.05 + side * 0.075], { tilt: Math.PI / 2, sides: 12 });
    bench.slab([0.008, 0.06, 0.11], "#bfe3f2", [0.18, FLOOR + 0.16, 0.05], { lean: -0.25 }, 0.003).ball(0.016, "#ffe7a3", [0.275, FLOOR + 0.1, 0.1], { around: 8 });
    bench.apart([0.112, FLOOR + 0.07, 0.05], { turn: 0.75 }, () => bench.duck([0, 0, 0], 0.18));
  },

  pieces: (bench) => {
    bench.named("BLOCKSQUARE", "#2f8f7f", CLEAN);
    const teal = "#4db6a2";
    const [side, gap] = [0.125, 0.009];
    const step = side + gap;
    const back = -0.07;
    for (const [row, y] of [side / 2, side / 2 + step].entries()) for (const column of [-1, 0, 1]) {
      const isPulledOut = row === 0 && column === 1;
      const z = isPulledOut ? 0.06 : back;
      bench.slab([side, side, side * 1.45], row + column === 0 ? "#fff3dc" : "#f3e2bf", [column * step, FLOOR + y, z], {}, 0.008);
      const front = z + side * 0.725;
      if (column === 0 && row === 0) bench.slab([0.06, 0.098, 0.014], teal, [0, FLOOR + 0.052, front], {}, 0.005).ball(0.008, PAINT.yellow, [0.018, FLOOR + 0.05, front + 0.01], { around: 6 });
      else bench.chip([0.07, 0.07, 0.012], CLEAN, [column * step, FLOOR + y, front]).chip([0.053, 0.053, 0.014], "#6fb1d8", [column * step, FLOOR + y, front + 0.001]).chip([0.007, 0.056, 0.016], CLEAN, [column * step, FLOOR + y, front + 0.001]).chip([0.056, 0.007, 0.016], CLEAN, [column * step, FLOOR + y, front + 0.001]);
    }
    // The roof was sawn as well.
    for (const column of [-1, 0, 1]) {
      const points = (column === 0 ? [[-0.5, 0], [0.5, 0], [0.5, 0.86], [0, 1.2], [-0.5, 0.86]] : [[column * -0.5, 0], [column * 0.72, 0], [column * -0.5, 0.82]]).map(([x, y]) => new THREE.Vector2(x! * side, y! * side));
      bench.add(plain(new THREE.ExtrudeGeometry(new THREE.Shape(points), { depth: side * 1.55, bevelEnabled: false }).translate(0, 0, -side * 0.775)), teal, [column * step, FLOOR + step * 2, back]);
    }
    bench.slab([0.045, 0.1, 0.045], "#f3e2bf", [-0.11, FLOOR + step * 2 + 0.085, back - 0.02], {}, 0.008);
  },

  plane: (bench) => {
    const [red, blue] = ["#f0302b", "#2f55e8"];
    bench.named("AERO", blue, CLEAN);
    const y = FLOOR + 0.185;
    bench.ball([0.235, 0.098, 0.1], CLEAN, [0.02, y, 0], { around: 22 });
    // Two stripes round it, one from each.
    const wide = (x: number) => Math.sqrt(1 - ((x - 0.02) / 0.235) ** 2) + 0.03;
    for (const [x, color] of [[-0.075, red], [-0.03, blue]] as const) bench.add(plain(new THREE.CylinderGeometry(wide(x - 0.017), wide(x + 0.017), 0.034, 32, 1, true).rotateZ(Math.PI / 2).scale(1, 0.1, 0.102)), color, [x, y, 0]);
    bench.slab([0.12, 0.02, 0.56], CLEAN, [0.0, y - 0.045, 0.0], {}, 0.0095);
    for (const side of [-1, 1]) bench.slab([0.122, 0.022, 0.07], side < 0 ? red : blue, [0, y - 0.045, side * 0.225], {}, 0.009);
    bench.slab([0.075, 0.12, 0.018], red, [0.225, y + 0.085, 0], { lean: -0.25 }, 0.008).slab([0.065, 0.016, 0.2], CLEAN, [0.225, y + 0.03, 0], {}, 0.007);
    // Its nose.
    bench.ball([0.03, 0.03, 0.03], PAINT.yellow, [-0.222, y, 0], { around: 12 });
    for (const lean of [0.5, 0.5 + Math.PI]) bench.apart([-0.228, y, 0], { tilt: lean }, () => bench.slab([0.012, 0.115, 0.034], "#c98d4e", [0, 0.066, 0], {}, 0.005));
    for (const side of [-1, 1]) bench.disc(0.033, 0.022, "#33303a", [-0.06, FLOOR + 0.033, side * 0.062], { tilt: Math.PI / 2, sides: 16 }).string([[-0.03, y - 0.08, side * 0.03], [-0.06, FLOOR + 0.033, side * 0.056]], 0.007, "#8a94a0", 2);
    bench.disc(0.016, 0.018, "#33303a", [0.2, FLOOR + 0.05, 0], { tilt: Math.PI / 2, sides: 10 }).string([[0.19, y - 0.06, 0], [0.2, FLOOR + 0.05, 0]], 0.006, "#8a94a0", 2);
    // Two seats, and two pilots.
    for (const [x, cap] of [[0.012, red], [0.125, blue]] as const) {
      bench.disc(0.05, 0.012, "#33303a", [x, y + 0.088, 0], { sides: 16 });
      bench.apart([x, y + 0.02, 0], { turn: -0.7 }, () => bench.duck([0, 0, 0], 0.165).ball([0.058, 0.042, 0.056], cap, [0, 0.137, 0.008], { around: 12 }));
    }
  },

  owl: (bench) => {
    const [navy, wing] = ["#22305f", "#31427c"];
    bench.named("GNOSIS", "#fbf6ea", navy);
    // Round, with two corners for ears.
    bench.ball([0.185, 0.2, 0.15], navy, [0, FLOOR + 0.2, -0.02], { around: 22 });
    const front = (x: number, y: number) => -0.02 + 0.15 * Math.sqrt(Math.max(0, 1 - (x / 0.185) ** 2 - ((y - 0.2) / 0.2) ** 2));
    for (const side of [-1, 1]) {
      bench.cone(0.055, 0.11, navy, [side * 0.118, FLOOR + 0.365, -0.02], { lean: -side * 0.55, sides: 10 }).ball([0.035, 0.12, 0.085], wing, [side * 0.178, FLOOR + 0.17, -0.01], { lean: side * 0.22, around: 14 });
      // One brow, and half a round eye under it.
      const half = (r: number) => plain(new THREE.ExtrudeGeometry(new THREE.Shape().absarc(0, 0, r, Math.PI, Math.PI * 2, false) as THREE.Shape, { depth: 0.012, bevelEnabled: false, curveSegments: 14 }));
      bench.apart([side * 0.074, FLOOR + 0.285, front(0.08, 0.285) - 0.012], { turn: side * 0.42, tilt: -0.22, lean: side * 0.24 }, () => {
        bench.add(half(0.066), CLEAN, [0, 0, 0]).add(half(0.042), "#111a38", [0, 0, 0.005]).slab([0.17, 0.022, 0.026], CLEAN, [0.004 * side, 0.01, 0.008], {}, 0.011).ball([0.0085, 0.0085, 0.005], CLEAN, [-0.014, -0.011, 0.0175], { around: 8 });
      });
      for (const toe of [-0.022, 0, 0.022]) bench.ball([0.012, 0.014, 0.026], CLEAN, [side * 0.055 + toe, FLOOR + 0.012, 0.105], { around: 7 });
    }
    bench.cone(0.019, 0.045, CLEAN, [0, FLOOR + 0.225, front(0, 0.225) + 0.012], { tilt: Math.PI - 0.35, sides: 10 });
  },

  curtain: (bench) => {
    const [black, lime] = ["#2b2b2d", "#c5ff4a"];
    bench.named("ZKPASS", black, lime);
    // Open, and leaning back a little.
    bench.apart([0, FLOOR, -0.05], { tilt: -0.16 }, () => {
      const [wide, high] = [0.26, 0.37];
      const page = (side: number, draw: (x: number) => void) => {
        for (const [grow, color, z] of [[0, black, 0], [-0.014, lime, 0.006], [-0.022, "#fff3dd", 0.014]] as const) bench.slab([wide + grow, high + grow, 0.014], color, [side * (wide / 2 + 0.002), high / 2 + 0.004, z], {}, 0.005);
        draw(side * (wide / 2 + 0.002));
      };
      const tape = (x: number, y: number, long: number, lean = 0) => bench.slab([long, 0.032, 0.005], "#d9b46a", [x, y, 0.036], { lean }, 0.002);
      const typed = (x: number, y: number, long: number) => bench.chip([long, 0.012, 0.004], "#8d8a86", [x, y, 0.0225]);
      page(-1, (x) => {
        // A photograph, and what is written under it: all of it under sticky tape.
        bench.slab([0.15, 0.17, 0.006], "#b9d8e0", [x, 0.25, 0.022], {}, 0.002).ball([0.032, 0.037, 0.006], "#7c7a80", [x, 0.268, 0.026], { around: 14 }).ball([0.058, 0.04, 0.006], "#7c7a80", [x, 0.197, 0.026], { around: 14 });
        for (const lean of [0.62, -0.62]) tape(x, 0.25, 0.2, lean);
        for (const y of [0.125, 0.075]) typed(x, y, 0.17), tape(x, y, 0.2, y > 0.1 ? 0.04 : -0.05);
      });
      page(1, (x) => {
        for (const y of [0.33, 0.285, 0.085, 0.04]) typed(x, y, 0.17), tape(x, y, 0.2, y > 0.3 || y < 0.05 ? -0.03 : 0.04);
        bench.word("OVER 18", 0.034, INK, [x, 0.225, 0.024]).slab([0.13, 0.062, 0.005], lime, [x, 0.15, 0.0225], {}, 0.002).word("YES", 0.044, INK, [x, 0.15, 0.028]);
      });
    });
  },
};

/** One mesh, all of it. */
async function meshOf(bench: Bench): Promise<THREE.Mesh> {
  const group = await bench.workbench.glue();
  const [mesh] = group.children as THREE.Mesh[];
  return mesh!;
}
export function makeLoad(id: LoadId): Promise<THREE.Mesh> {
  const bench = new Bench(id, id === "owl" ? "knit" : "paint");
  MAKERS[id](bench);
  return meshOf(bench);
}

/** From the middle of one wagon to the middle of the next, and to that of the first from the engine's. */
export const PITCH = 1.5;
/** From the rails to where a load stands. */
export const DECK = 0.225;
const RAILS = 0.32;
/** Its wheels stand on y = 0. White, so that each can be dipped in another colour. */
export function makeWagon(): Promise<THREE.Mesh> {
  const bench = new Bench("goods-wagon").slab([0.44, 0.055, 0.68], "#fff", [0, 0.155, 0], {}, 0.02).disc(0.2, 0.034, "#f7e6bd", [0, 0.206, 0], { sides: 13 });
  for (const z of [-0.2, 0.2]) {
    for (const side of [-1, 1]) bench.disc(0.082, 0.04, "#5b4636", [side * (RAILS / 2 + 0.012), 0.082, z], { lean: Math.PI / 2, sides: 10 }).disc(0.03, 0.05, "#fff", [side * (RAILS / 2 + 0.014), 0.082, z], { lean: Math.PI / 2, sides: 5 });
  }
  for (const end of [-1, 1]) bench.chip([0.045, 0.045, 0.045], "#5b4636", [0, 0.155, end * 0.35]);
  // The string to whatever is in front.
  const front = PITCH - 0.352;
  bench.string([[0, 0.155, 0.352], [0, 0.1, 0.352 + (front - 0.352) * 0.3], [0, 0.085, (front + 0.352) / 2], [0, 0.1, front - (front - 0.352) * 0.3], [0, 0.155, front]], 0.011, "#e9d3a4", 4);
  return meshOf(bench);
}
/** A kettle. The driver stands at `DRIVER`. */
export function makeEngine(): Promise<THREE.Mesh> {
  const red = "#d5402f";
  const bench = new Bench("kettle-engine").slab([0.44, 0.06, 0.8], PAINT.navy, [0, 0.165, -0.05], {}, 0.02);
  for (const [z, r] of [[0.2, 0.115], [-0.06, 0.115], [-0.32, 0.085]] as const) for (const side of [-1, 1]) bench.disc(r, 0.045, PAINT.yellow, [side * 0.185, r, z], { lean: Math.PI / 2, sides: 12 }).disc(r * 0.4, 0.06, red, [side * 0.185, r, z], { lean: Math.PI / 2, sides: 8 });
  bench.ball([0.2, 0.185, 0.205], red, [0, 0.355, 0.1], { around: 15 }).disc(0.18, 0.05, "#8c2a20", [0, 0.215, 0.1], { sides: 16 }).disc(0.115, 0.03, "#f7e6bd", [0, 0.525, 0.1], { sides: 14 }).ball(0.036, PAINT.yellow, [0, 0.565, 0.1], { around: 9 });
  for (const x of [-0.13, -0.045, 0.045, 0.13]) bench.ball([0.022, 0.022, 0.012], "#fff", [x, 0.37 + (Math.abs(x) < 0.1 ? 0.018 : 0), 0.1 + Math.sqrt(1 - (x / 0.2) ** 2) * 0.2], { turn: x * 6, around: 7 });
  // The spout, and what comes out of it: cotton wool on a wire.
  bench.string([[0, 0.31, 0.26], [0, 0.36, 0.37], [0, 0.47, 0.41], [0, 0.55, 0.47]], 0.036, red, 7).disc(0.048, 0.03, PAINT.yellow, [0, 0.555, 0.472], { tilt: 0.6, sides: 12 });
  bench.string([[0, 0.56, 0.47], [0.02, 0.66, 0.45], [0.03, 0.78, 0.36]], 0.005, "#5b4636", 6);
  for (const [i, [x, y, z, r]] of ([[0.02, 0.68, 0.45, 0.05], [0.035, 0.76, 0.41, 0.07], [-0.02, 0.83, 0.33, 0.085]] as const).entries()) bench.add(crumb(r, i), "#fffdf6", [x, y, z]);
  bench.add(plain(new THREE.TorusGeometry(0.17, 0.02, 5, 12, Math.PI).rotateY(Math.PI / 2)), "#3b2a20", [0, 0.5, 0.1]);
  // A lemon for a lamp. There was one left.
  bench.ball([0.062, 0.05, 0.05], "#ffd93b", [0, 0.25, 0.35], { around: 12 }).ball(0.017, "#ffd93b", [0.064, 0.25, 0.35], { around: 6 }).slab([0.34, 0.06, 0.035], red, [0, 0.165, 0.365], {}, 0.016);
  for (const side of [-1, 1]) bench.slab([0.03, 0.13, 0.26], PAINT.teal, [side * 0.2, 0.25, -0.31], {}, 0.012);
  return meshOf(bench.slab([0.41, 0.13, 0.03], PAINT.teal, [0, 0.25, -0.44], {}, 0.012));
}
export const DRIVER: Where = [0, 0.19, -0.29];
/** A goose who takes it very seriously. Its eyes are at `GOOSE_EYES`. */
export function makeDriver(): Promise<THREE.Mesh> {
  return meshOf(new Bench("goose").ball([0.115, 0.125, 0.125], WHITE, [0, 0.12, 0], { around: 11 }).string([[0, 0.17, 0.05], [0, 0.29, 0.085], [0, 0.4, 0.06], [0, 0.5, 0.07]], 0.036, WHITE, 6)
    .ball([0.074, 0.068, 0.082], WHITE, [0, GOOSE_EYES, 0.075], { around: 12 }).ball([0.036, 0.022, 0.06], BEAK, [0, GOOSE_EYES - 0.024, 0.165], { around: 10 })
    .eyes([0, GOOSE_EYES + 0.004, 0.142], 0.082, 0.0135)
    // Eyebrows, and a cap for a bigger goose.
    .chip([0.034, 0.009, 0.01], INK, [-0.042, GOOSE_EYES + 0.03, 0.146], { lean: -0.35 }).chip([0.034, 0.009, 0.01], INK, [0.042, GOOSE_EYES + 0.03, 0.146], { lean: 0.35 })
    .drum(0.092, 0.076, 0.06, PAINT.navy, [0, GOOSE_EYES + 0.075, 0.062], { tilt: -0.08, sides: 16 }).slab([0.12, 0.014, 0.075], "#1c2c4d", [0, GOOSE_EYES + 0.048, 0.142], { tilt: 0.16 }, 0.006).ball(0.017, PAINT.yellow, [0, GOOSE_EYES + 0.078, 0.142], { around: 8 })
    .add(plain(new THREE.TorusGeometry(0.047, 0.02, 5, 10).rotateX(Math.PI / 2)), PAINT.red, [0, 0.31, 0.078]).slab([0.036, 0.12, 0.018], PAINT.red, [0.045, 0.255, 0.118], { lean: 0.2, tilt: 0.2 }, 0.007));
}
export const GOOSE_EYES = 0.55;

/** Where a wheel stands: on blocks and books, so that whoever passes looks them in the face. */
export const TRACK_TOP = 0.6;
const PIERS = 2;
/** Rails from z = 0 to `-length`, on whatever was in the box. */
export function makeTrack(length: number): Promise<THREE.Mesh> {
  const bench = new Bench("other-line");
  const colors = [PAINT.red, PAINT.yellow, PAINT.blue, PAINT.green, PAINT.cream, PAINT.orange, PAINT.pink, PAINT.teal];
  // Short enough to follow a bend.
  for (let z = 0.7; z < length; z += 1.4) for (const side of [-1, 1]) bench.chip([0.034, 0.036, 1.402], "#d9a566", [side * (RAILS / 2), TRACK_TOP - 0.018, -z]);
  for (let z = 0.6; z < length; z += 1.2) bench.chip([0.5, 0.03, 0.12], "#a9713f", [0, TRACK_TOP - 0.05, -z], { turn: Math.sin(z * 5) * 0.06 });
  for (let i = 0; i * PIERS + 0.25 < length; i++) {
    const heights = i % 3 ? [0.2, 0.17, 0.165] : [0.3, 0.05, 0.185];
    let y = 0;
    for (const [j, height] of heights.entries()) bench.chip([0.28 + ((i + j) % 3) * 0.05, height, 0.2 + ((i * 2 + j) % 3) * 0.04], colors[(i * 3 + j * 2) % colors.length]!, [Math.sin(i * 7 + j) * 0.015, (y += height) - height / 2, -i * PIERS - 0.25], { turn: Math.sin(i * 3 + j * 5) * 0.16 });
  }
  for (const z of [0.06, length - 0.06]) bench.slab([0.4, 0.2, 0.1], PAINT.red, [0, TRACK_TOP + 0.09, -z]);
  return meshOf(bench);
}
