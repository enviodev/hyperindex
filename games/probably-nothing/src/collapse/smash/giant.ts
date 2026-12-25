import * as THREE from "three";
import { clamp } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { cord, PAINT, plain, put, scrapWithPictures, Workbench } from "../../world/workshop.ts";
import type { HandPose, Poses } from "./smashes.ts";

// Somebody enormous, in parts. The parts are stiff, and every joint is hidden in something: a fold of
// the sock, a cuff, a knuckle.

type Triple = readonly [x: number, y: number, z: number];
/** How a joint differs from the way it is made. Turns go about x, then z, then y, as in `put`. */
export interface Bend {
  tilt?: number;
  lean?: number;
  turn?: number;
  by?: Triple;
  size?: Triple;
}
interface Held {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}
/** Something with joints that can be held in a few ways. How it is held depends on nothing but the last call, so it can be shown at any time, forwards or backwards. */
export class PosedModel<Pose extends string> {
  /** Whoever puts it somewhere may only write its position, rotation and visibility. */
  readonly object: THREE.Object3D;
  /** What it takes along hangs here: a blanket on the toe, a radio between the fingertips, a robot on the magnet. */
  readonly carries: THREE.Object3D;
  private readonly joints: readonly { joint: THREE.Object3D; held: Record<Pose, Held> }[];

  constructor({ object, carries, joints, poses }: { object: THREE.Object3D; carries: THREE.Object3D; joints: Readonly<Record<string, THREE.Object3D>>; poses: Record<Pose, Readonly<Record<string, Bend>>> }) {
    [this.object, this.carries] = [object, carries];
    const names = Object.keys(poses) as Pose[];
    this.joints = Object.entries(joints).map(([name, joint]) => ({ joint, held: Object.fromEntries(names.map((pose) => [pose, bent(joint, poses[pose][name])])) as Record<Pose, Held> }));
    markMoving(object);
    this.pose(names[0]!);
  }
  pose(name: Pose): void {
    this.blend(name, name, 1);
  }
  /** `share` is how much of `to` there is, from 0 to 1. */
  blend(from: Pose, to: Pose, share: number): void {
    for (const { joint, held } of this.joints) {
      const [before, after] = [held[from], held[to]];
      joint.position.lerpVectors(before.position, after.position, share);
      joint.quaternion.slerpQuaternions(before.quaternion, after.quaternion, share);
      joint.scale.lerpVectors(before.scale, after.scale, share);
    }
  }
  dispose(): void {
    this.object.removeFromParent();
    scrapWithPictures(this.object);
  }
}
const bent = ({ position, quaternion, scale }: THREE.Object3D, { tilt = 0, lean = 0, turn = 0, by = [0, 0, 0], size = [1, 1, 1] }: Bend = {}): Held => ({
  position: position.clone().add(new THREE.Vector3(...by)),
  quaternion: quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, turn, lean, "YZX"))),
  scale: scale.clone().multiply(new THREE.Vector3(...size)),
});
/** Hangs a part from another by its hinge. */
export function hinged<T extends THREE.Object3D>(parent: THREE.Object3D, part: T, ...at: Triple): T {
  part.position.set(...at);
  parent.add(part);
  return part;
}

// ---- Limbs ----

/** One slice of a limb, square to the way it goes. It goes along z, and `tilt` turns that about x: at a quarter turn less than nothing it goes up. */
export interface Slice {
  at: Triple;
  wide: number;
  high: number;
  tilt?: number;
  /** 0: round. 1: it stands on the floor, with a flat sole. */
  flat?: number;
}
const UP = -Math.PI / 2;
const NOTHING = 0.004;
/** A skin over slices, smooth from each to the next. Shares and lengths are measured along the skin, so that stripes are all as wide as each other. */
export class Limb {
  private readonly slices: readonly Required<Slice>[];
  private readonly reached: readonly number[];

  constructor(slices: readonly Slice[]) {
    this.slices = slices.map((slice) => ({ tilt: 0, flat: 0, ...slice }));
    const reached = [0];
    for (const [i, { at, wide, high }] of slices.slice(1).entries()) {
      const before = slices[i]!;
      reached.push(reached[i]! + Math.hypot(at[0] - before.at[0], at[1] - before.at[1], at[2] - before.at[2], (wide + high - before.wide - before.high) / 2));
    }
    this.reached = reached;
  }
  get length(): number {
    return this.reached.at(-1)!;
  }
  private slice(share: number): Required<Slice> {
    const { slices, reached } = this;
    const along = share * this.length;
    const i = clamp(reached.findLastIndex((metres) => metres <= along), 0, slices.length - 2);
    const step = reached[i + 1]! - reached[i]!;
    const t = clamp((along - reached[i]!) / step, 0, 1);
    const smooth = (of: (slice: Required<Slice>) => number): number => {
      const [from, to] = [of(slices[i]!), of(slices[i + 1]!)];
      const slope = (j: number) => {
        const [a, b] = [Math.max(0, j - 1), Math.min(slices.length - 1, j + 1)];
        return ((of(slices[b]!) - of(slices[a]!)) / (reached[b]! - reached[a]!)) * step;
      };
      const [t2, t3] = [t * t, t * t * t];
      return (2 * t3 - 3 * t2 + 1) * from + (t3 - 2 * t2 + t) * slope(i) + (3 * t2 - 2 * t3) * to + (t3 - t2) * slope(i + 1);
    };
    return { at: [smooth(({ at }) => at[0]), smooth(({ at }) => at[1]), smooth(({ at }) => at[2])], wide: Math.max(NOTHING, smooth(({ wide }) => wide)), high: Math.max(NOTHING, smooth(({ high }) => high)), tilt: smooth(({ tilt }) => tilt), flat: clamp(smooth(({ flat }) => flat), 0, 1) };
  }
  /** On the skin: `share` of the way along it, and `angle` round it, from +x by way of +y. */
  point(share: number, angle: number): THREE.Vector3 {
    const { at, wide, high, tilt, flat } = this.slice(share);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const isSole = s < 0;
    const x = isSole ? Math.sign(c) * Math.abs(c) ** (1 - 0.45 * flat) : c;
    const y = isSole ? -(Math.abs(s) ** (1 - 0.6 * flat)) : s;
    return new THREE.Vector3(x * wide, y * high, 0).applyAxisAngle(X, tilt).add(scratch.set(...at));
  }
  /** Lays something flat, that faces +z, on the skin. */
  lay(geometry: THREE.BufferGeometry, share: number, angle: number, { above = 0.02, turn = 0 } = {}): THREE.BufferGeometry {
    const at = this.point(share, angle);
    const along = this.point(Math.min(1, share + 0.01), angle).sub(this.point(Math.max(0, share - 0.01), angle)).normalize();
    const out = this.point(share, angle + 0.05).sub(this.point(share, angle - 0.05)).cross(along).normalize();
    return geometry.rotateZ(turn).applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(along, out), along, out).setPosition(at.addScaledVector(out, above)));
  }
  /** One piece of skin for each colour, all as long as each other. `metres` is how long one repeat of a surface is. */
  skins(colors: number, { sides = 14, each = 2, metres = 1.7 } = {}): THREE.BufferGeometry[] {
    const steps = colors * each;
    const points: number[] = [];
    const index: number[] = [];
    let round = 0;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j < sides; j++) points.push(...this.point(i / steps, (j / sides) * Math.PI * 2));
      const { wide, high } = this.slice(i / steps);
      round += ((wide + high) * Math.PI) / (steps + 1);
    }
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < sides; j++) {
        const [here, next] = [i * sides + j, i * sides + ((j + 1) % sides)];
        index.push(here, next, here + sides, next, next + sides, here + sides);
      }
    }
    const whole = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points, 3)).setIndex(index);
    whole.computeVertexNormals();
    const [position, normal] = [whole.getAttribute("position"), whole.getAttribute("normal")];
    // Stitches come in twelves, and two by two.
    const around = Math.max(1, Math.round((round / metres) * 6)) / 6;
    const inBand = sides * each * 6;
    return Array.from({ length: colors }, (_, band) => {
      const corners = index.slice(band * inBand, (band + 1) * inBand);
      const uv = corners.flatMap((corner, k) => {
        const [row, j] = [Math.floor(corner / sides), corner % sides];
        const isPastSeam = j === 0 && Math.floor(k / 6) % sides === sides - 1;
        return [((isPastSeam ? sides : j) / sides) * around, -((row / steps) * this.length) / metres];
      });
      const pick = (from: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => new THREE.Float32BufferAttribute(corners.flatMap((corner) => [from.getX(corner), from.getY(corner), from.getZ(corner)]), 3);
      return new THREE.BufferGeometry().setAttribute("position", pick(position)).setAttribute("normal", pick(normal)).setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    });
  }
}
const X = new THREE.Vector3(1, 0, 0);
const scratch = new THREE.Vector3();
/** A limb in one colour, with something to glue it to. */
const cover = (bench: Workbench, stuff: "matt" | "knit" | "cloth", limb: Limb, colors: readonly string[], options?: Parameters<Limb["skins"]>[1]): Workbench => {
  for (const [i, skin] of limb.skins(colors.length, options).entries()) bench.add(stuff, skin, colors[i]!);
  return bench;
};

const SKIN = "#ffcfae";
/** It has been out in the cold. */
const ROSY = "#ffab85";
const NAIL = "#fff8f2";
const PYJAMAS = { cloth: "#3f5c94", star: "#f4c95d", cuff: "#f3e3c3" };
/** The colours of `sock()` in `toys.ts`, from the top down to the toe: the other one of the pair lies in the halls. */
const SOCK = { blue: "#4a86c5", stripe: "#f3e3c3", toe: "#d9483b" };
const DOWN_THE_LEG = [SOCK.blue, SOCK.stripe, SOCK.blue, SOCK.stripe, SOCK.blue];
const ALONG_THE_FOOT = [SOCK.toe, SOCK.blue, SOCK.stripe, SOCK.blue, SOCK.stripe, SOCK.blue, SOCK.toe, SOCK.toe];

/** Cut out of paper with five points. */
function star(size: number): THREE.BufferGeometry {
  const points = Array.from({ length: 10 }, (_, i) => new THREE.Vector2(Math.sin((i / 10) * Math.PI * 2), Math.cos((i / 10) * Math.PI * 2)).multiplyScalar(i % 2 ? size * 0.5 : size));
  return plain(new THREE.ShapeGeometry(new THREE.Shape(points)));
}
/** Pyjamas: a tube of cloth with stars on it. */
function pyjamas(bench: Workbench, limb: Limb, { rows, inRow, size }: { rows: number; inRow: number; size: number }): Workbench {
  cover(bench, "cloth", limb, [PYJAMAS.cloth], { each: 5, sides: 15, metres: 2.4 });
  for (let row = 0; row < rows; row++) for (let i = 0; i < inRow; i++) {
    bench.add("cloth", limb.lay(star(size), (row + 0.6) / rows * 0.94, ((i + (row % 2) / 2) / inRow) * Math.PI * 2, { above: 0.035, turn: Math.sin(row * 5 + i * 3) }), PYJAMAS.star);
  }
  return bench;
}

const ANKLE = 1.3;
/** Everything of the leg is measured as if it were smaller than this many times. From the wagon, what is as wide as a hall is large, and what is only tall is a post. */
const LARGE = 1.36;
/** The sole gives, and the foot gets as much wider as it gets flatter. */
const SQUASH = { flat: 0.88, wide: 1 / Math.sqrt(0.88) };
const TOE_OUT: Triple = [-0.06, 0.24, 0.86];
const around = (y: number, radius: number, z = 0): Slice => ({ at: [0, y, z], wide: radius, high: radius, tilt: UP });

/** From the ankle up: a sock that has slipped down, a shin, and the leg of some pyjamas. */
function shinShape(): Promise<THREE.Group> {
  const bench = new Workbench("shin");
  // It has slipped, so there are folds round the ankle.
  const sock = new Limb([around(3.05, 1.04), around(2.6, 1.03), around(1.9, 0.99), around(1.2, 0.9), around(0.92, 0.85), around(0.72, 0.99), around(0.52, 0.86), around(0.3, 1.03), around(0.06, 0.88), around(-0.3, 0.7)]);
  cover(bench, "knit", sock, DOWN_THE_LEG, { each: 3, sides: 15 });
  cover(bench, "knit", new Limb([around(2.72, 1), around(2.76, 1.13), around(3, 1.16), around(3.2, 1.13), around(3.22, 0.95)]), [SOCK.blue], { each: 4, sides: 15, metres: 1.1 });
  cover(bench, "matt", new Limb([around(2.6, 0.84), around(3.6, 0.92), around(5.6, 0.98)]), [SKIN], { each: 2, sides: 12 });
  pyjamas(bench, new Limb([around(4.5, 1.3), around(4.45, 1.42), around(5.2, 1.4), around(7, 1.5), around(10, 1.75)]), { rows: 4, inRow: 5, size: 0.3 });
  cover(bench, "cloth", new Limb([around(4.36, 1.2), around(4.34, 1.48), around(4.7, 1.5), around(4.8, 1.44)]), [PYJAMAS.cuff], { each: 3, sides: 15 });
  return bench.glue();
}
const HOLE = { x: 0.34, y: -0.79, z: 3.0, radius: 0.43 };
/** From the ankle forward. The hole is where the big toe is. */
function footShape(): Promise<THREE.Group> {
  const slice = (z: number, wide: number, top: number, { x = 0, bottom = -ANKLE, flat = 1 } = {}): Slice => ({ at: [x, (top + bottom) / 2, z], wide, high: (top - bottom) / 2, flat });
  const foot = new Limb([
    slice(-1.02, 0, -0.75, { bottom: -0.76, flat: 0.3 }), slice(-0.94, 0.42, -0.3, { bottom: -1.14, flat: 0.5 }), slice(-0.6, 0.72, 0.15), slice(0, 0.82, 0.3), slice(0.7, 0.82, 0.2), slice(1.4, 0.88, -0.12),
    slice(2.1, 0.98, -0.36, { x: 0.03 }), slice(2.65, 0.98, -0.44, { x: 0.05 }), slice(3, 0.8, -0.52, { x: 0.1 }), slice(3.24, 0.46, -0.68, { x: 0.16, bottom: -1.22, flat: 0.6 }), slice(3.32, 0, -0.95, { x: 0.2, bottom: -0.96, flat: 0.3 }),
  ]);
  const bench = cover(new Workbench("foot"), "knit", foot, ALONG_THE_FOOT, { each: 2, sides: 18 });
  // Where the wool has given up, its last row has rolled back, and one end hangs out.
  const { x, y, z, radius } = HOLE;
  bench.add("knit", put(plain(new THREE.TorusGeometry(radius, 0.075, 5, 14), 1.1), x, y, z, { tilt: -0.3, turn: 0.18 }), SOCK.toe);
  bench.add("matt", cord([[x + 0.3, y + 0.2, z + 0.08], [x + 0.48, y + 0.16, z + 0.28], [x + 0.44, y - 0.06, z + 0.34], [x + 0.58, y - 0.2, z + 0.32]], 0.028, 10), SOCK.toe);
  return bench.glue();
}
function toeShape(): Promise<THREE.Group> {
  const round = (z: number, radius: number, high = radius * 0.94): Slice => ({ at: [0, 0, z], wide: radius, high });
  const toe = new Limb([round(-0.9, 0.27), round(0, 0.27), round(0.3, 0.37), round(0.62, 0.42), round(0.86, 0.31), round(0.98, 0)]);
  // The nail looks up and to the front: without it, it is only a pink ball.
  return cover(new Workbench("toe"), "matt", toe, [ROSY], { each: 8, sides: 16 }).add("matt", put(plain(new THREE.SphereGeometry(0.25, 14, 7).scale(1, 0.3, 0.88)), 0, 0.29, 0.8, { tilt: 0.82 }), NAIL).glue();
}
/** A right leg, up to above the knee. Its origin is on the floor, under the ankle. */
async function leg(): Promise<PosedModel<Poses["leg"]>> {
  const [shin, foot, toe] = await Promise.all([shinShape(), footShape(), toeShape()]);
  const grown = new THREE.Group();
  grown.scale.setScalar(LARGE);
  const object = new THREE.Group().add(grown);
  hinged(grown, shin, 0, ANKLE, 0);
  hinged(grown, foot, 0, ANKLE, 0);
  hinged(foot, toe, HOLE.x, HOLE.y, HOLE.z - 0.86).rotation.x = -0.22;
  const hook = hinged(toe, new THREE.Group(), 0, 0.36, 0.45);
  hook.scale.setScalar(1 / LARGE);
  const down: Triple = [0, -ANKLE * (1 - SQUASH.flat), 0];
  return new PosedModel({
    object,
    carries: hook,
    joints: { shin, foot, toe },
    poses: {
      stands: {},
      hangs: { foot: { tilt: 0.75 } },
      squashed: { shin: { by: down }, foot: { by: down, size: [SQUASH.wide, SQUASH.flat, SQUASH.wide] } },
      toeOut: { toe: { by: TOE_OUT, tilt: 0.3 } },
      toeCurled: { toe: { by: TOE_OUT, tilt: -0.4, lean: 0.35 } },
    },
  });
}

interface Digit {
  /** From where it is hinged to its middle joint, and from there to its tip. */
  lower: number;
  upper: number;
  radius: number;
}
const FINGERS = { fore: { lower: 0.6, upper: 0.62, radius: 0.29 }, middle: { lower: 0.68, upper: 0.66, radius: 0.3 }, ring: { lower: 0.6, upper: 0.62, radius: 0.285 }, little: { lower: 0.46, upper: 0.52, radius: 0.25 }, thumb: { lower: 0.58, upper: 0.62, radius: 0.33 } } as const;
const across = (z: number, wide: number, high = wide, x = 0, y = 0): Slice => ({ at: [x, y, z], wide, high });
/** Both ends are half a ball about the joint, so that it looks the same however far it is bent. */
const lowerDigit = ({ lower, radius }: Digit) => new Limb([across(-radius, 0), across(-radius * 0.72, radius * 0.69), across(0, radius), across(lower * 0.5, radius * 0.97), across(lower, radius * 0.98), across(lower + radius * 0.72, radius * 0.68), across(lower + radius * 0.98, 0)]);
const upperDigit = ({ upper, radius }: Digit) => new Limb([across(-radius * 0.98, 0), across(-radius * 0.72, radius * 0.68), across(0, radius * 0.98), across(upper * 0.5, radius), across(upper - radius * 0.4, radius * 0.88), across(upper - radius * 0.1, radius * 0.5), across(upper, 0)]);
const nail = ({ upper, radius }: Digit) => put(plain(new THREE.SphereGeometry(radius * 0.62, 9, 4).scale(0.95, 0.3, 1.1)), 0, radius * 0.85, upper - radius * 1.05, { tilt: 0.16 });
function addLower(bench: Workbench, digit: Digit, x = 0): void {
  for (const skin of lowerDigit(digit).skins(1, { each: 6, sides: 12 })) bench.add("matt", skin.translate(x, 0, 0), SKIN);
}
function addUpper(bench: Workbench, digit: Digit, x = 0): void {
  for (const skin of upperDigit(digit).skins(1, { each: 6, sides: 12 })) bench.add("matt", skin.translate(x, 0, 0), SKIN);
  bench.add("matt", nail(digit).translate(x, 0, 0), NAIL);
}
/** Stripes, and once round: it has been on for a week. */
function addPlaster(bench: Workbench, { lower, radius }: Digit): void {
  const [from, to] = [lower * 0.22, lower * 0.88];
  const plaster = new Limb([across(from, radius * 0.95), across(from + 0.015, radius + 0.045), across(to - 0.015, radius + 0.045), across(to, radius * 0.95)]);
  const stripes = [PAINT.cream, PAINT.red, PAINT.cream, PAINT.teal, PAINT.cream, PAINT.red, PAINT.cream];
  for (const [i, skin] of plaster.skins(stripes.length, { each: 1, sides: 14 }).entries()) bench.add("matt", skin, stripes[i]!);
}
async function digit(seed: string, shape: Digit, hasPlaster = false): Promise<{ lower: THREE.Group; upper: THREE.Group }> {
  const [below, above] = [new Workbench(`${seed} lower`), new Workbench(`${seed} upper`)];
  addLower(below, shape);
  if (hasPlaster) addPlaster(below, shape);
  addUpper(above, shape);
  const [lower, upper] = await Promise.all([below.glue(), above.glue()]);
  return { lower, upper: hinged(lower, upper, 0, 0, shape.lower) };
}

const APART = 0.53;
const KNUCKLES = 1.34;
const FOLDED = { lower: 1.5, upper: 1.62 };
/** What the thumb is turned out by, however the hand is held. */
const THUMB = { turn: 0.55, tilt: 0.12 };
/** The middle finger is the longest, so its joint is where the other two are bent as well. */
async function otherFingers(thumbAt: -1 | 1): Promise<{ lower: THREE.Group; upper: THREE.Group }> {
  const [below, above] = [new Workbench("other fingers lower"), new Workbench("other fingers upper")];
  const bend = FINGERS.ring.lower;
  for (const [i, shape] of [FINGERS.middle, FINGERS.ring, FINGERS.little].entries()) {
    const x = thumbAt * APART * (0.5 - i);
    addLower(below, { ...shape, lower: bend }, x);
    addUpper(above, { ...shape, upper: shape.upper + shape.lower - bend }, x);
  }
  const [lower, upper] = await Promise.all([below.glue(), above.glue()]);
  return { lower, upper: hinged(lower, upper, 0, 0, bend) };
}
/** Somebody tall, who had it on when the telephone rang. */
const CARDIGAN = { wool: "#8c9a4e", cuff: "#75823f", button: "#7b4527" };
function cardiganSleeve(): Promise<THREE.Group> {
  const bench = cover(new Workbench("cardigan"), "knit", new Limb([across(-9.5, 1.5), across(-4, 1.16), across(-2, 0.99), across(-0.95, 0.9), across(-0.8, 0.8)]), [CARDIGAN.wool], { each: 7, sides: 18, metres: 1.3 });
  cover(bench, "knit", new Limb([across(-1.16, 0.8), across(-1.1, 0.96), across(-0.8, 0.94), across(-0.52, 0.92), across(-0.46, 0.8), across(-0.62, 0.5)]), [CARDIGAN.cuff], { each: 8, sides: 18, metres: 0.7 });
  return bench.add("gloss", put(plain(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 16)), 0.93, 0, -0.8, { lean: Math.PI / 2 }), CARDIGAN.button).glue();
}
function sleeveShape(): Promise<THREE.Group> {
  const bench = new Workbench("sleeve");
  pyjamas(bench, new Limb([across(-6.1, 1.2), across(-4, 1.08), across(-2, 0.92), across(-0.95, 0.82), across(-0.8, 0.76)]), { rows: 4, inRow: 4, size: 0.25 });
  cover(bench, "cloth", new Limb([across(-1.16, 0.8), across(-1.08, 0.98), across(-0.84, 1.02), across(-0.6, 0.97), across(-0.52, 0.84), across(-0.62, 0.5)]), [PYJAMAS.cuff], { each: 8, sides: 18 });
  return bench.glue();
}
function palmShape(thumbAt: -1 | 1): Promise<THREE.Group> {
  const bench = new Workbench("palm");
  const palm = new Limb([across(-1, 0.72, 0.64), across(-0.4, 0.72, 0.6), across(0.1, 0.92, 0.6), across(0.6, 1.08, 0.56), across(1.1, 1.1, 0.42), across(1.4, 1.02, 0.31), across(1.56, 0.8, 0.2), across(1.64, 0)]);
  cover(bench, "matt", palm, [SKIN], { each: 9, sides: 18 });
  // The ball of the thumb.
  return bench.add("matt", put(plain(new THREE.SphereGeometry(0.46, 14, 10).scale(1, 0.95, 1.3)), thumbAt * 0.66, -0.14, 0.46, { turn: thumbAt * 0.45 }), SKIN).glue();
}
/** Palm down, fingers to the front. Its origin is the wrist, and the forearm goes back from there. The right one has its thumb at +x, and the plaster. */
async function hand(thumbAt: -1 | 1, isGrownUp = false): Promise<PosedModel<HandPose>> {
  const [sleeve, palm, thumb, fore, others] = await Promise.all([isGrownUp ? cardiganSleeve() : sleeveShape(), palmShape(thumbAt), digit("thumb", FINGERS.thumb), digit("forefinger", FINGERS.fore, thumbAt === 1 && !isGrownUp), otherFingers(thumbAt)]);
  const object = new THREE.Group().add(sleeve);
  const wrist = hinged(object, new THREE.Group(), 0, 0, 0).add(palm);
  hinged(wrist, thumb.lower, thumbAt * 0.84, -0.12, 0.66).rotation.set(THUMB.tilt, thumbAt * THUMB.turn, 0, "YZX");
  hinged(wrist, fore.lower, thumbAt * APART * 1.5, 0, KNUCKLES);
  hinged(wrist, others.lower, 0, 0, KNUCKLES + 0.06);
  const fist = { others: { tilt: FOLDED.lower }, othersEnd: { tilt: FOLDED.upper } };
  return new PosedModel({
    object,
    carries: hinged(wrist, new THREE.Group(), thumbAt * 0.78, -1.05, 1.58),
    joints: { wrist, thumb: thumb.lower, thumbEnd: thumb.upper, fore: fore.lower, foreEnd: fore.upper, others: others.lower, othersEnd: others.upper },
    poses: {
      flat: { foreEnd: { tilt: 0.1 }, othersEnd: { tilt: 0.14 }, thumbEnd: { turn: -thumbAt * 0.25 } },
      open: { thumb: { turn: thumbAt * 0.5 }, fore: { tilt: -0.12, turn: thumbAt * 0.2 }, foreEnd: { tilt: -0.06 }, others: { tilt: -0.04, turn: -thumbAt * 0.05 }, othersEnd: { tilt: 0.05 } },
      pinches: { thumb: { tilt: 0.75, turn: -thumbAt * 0.6 }, thumbEnd: { tilt: -0.35 }, fore: { tilt: 0.75 }, foreEnd: { tilt: 1.05 }, others: { tilt: 0.35 }, othersEnd: { tilt: 0.55 } },
      points: { ...fist, thumb: { tilt: 0.75, turn: -thumbAt * 0.75, by: [0, -0.1, 0] }, thumbEnd: { turn: -thumbAt * 0.6 } },
      thumbUp: { ...fist, wrist: { lean: thumbAt * (Math.PI / 2) }, thumb: { turn: thumbAt * 0.95, tilt: -THUMB.tilt }, thumbEnd: { turn: thumbAt * 0.22 }, fore: { tilt: FOLDED.lower }, foreEnd: { tilt: FOLDED.upper } },
    },
  });
}

/** How large a hand is in the room, where everything is smaller than on the railway. */
export const IN_ROOM = 0.28;
/** Blue was the first crayon that they found. */
const NEW_THUMB = "#2f6fd0";
const thumbIn = async (color: string): Promise<{ lower: THREE.Group; upper: THREE.Group }> => {
  const [below, above] = [new Workbench("new thumb lower"), new Workbench("new thumb upper")];
  for (const skin of lowerDigit(FINGERS.thumb).skins(1, { each: 6, sides: 12 })) below.add("matt", skin, color);
  for (const skin of upperDigit(FINGERS.thumb).skins(1, { each: 6, sides: 12 })) above.add("matt", skin, color);
  const [lower, upper] = await Promise.all([below.glue(), above.glue()]);
  return { lower, upper: hinged(lower, upper, 0, 0, FINGERS.thumb.lower) };
};
async function roomHand(): Promise<PosedModel<HandPose>> {
  const model = await hand(1);
  model.object.scale.setScalar(IN_ROOM);
  return model;
}
/** The left one, that loses its thumb and is drawn a new one. */
async function mendedHand(): Promise<PosedModel<Poses["mendedHand"]>> {
  const [palm, thumb, drawn, fore, others] = await Promise.all([palmShape(-1), digit("thumb", FINGERS.thumb), thumbIn(NEW_THUMB), digit("forefinger", FINGERS.fore), otherFingers(-1)]);
  const object = new THREE.Group().add(await sleeveShape(), palm);
  object.scale.setScalar(IN_ROOM);
  for (const { lower } of [thumb, drawn]) hinged(object, lower, -0.84, -0.12, 0.66).rotation.set(THUMB.tilt, -THUMB.turn, 0, "YZX");
  hinged(object, fore.lower, -APART * 1.5, 0, KNUCKLES);
  hinged(object, others.lower, 0, 0, KNUCKLES + 0.06);
  // Not quite nothing: a size of 0 has no normals.
  const gone: Bend = { size: [0.001, 0.001, 0.001] };
  const spread = { fore: { tilt: -0.12, turn: -0.2 }, others: { tilt: -0.04, turn: 0.05 } };
  return new PosedModel({
    object,
    carries: hinged(object, new THREE.Group(), 0, 0, 0),
    joints: { thumb: thumb.lower, drawn: drawn.lower, fore: fore.lower, foreEnd: fore.upper, others: others.lower, othersEnd: others.upper },
    poses: {
      whole: { drawn: gone, ...spread },
      noThumb: { thumb: gone, drawn: gone, ...spread },
      drawn: { thumb: gone, ...spread },
      thumbUp: { thumb: gone, drawn: { turn: -0.95, tilt: -THUMB.tilt, size: [1.12, 1.12, 1.12] }, fore: { tilt: FOLDED.lower }, foreEnd: { tilt: FOLDED.upper }, others: { tilt: FOLDED.lower }, othersEnd: { tilt: FOLDED.upper } },
    },
  });
}

export const GIANT = { leg, hand: () => hand(1), otherHand: () => hand(-1), roomHand, mendedHand };
/** Of somebody else, who is not playing. */
export const grownUpHand = () => hand(1, true);
