import * as THREE from "three";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import { roundedBox } from "../world/toys.ts";
import { cord, crumb, PAINT, plain, put, turned, Workbench } from "../world/workshop.ts";
import type { LoadId } from "./other-train-loads.ts";

// Heads are too big and eyes sit low and far apart, which is what makes a thing look small and new. Each
// load has one joke, and it is in its outline. Whatever moves as one is one mesh, so letters are little
// sticks and not pictures. Measured in metres. A load stands on y = 0 and faces +z.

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
const FRESH = 1.35;

/** Puts down pieces in paint, or in one other stuff, so that it stays one mesh. */
class Bench {
  readonly workbench: Workbench;
  private readonly stuff: "paint" | "knit";
  constructor(seed: string, stuff: "paint" | "knit" = "paint") {
    this.workbench = new Workbench(seed);
    this.stuff = stuff;
  }
  add(geometry: THREE.BufferGeometry, color: Color, [x, y, z]: Where, how: Turned = {}): this {
    this.workbench.add(this.stuff, put(geometry, x, y, z, how), new THREE.Color(color).multiplyScalar(FRESH), 0.12);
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
    for (const [i, letter] of [...text].entries()) {
      for (const [ax, ay, bx, by] of STICKS[letter]!) {
        const [dx, dy] = [(bx - ax) * wide, (by - ay) * height];
        this.chip([Math.hypot(dx, dy) + height * 0.15, height * 0.19, 0.008], color, [from + i * wide * 1.42 + ((ax + bx) / 2) * wide, y + ((ay + by) / 2) * height, z], { lean: Math.atan2(dy, dx) });
      }
    }
    return this;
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
/** Matchsticks from corner to corner, in shares of a letter, from its middle. */
const STICKS: Record<string, readonly (readonly [number, number, number, number])[]> = {
  P: [[-0.5, -0.5, -0.5, 0.5], [-0.5, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0], [0.5, 0, -0.5, 0]],
  A: [[-0.5, -0.5, 0, 0.5], [0, 0.5, 0.5, -0.5], [-0.25, -0.12, 0.25, -0.12]],
  I: [[0, -0.5, 0, 0.5]],
  D: [[-0.5, -0.5, -0.5, 0.5], [-0.5, 0.5, 0.25, 0.42], [0.25, 0.42, 0.5, 0], [0.5, 0, 0.25, -0.42], [0.25, -0.42, -0.5, -0.5]],
  7: [[-0.5, 0.5, 0.5, 0.5], [0.5, 0.5, -0.1, -0.5]],
  0: [[-0.5, -0.4, -0.5, 0.4], [-0.5, 0.45, 0.5, 0.45], [0.5, 0.4, 0.5, -0.4], [0.5, -0.45, -0.5, -0.45]],
  "?": [[-0.45, 0.35, 0, 0.5], [0, 0.5, 0.45, 0.25], [0.45, 0.25, 0, -0.08], [0, -0.08, 0, -0.16], [0, -0.44, 0, -0.5]],
};

const SUSHI_AT = { left: [-0.18, 0, 0.1], prawn: [0, 0, 0.13], right: [0.18, 0, 0.1], up: [-0.1, 0.15, -0.09], beside: [0.1, 0.15, -0.09] } as const satisfies Record<string, Where>;

const MAKERS: Record<LoadId, (bench: Bench) => void> = {
  sushi: (bench) => {
    bench.slab([0.5, 0.15, 0.17], "#b77a45", [0, 0.075, -0.1]);
    const plates: Record<keyof typeof SUSHI_AT, Color> = { left: PAINT.blue, prawn: PAINT.yellow, right: PAINT.green, up: PAINT.pink, beside: PAINT.teal };
    const rice = ([x, y, z]: Where, isAsleep = false) => bench.slab([0.135, 0.085, 0.09], WHITE, [x, y + 0.06, z], {}, 0.034).eyes([x, y + 0.058, z + 0.046], 0.066, 0.0105, { isAsleep }).smile([x, y + 0.046, z + 0.046], 0.012);
    for (const [id, [x, y, z]] of Object.entries(SUSHI_AT)) bench.disc(0.088, 0.016, plates[id as keyof typeof SUSHI_AT], [x, y + 0.008, z], { sides: 14 });
    const fish = ([x, y, z]: Where, color: Color, fat: Color) => {
      bench.slab([0.165, 0.045, 0.108], color, [x, y + 0.118, z], { lean: 0.05 }, 0.02);
      for (const dx of [-0.05, -0.008, 0.034]) bench.chip([0.011, 0.048, 0.112], fat, [x + dx, y + 0.119, z], { lean: 0.35 });
    };
    rice(SUSHI_AT.left);
    fish(SUSHI_AT.left, "#ee7a45", "#ffd2ad");
    rice(SUSHI_AT.right);
    // Egg, with a belt on.
    bench.slab([0.15, 0.052, 0.1], "#f3c43c", [0.18, 0.123, 0.1], {}, 0.014).slab([0.034, 0.125, 0.112], "#203026", [0.226, 0.082, 0.1], {}, 0.008);
    rice(SUSHI_AT.beside);
    fish(SUSHI_AT.beside, "#c9383a", "#e8837d");
    // The roll has its face on the side, and hair.
    const [x, y, z] = SUSHI_AT.up;
    bench.drum(0.069, 0.069, 0.115, "#22342a", [x, y + 0.076, z], { sides: 14 }).disc(0.058, 0.012, WHITE, [x, y + 0.136, z], { sides: 14 }).disc(0.026, 0.014, PAINT.orange, [x - 0.014, y + 0.14, z], { sides: 8 }).disc(0.02, 0.014, PAINT.green, [x + 0.024, y + 0.14, z + 0.008], { sides: 8 })
      .ball([0.03, 0.03, 0.012], WHITE, [x - 0.028, y + 0.08, z + 0.062], { around: 8 }).ball([0.03, 0.03, 0.012], WHITE, [x + 0.028, y + 0.08, z + 0.062], { around: 8 }).eyes([x + 0.004, y + 0.078, z + 0.073], 0.052, 0.0115);
    // The prawn, asleep, and tucked in up to its chin.
    const [px, py, pz] = SUSHI_AT.prawn;
    rice(SUSHI_AT.prawn, true);
    for (const [i, dx] of [-0.052, -0.018, 0.017, 0.052].entries()) bench.ball([0.026, 0.026 + i * 0.002, 0.052], i % 2 ? "#ffd9c0" : "#f28b62", [px + dx, py + 0.118 + i * 0.004, pz], { around: 7 });
    for (const lean of [-0.5, 0.1]) bench.chip([0.06, 0.014, 0.034], "#ef6b47", [px + 0.094, py + 0.14 + lean * 0.02, pz], { lean: 0.7 + lean });
    for (const [row, tilt] of [0.35, 1.25].entries()) for (let i = 0; i < 6; i++) bench.chip([0.029, 0.008, 0.044], (i + row) % 2 ? "#fff" : "#d9483b", [px - 0.073 + i * 0.029, py + (row ? 0.022 : 0.045), pz + (row ? 0.082 : 0.066)], { tilt });
  },

  judge: (bench) => {
    // A chair for somebody much bigger.
    bench.slab([0.25, 0.44, 0.045], "#8f2f2a", [0, 0.31, -0.13]).slab([0.29, 0.05, 0.06], PAINT.yellow, [0, 0.53, -0.13], {}, 0.02).slab([0.25, 0.07, 0.22], "#b43c33", [0, 0.125, -0.03], {}, 0.024);
    for (const side of [-1, 1]) {
      bench.slab([0.045, 0.045, 0.23], PAINT.yellow, [side * 0.15, 0.24, -0.04], {}, 0.018).ball(0.032, PAINT.yellow, [side * 0.145, 0.56, -0.13], { around: 7 });
      for (const z of [-0.12, 0.06]) bench.chip([0.034, 0.1, 0.034], "#7a4a2a", [side * 0.11, 0.05, z]);
    }
    const fur = "#8d99a3";
    bench.ball([0.092, 0.1, 0.085], "#2c2a33", [0, 0.24, -0.02], { around: 9 }).ball([0.128, 0.11, 0.1], fur, [0, 0.385, 0], { around: 12 });
    // White at the collar, as a judge has, and a paw with a hammer in it.
    bench.chip([0.034, 0.06, 0.012], "#fff", [-0.017, 0.262, 0.066], { lean: -0.2 }).chip([0.034, 0.06, 0.012], "#fff", [0.022, 0.262, 0.066], { lean: 0.2 });
    bench.ball(0.034, fur, [0.105, 0.265, 0.055], { around: 7 }).string([[0.105, 0.225, 0.075], [0.115, 0.33, 0.085]], 0.009, "#a9713f", 3).disc(0.03, 0.08, "#a9713f", [0.118, 0.345, 0.086], { lean: Math.PI / 2, sides: 8 }).ball(0.034, fur, [-0.09, 0.222, 0.065], { around: 8 });
    for (const side of [-1, 1]) {
      bench.cone(0.042, 0.085, fur, [side * 0.082, 0.492, 0.01], { sides: 4, lean: -side * 0.3 });
      // Curls, three to a side.
      for (const [i, y] of [0.44, 0.385, 0.33].entries()) bench.disc(0.033, 0.055, "#fffdf5", [side * (0.122 + i * 0.006), y, 0.018], { tilt: Math.PI / 2, sides: 9 });
    }
    bench.ball([0.105, 0.045, 0.09], "#fffdf5", [0, 0.475, -0.012], { around: 10 });
    bench.eyes([0, 0.392, 0.094], 0.108, 0.0155);
    // The nose: a cup of brown paper on a string, with a tongue.
    bench.add(plain(new THREE.CylinderGeometry(0.036, 0.052, 0.062, 11)), "#c98d4e", [0, 0.352, 0.118], { tilt: Math.PI / 2 - 0.1 }).ball([0.024, 0.018, 0.014], INK, [0, 0.368, 0.152], { around: 8 }).chip([0.026, 0.044, 0.008], "#e4606a", [0.008, 0.318, 0.15], { tilt: -0.2 });
    // The jury.
    bench.slab([0.4, 0.05, 0.075], "#b77a45", [0.03, 0.025, 0.17]);
    for (const [i, x] of [-0.1, 0.03, 0.16].entries()) bench.duck([x, 0.04, 0.17], 0.13 + (i === 1 ? 0.016 : 0));
    // Something with ears. It might be anything.
    bench.chip([0.15, 0.18, 0.02], PAINT.blue, [-0.185, 0.31, 0.035], { turn: 0.25, tilt: -0.08 }).chip([0.12, 0.15, 0.02], "#fdf3d7", [-0.183, 0.31, 0.041], { turn: 0.25, tilt: -0.08 }).string([[-0.2, 0.0, 0.0], [-0.19, 0.24, 0.02]], 0.01, "#7a4a2a", 3);
    bench.ball([0.036, 0.032, 0.008], "#5b4636", [-0.18, 0.295, 0.054], { turn: 0.25, around: 10 });
    for (const side of [-1, 1]) bench.ball([0.013, 0.032, 0.007], "#5b4636", [-0.18 + side * 0.022, 0.338, 0.05 - side * 0.006], { lean: -side * 0.35, turn: 0.25, around: 8 });
  },

  passenger: (bench) => {
    const plush = "#b8323f";
    const dark = "#93242f";
    bench.slab([0.4, 0.13, 0.28], plush, [0, 0.115, -0.03], {}, 0.04).slab([0.38, 0.36, 0.09], plush, [0, 0.31, -0.15], { tilt: -0.12 }, 0.045);
    for (const side of [-1, 1]) {
      bench.slab([0.1, 0.21, 0.29], dark, [side * 0.2, 0.17, -0.02], {}, 0.045).slab([0.06, 0.18, 0.12], dark, [side * 0.185, 0.38, -0.1], { turn: -side * 0.25 }, 0.028).ball(0.028, PAINT.yellow, [side * 0.2, 0.19, 0.126], { around: 8 });
      for (const z of [-0.12, 0.08]) bench.ball(0.026, "#6b3d22", [side * 0.15, 0.026, z], { around: 6 });
    }
    // Buttons in the back of it, as in a good chair.
    for (const x of [-0.09, 0.09]) bench.ball(0.013, PAINT.yellow, [x, 0.42, -0.112], { around: 6 });
    bench.ball([0.135, 0.12, 0.13], DUCK, [0, 0.25, -0.02], { tilt: -0.3, around: 12 }).ball([0.118, 0.11, 0.105], DUCK, [0, 0.425, -0.005], { around: 13 });
    for (const side of [-1, 1]) bench.ball([0.032, 0.075, 0.085], "#e9ad1f", [side * 0.135, 0.265, 0], { lean: side * 0.45, tilt: 0.3, around: 9 });
    for (const [x, lean] of [[-0.01, 0.4], [0.012, -0.1], [0.03, -0.6]] as const) bench.ball([0.009, 0.03, 0.009], DUCK, [x, 0.542, -0.01], { lean, around: 6 });
    // It has never looked at a timetable.
    for (const side of [-1, 1]) bench.ball([0.021, 0.013, 0.012], INK, [side * 0.055, 0.432, 0.097], { around: 8 }).chip([0.056, 0.022, 0.022], "#e2a51c", [side * 0.055, 0.447, 0.092], { lean: side * 0.06 });
    bench.ball([0.062, 0.02, 0.055], BEAK, [0, 0.392, 0.115], { around: 12 });
    bench.slab([0.21, 0.105, 0.01], "#fff3cf", [0.055, 0.345, 0.158], { lean: -0.1 }, 0.004).word("PAID", 0.052, "#c9302c", [0.055, 0.345, 0.166]);
    // Feet up.
    bench.slab([0.22, 0.08, 0.13], PAINT.teal, [0, 0.092, 0.2], {}, 0.034);
    for (const side of [-1, 1]) bench.chip([0.022, 0.06, 0.022], "#6b3d22", [side * 0.075, 0.03, 0.2]);
    for (const side of [-1, 1]) {
      bench.string([[side * 0.05, 0.175, 0.08], [side * 0.055, 0.15, 0.17]], 0.013, BEAK, 3);
      for (const toe of [-0.45, 0, 0.45]) bench.ball([0.013, 0.043, 0.012], BEAK, [side * 0.056 - toe * 0.045, 0.157 - Math.abs(toe) * 0.01, 0.196], { lean: toe, tilt: -0.15, around: 6 });
    }
  },

  pieces: (bench) => {
    const walls = [PAINT.cream, "#f0cf8a", PAINT.cream];
    const [side, gap] = [0.128, 0.0085];
    const step = side + gap;
    for (const [row, y] of [side / 2, side / 2 + step].entries()) {
      for (const column of [-1, 0, 1]) {
        // The mouse's is the one that has been pulled out.
        const isHis = row === 0 && column === 1;
        const z = isHis ? 0.135 : 0;
        bench.slab([side, side, side * 1.5], isHis ? "#ffdf7e" : walls[(column + 1 + row) % 3]!, [column * step, y, z], {}, 0.008);
        const front = z + side * 0.75;
        if (column === 0 && row === 0) bench.slab([0.062, 0.1, 0.014], PAINT.red, [0, 0.054, front], {}, 0.005).ball(0.008, PAINT.yellow, [0.018, 0.05, front + 0.01], { around: 6 });
        else if (!isHis) bench.chip([0.07, 0.07, 0.012], "#fff", [column * step, y, front]).chip([0.053, 0.053, 0.014], "#6fb1d8", [column * step, y, front + 0.001]).chip([0.007, 0.056, 0.016], "#fff", [column * step, y, front + 0.001]).chip([0.056, 0.007, 0.016], "#fff", [column * step, y, front + 0.001]);
      }
    }
    // The roof was sawn as well.
    const top = step * 2;
    for (const column of [-1, 0, 1]) {
      const shape = column === 0 ? [[-0.5, 0], [0.5, 0], [0.5, 0.98], [0, 1.3], [-0.5, 0.98]] : [[column * -0.5, 0], [column * 0.72, 0], [column * -0.5, 0.88]];
      const points = shape.map(([x, y]) => new THREE.Vector2(x! * side, y! * side));
      bench.add(plain(new THREE.ExtrudeGeometry(new THREE.Shape(points), { depth: side * 1.6, bevelEnabled: false }).translate(0, 0, -side * 0.8)), column === 0 ? "#c4473a" : "#d9594a", [column * step, top, 0]);
    }
    bench.ball([0.025, 0.025, 0.008], "#fff", [0, top + 0.066, side * 0.8], { around: 10 }).slab([0.05, 0.1, 0.05], "#a9584a", [-0.115, top + 0.095, -0.03], {}, 0.008);
    // One rubber band round all of it, a bit too tight.
    const [x, z, y] = [step * 1.5 + 0.002, side * 0.75 + 0.008, step + 0.032];
    bench.string([[-x, y, z - 0.02], [-x + 0.03, y + 0.004, z], [0, y - 0.004, z + 0.003], [x - 0.03, y + 0.003, z], [x, y, z - 0.02], [x, y - 0.006, 0], [x - 0.01, y, -z], [-x + 0.01, y, -z], [-x, y - 0.006, 0], [-x, y, z - 0.021]], 0.0075, "#d8343a", 24);
    // He lives here.
    const [mx, my, mz] = [step, side, 0.17];
    bench.ball([0.04, 0.05, 0.036], "#a49a94", [mx, my + 0.045, mz], { around: 10 }).ball([0.05, 0.044, 0.045], "#a49a94", [mx, my + 0.118, mz + 0.006], { around: 10 }).ball([0.012, 0.01, 0.01], "#e98d92", [mx, my + 0.112, mz + 0.052], { around: 6 }).eyes([mx, my + 0.124, mz + 0.045], 0.044, 0.0085);
    for (const ear of [-1, 1]) bench.ball([0.034, 0.034, 0.01], "#a49a94", [mx + ear * 0.045, my + 0.165, mz - 0.002], { around: 8 }).ball([0.023, 0.023, 0.01], "#f1b3b1", [mx + ear * 0.045, my + 0.165, mz + 0.004], { around: 8 });
    bench.string([[mx + 0.045, my + 0.05, mz + 0.02], [mx + 0.058, my + 0.24, mz + 0.02]], 0.005, "#7a4a2a", 2).add(plain(new THREE.ExtrudeGeometry(new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(0.085, 0.03), new THREE.Vector2(0, 0.06)]), { depth: 0.006, bevelEnabled: false })), PAINT.green, [mx + 0.058, my + 0.182, mz + 0.018]);
    bench.slab([0.1, 0.008, 0.055], "#7fa65a", [mx, 0.004, 0.265], {}, 0.003);
  },

  tortoise: (bench) => {
    const skin = "#9cc06a";
    const shell = "#4f8a57";
    bench.ball([0.185, 0.145, 0.17], shell, [0.02, 0.19, -0.05], { around: 13 }).disc(0.188, 0.04, "#d9b45c", [0.02, 0.165, -0.05], { sides: 16 });
    for (const [angle, up] of [[-1.05, 0.6], [-0.35, 0.72], [0.35, 0.72], [1.05, 0.6], [0, 0.32], [0.75, 0.25]] as const) {
      const [c, s] = [Math.cos(up), Math.sin(up)];
      bench.ball([0.045, 0.045, 0.016], "#77ad63", [0.02 + Math.sin(angle) * c * 0.178, 0.19 + s * 0.14, -0.05 + Math.cos(angle) * c * 0.163], { tilt: -up, turn: angle, around: 5 });
    }
    // Most of him is head.
    bench.string([[-0.05, 0.2, 0.07], [-0.09, 0.25, 0.13], [-0.1, 0.31, 0.13]], 0.042, skin, 4).ball([0.115, 0.1, 0.1], skin, [-0.1, 0.355, 0.12], { around: 14 }).eyes([-0.1, 0.348, 0.212], 0.112, 0.0165).smile([-0.1, 0.322, 0.212], 0.026);
    for (const side of [-1, 1]) bench.ball([0.02, 0.014, 0.008], "#e8a08d", [-0.1 + side * 0.074, 0.322, 0.192], { around: 8 });
    bench.cone(0.056, 0.125, "#d6627c", [-0.085, 0.49, 0.105], { lean: -0.16, sides: 12 }).ball(0.021, "#d8d2c4", [-0.075, 0.553, 0.105], { around: 7 });
    for (const [y, r] of [[0.462, 0.048], [0.5, 0.031]] as const) bench.add(plain(new THREE.TorusGeometry(r, 0.0065, 3, 9).rotateX(Math.PI / 2)), "#f1e6c8", [-0.1 + (y - 0.4) * 0.16, y, 0.105], { lean: -0.16 });
    // New wheels, on the old feet.
    for (const [x, z] of [[-0.12, 0.1], [0.14, 0.1], [-0.12, -0.18], [0.14, -0.18]] as const) {
      bench.disc(0.042, 0.09, skin, [x, 0.115, z], { sides: 9 }).slab([0.09, 0.034, 0.13], PAINT.red, [x, 0.072, z + 0.012], {}, 0.014);
      for (const wheel of [-0.036, 0.042]) for (const side of [-1, 1]) bench.disc(0.029, 0.024, PAINT.yellow, [x + side * 0.032, 0.029, z + 0.01 + wheel], { lean: Math.PI / 2, sides: 8 });
    }
    // Cake, for when he gets there.
    const slice = new THREE.Shape([new THREE.Vector2(-0.055, -0.05), new THREE.Vector2(0.055, -0.05), new THREE.Vector2(0, 0.07)]);
    const layer = (height: number) => plain(new THREE.ExtrudeGeometry(slice, { depth: height, bevelEnabled: false }).rotateX(-Math.PI / 2));
    bench.disc(0.09, 0.012, "#fff", [0.06, 0.335, -0.06], { sides: 12 }).add(layer(0.03), "#e8b765", [0.06, 0.342, -0.06], { turn: 2.6 }).add(layer(0.014), "#fff8ea", [0.06, 0.372, -0.06], { turn: 2.6 }).add(layer(0.026), "#e8b765", [0.06, 0.386, -0.06], { turn: 2.6 }).add(layer(0.018), "#f2a3b4", [0.06, 0.412, -0.06], { turn: 2.6 }).ball(0.022, PAINT.red, [0.06, 0.447, -0.06], { around: 9 });
    // How far he has got, according to the flag.
    bench.string([[0.215, 0, 0.06], [0.215, 0.4, 0.06]], 0.0085, "#8a5a34", 2).chip([0.13, 0.105, 0.012], WHITE, [0.215, 0.4, 0.064], { lean: 0.06 }).word("70", 0.064, "#2f4a80", [0.215, 0.4, 0.074]);
  },

  plane: (bench) => {
    // On a crate, with its nose to the left, as if it had only sat down for a moment.
    bench.slab([0.2, 0.09, 0.2], "#b77a45", [0.08, 0.045, 0]);
    const nose = [-0.3, 0.15, 0.03] as const;
    const tail = { keel: [0.2, 0.09, 0], far: [0.2, 0.33, -0.25], near: [0.25, 0.17, 0.24], foldFar: [0.23, 0.225, -0.03], foldNear: [0.23, 0.21, 0.03] } as const;
    const sheet = (a: Where, b: Where, c: Where, color: Color) => {
      const [first, second, third] = [a, b, c].map((point) => new THREE.Vector3(...point)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const thick = second.clone().sub(first).cross(third.clone().sub(first)).setLength(0.006);
      const corners = [first, second, third].flatMap((point) => [point, point.clone().add(thick)]);
      const faces = [[0, 4, 2], [1, 3, 5], [0, 2, 3], [0, 3, 1], [2, 4, 5], [2, 5, 3], [4, 0, 1], [4, 1, 5]];
      const geometry = new THREE.BufferGeometry().setFromPoints(faces.flat().map((i) => corners[i]!));
      geometry.computeVertexNormals();
      bench.add(plain(geometry), color, [0, 0, 0]);
    };
    sheet(nose, tail.foldFar, tail.far, "#6ba6d6");
    sheet(nose, tail.near, tail.foldNear, WHITE);
    sheet(nose, tail.keel, tail.foldFar, "#4a82bd");
    sheet(nose, tail.foldNear, tail.keel, "#ece2c8");
    // Tape, where the two sheets meet.
    bench.chip([0.05, 0.008, 0.07], "#e9c45a", [-0.13, 0.182, 0.035], { lean: 0.13 });
    // Two pilots, and one map.
    const pilot = (x: number, z: number, scarf: Color, cap: Color) => bench.disc(0.046, 0.14, scarf, [x, 0.28, z], { sides: 10 }).ball([0.072, 0.07, 0.068], "#e6b98a", [x, 0.4, z], { around: 11 }).ball([0.077, 0.052, 0.074], cap, [x, 0.427, z - 0.006], { around: 11 }).eyes([x, 0.389, z + 0.064], 0.06, 0.0125).smile([x, 0.366, z + 0.062], 0.0105);
    pilot(-0.01, 0, PAINT.orange, "#7a4a2a");
    pilot(0.16, 0, PAINT.green, "#4d5a68");
    for (const [x, z] of [[-0.01, 0], [0.16, 0]] as const) {
      for (const side of [-1, 1]) bench.add(plain(new THREE.TorusGeometry(0.023, 0.0065, 4, 9)), "#f4d35e", [x + side * 0.027, 0.434, z + 0.066], { tilt: -0.25 }).ball([0.018, 0.018, 0.006], "#bfe3f2", [x + side * 0.027, 0.434, z + 0.066], { around: 8 });
      bench.ball(0.017, "#e6b98a", [x + (x < 0 ? -0.05 : 0.05), 0.31, z + 0.088], { around: 7 });
    }
    for (const [i, x] of [-0.03, 0.03, 0.09, 0.15].entries()) bench.chip([0.066, 0.1, 0.007], i % 2 ? "#d9ead0" : "#f7eccb", [x + 0.014, 0.303, 0.098], { turn: i % 2 ? 0.3 : -0.3 });
    // The way there, and where: the wrong way up.
    for (const [x, y, lean] of [[-0.022, 0.29, 0.5], [0.022, 0.312, 0.3], [0.066, 0.302, -0.5]] as const) bench.chip([0.028, 0.008, 0.006], "#c9302c", [x + 0.012, y, 0.112], { lean });
    for (const lean of [0.8, -0.8]) bench.chip([0.034, 0.009, 0.006], "#c9302c", [0.158, 0.29, 0.11], { lean });
  },

  owl: (bench) => {
    const wool = "#9a6a42";
    const wing = "#7c5031";
    bench.ball([0.165, 0.205, 0.145], wool, [0, 0.205, -0.02], { around: 13 }).ball([0.112, 0.125, 0.06], "#ead2a4", [0, 0.155, 0.088], { around: 12 });
    // The rows of it.
    for (const [y, r] of [[0.33, 0.128], [0.375, 0.09]] as const) bench.add(plain(new THREE.TorusGeometry(r, 0.006, 3, 16).rotateX(Math.PI / 2).scale(1, 1, 0.87)), "#b98a5c", [0, y, -0.02]);
    for (let row = 0; row < 2; row++) for (let i = 0; i < 3 - row; i++) for (const lean of [0.7, -0.7]) bench.chip([0.026, 0.009, 0.008], "#b57f4b", [(i - (2 - row) / 2) * 0.052 + Math.sign(lean) * -0.009, 0.2 - row * 0.042, 0.15 - row * 0.006], { lean });
    for (const side of [-1, 1]) {
      bench.cone(0.045, 0.075, wing, [side * 0.098, 0.405, -0.01], { lean: -side * 0.55, sides: 6 });
      // Like saucers.
      bench.ball([0.078, 0.078, 0.022], "#fff7e2", [side * 0.07, 0.3, 0.098], { around: 11, turn: side * 0.2 }).ball([0.05, 0.05, 0.02], "#f0a72e", [side * 0.066, 0.299, 0.115], { around: 9, turn: side * 0.2 }).ball([0.032, 0.034, 0.018], INK, [side * 0.062, 0.299, 0.127], { around: 9 }).chip([0.018, 0.018, 0.008], "#fff", [side * 0.062 - 0.012, 0.315, 0.14]);
      bench.ball([0.042, 0.13, 0.085], wing, [side * 0.185, 0.2, 0.03], { lean: side * 0.42, tilt: -0.15, around: 10 });
      for (const toe of [-0.022, 0, 0.022]) bench.chip([0.016, 0.022, 0.045], BEAK, [side * 0.055 + toe, 0.012, 0.095]);
    }
    bench.cone(0.022, 0.05, BEAK, [0, 0.262, 0.135], { tilt: Math.PI - 0.35, sides: 8 });
    // The safe, who is doing very well.
    bench.slab([0.125, 0.125, 0.1], "#8aa3b5", [-0.2, 0.082, 0.13], { turn: -0.12 }, 0.018).slab([0.1, 0.1, 0.012], "#a9c0cf", [-0.206, 0.082, 0.182], { turn: -0.12 }, 0.005).disc(0.019, 0.02, PAINT.yellow, [-0.207, 0.062, 0.192], { tilt: Math.PI / 2, sides: 7 }).eyes([-0.206, 0.1, 0.19], 0.05, 0.009);
    for (const dx of [-0.04, 0.04]) bench.ball(0.015, "#5d7384", [-0.2 + dx, 0.013, 0.15], { around: 6 });
    // The cow, too.
    bench.ball([0.066, 0.06, 0.058], "#fffaf0", [0.2, 0.066, 0.115], { around: 9 }).ball([0.063, 0.056, 0.05], "#fffaf0", [0.198, 0.142, 0.145], { around: 9 }).ball([0.042, 0.026, 0.024], "#efa6a4", [0.198, 0.119, 0.183], { around: 8 }).ball([0.03, 0.032, 0.03], "#3a2f2b", [0.236, 0.155, 0.155], { around: 6 }).ball([0.034, 0.03, 0.03], "#3a2f2b", [0.158, 0.06, 0.145], { around: 8 }).eyes([0.198, 0.152, 0.19], 0.056, 0.0095);
    for (const side of [-1, 1]) bench.ball([0.026, 0.012, 0.014], "#fffaf0", [0.198 + side * 0.074, 0.165, 0.135], { around: 7, lean: -side * 0.3 }).cone(0.01, 0.032, "#e3c990", [0.198 + side * 0.032, 0.202, 0.14], { lean: -side * 0.35, sides: 6 }).ball(0.017, "#3a2f2b", [0.2 + side * 0.034, 0.014, 0.155], { around: 6 });
  },

  curtain: (bench) => {
    bench.slab([0.46, 0.03, 0.27], "#c08a52", [0, 0.015, 0]);
    // The stick, with a mark for each birthday.
    bench.slab([0.075, 0.53, 0.024], "#ffd766", [-0.18, 0.285, 0.02], {}, 0.008);
    for (let i = 0; i < 9; i++) bench.chip([i % 2 ? 0.026 : 0.044, 0.008, 0.008], INK, [-0.164 - (i % 2 ? -0.009 : 0), 0.08 + i * 0.05, 0.034]);
    bench.slab([0.11, 0.03, 0.045], PAINT.red, [-0.135, 0.43, 0.04], {}, 0.01).cone(0.026, 0.05, PAINT.red, [-0.062, 0.43, 0.04], { lean: -Math.PI / 2, sides: 5 });
    // Rail, rings and folds.
    const y = 0.475;
    bench.string([[-0.15, y, 0], [0.225, y, 0]], 0.0095, "#8a5a34", 3).ball(0.02, PAINT.yellow, [0.232, y, 0], { around: 8 }).string([[0.215, 0.02, 0], [0.215, y, 0]], 0.0095, "#8a5a34", 2);
    for (let i = 0; i < 7; i++) {
      const x = -0.085 + i * 0.043;
      // Somebody leans on it from behind.
      bench.add(plain(new THREE.CylinderGeometry(0.026, 0.034, 0.35, 8, 1, true)), i % 2 ? "#fff3d9" : PAINT.blue, [x, 0.285, 0.018 + 0.055 * Math.exp(-(((i - 3) / 1.4) ** 2))]).add(plain(new THREE.TorusGeometry(0.015, 0.004, 3, 7).rotateY(Math.PI / 2)), PAINT.yellow, [x, y - 0.008, 0]);
    }
    for (const side of [-1, 1]) {
      const turn = side * 0.55;
      const [x, z] = [0.045 + side * 0.05, 0.07];
      /** Along the shoe, from its heel. */
      const at = (along: number, y: number): Where => [x + Math.sin(turn) * along, y, z + Math.cos(turn) * along];
      bench.ball([0.06, 0.05, 0.068], "#d8352f", at(0.115, 0.072), { turn, around: 11 }).slab([0.076, 0.062, 0.13], "#d8352f", at(0.03, 0.066), { turn }, 0.022).slab([0.108, 0.018, 0.23], "#fff3d9", at(0.07, 0.039), { turn }, 0.008);
      for (const along of [0.03, 0.058]) bench.chip([0.058, 0.01, 0.012], "#fff", at(along, 0.1), { turn: turn + 0.3 });
      bench.string([at(0, 0.08), at(0, 0.14)], 0.024, side < 0 ? "#6fa9c9" : "#f0b84a", 2);
    }
    // Up it goes.
    bench.string([[0.13, y, -0.02], [0.13, 0.555, -0.02]], 0.006, "#8a5a34", 2).slab([0.11, 0.066, 0.01], PAINT.green, [0.182, 0.52, -0.02], { lean: 0.06 }, 0.004).chip([0.026, 0.01, 0.006], "#fff", [0.167, 0.512, -0.012], { lean: -0.8 }).chip([0.05, 0.01, 0.006], "#fff", [0.189, 0.522, -0.012], { lean: 0.85 });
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
