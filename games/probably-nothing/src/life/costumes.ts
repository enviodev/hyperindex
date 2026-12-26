import * as THREE from "three";
import { smoothstep } from "../engine/math.ts";
import { board, plain, put, tapered, turned, type Workbench } from "../world/workshop.ts";

// Everybody on the line is a rubber duck, dressed up as what people of these years call each other. Which costume it is
// goes with the colour of the coat. A trade's hat goes on instead of the hood, and where it gets serious there is nothing
// but a scarf. None is a collection's picture, or one of the toys in `src/toys`.

export const COSTUMES = ["bear", "bull", "whale", "dog", "moon", "crab", "parrot", "penguin", "turtle", "egg"] as const;
export type CostumeId = (typeof COSTUMES)[number];

/** What each is made of from top to tail. */
export const COATS: Record<CostumeId, string> = { bear: "#8f6048", bull: "#b4473a", whale: "#4a8fd6", dog: "#e9a24c", moon: "#e9e6f7", crab: "#ff7d57", parrot: "#45b365", penguin: "#40507f", turtle: "#9ac75c", egg: "#ffd552" };
export const DUCK_YELLOW = "#ffcf33";
/** The ball that a head is, from where it sits on the body. */
export const HEAD = { radius: 0.29, y: 0.2 };
const [INK, WHITE, CREAM, GOLD, RED, GREEN, BILL, UNDER_BILL] = ["#2a1a1c", "#ffffff", "#fff3dc", "#f5bd3a", "#e0432f", "#35a35c", "#ffa036", "#e8792a"] as const;
type Three = readonly [x: number, y: number, z: number];

const box = ([wide, tall, deep]: Three, x: number, y: number, z: number, lean = 0) => put(board(wide, tall, deep, Math.min(wide, tall, deep) * 0.24), x, y, z, { lean });
const egg = (radii: Three, x: number, y: number, z: number, lean = 0, sides = 16) => put(plain(new THREE.SphereGeometry(1, sides, Math.round(sides * 0.65)).scale(...radii), 0.5), x, y, z, { lean });
const cone = (radius: number, tall: number, x: number, y: number, z: number, { lean = 0, tilt = 0, sides = 14, flat = 1 } = {}) => put(plain(new THREE.ConeGeometry(radius, tall, sides).scale(1, 1, flat), 0.5), x, y, z, { lean, tilt });
const disc = (radius: number, deep: number, x: number, y: number, z: number, sides = 26) => put(turned(radius, radius, deep, sides, deep * 0.3), x, y, z, { tilt: Math.PI / 2 });
const ring = (radius: number, thick: number, arc = Math.PI * 2, sides = 30) => plain(new THREE.TorusGeometry(radius, thick, 9, sides, arc), 0.4);

/** Carved by hand, one colour a piece. */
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
}

// ---- The duck ----

/** Half as wide, tall and long as its body is, and how high its middle. */
const BODY = { wide: 0.33, tall: 0.25, long: 0.33, y: 0.245 };
/** A boat with its tail in the air, in one piece: two would have a line between them. */
export function duckBody(): THREE.BufferGeometry {
  const shape = new THREE.SphereGeometry(1, 34, 24);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const tail = smoothstep(0.35, 1, -z) * smoothstep(-0.75, 0.35, y);
    // Up at the neck it is as wide as the head needs it, and it sits on something flat.
    const up = y > 0 ? y * BODY.tall : Math.max(y * BODY.tall, -0.235);
    at.setXYZ(i, x * BODY.wide * (1 - tail * 0.62), BODY.y + up + tail * tail * 0.2, z * BODY.long * (1 + tail * 0.22) - 0.02);
  }
  shape.computeVertexNormals();
  // Where the sphere is sewn together its two edges have to be lit alike.
  const normal = shape.getAttribute("normal");
  for (let row = 0; row <= 24; row++) {
    const [one, other] = [row * 35, row * 35 + 34];
    const both = new THREE.Vector3().fromBufferAttribute(normal, one).add(new THREE.Vector3().fromBufferAttribute(normal, other)).normalize();
    for (const i of [one, other]) normal.setXYZ(i, both.x, both.y, both.z);
  }
  return plain(shape, 0.4);
}
/** A wing that lies along its side, with the tip up. */
export const duckWing = (side: -1 | 1): THREE.BufferGeometry => {
  const shape = new THREE.SphereGeometry(1, 18, 12).scale(0.05, 0.105, 0.185);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setY(i, at.getY(i) + Math.max(0, -at.getZ(i)) ** 2 * 3);
  shape.computeVertexNormals();
  return put(plain(shape, 0.4), side * 0.325, 0.28, -0.03, { lean: side * 0.22 });
};

/** Everything on a head was made for one of this size. */
const [R, Y] = [0.235, 0.17] as const;
const LARGER = HEAD.radius / R;
const FITTED = new THREE.Matrix4().makeScale(LARGER, LARGER, LARGER).setPosition(0, HEAD.y - Y * LARGER, 0);
/** Something flat on the front of the head, `up` from its middle. */
const onFace = (radii: Three, x: number, up: number, out: number, lean = 0, sides = 14) => {
  const z = Math.sqrt(Math.max(0, R * R - x * x - up * up));
  const facing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(x, up, z).normalize());
  return plain(new THREE.SphereGeometry(1, sides, Math.round(sides * 0.65)).scale(...radii).rotateZ(lean).applyQuaternion(facing).translate((x * (R + out)) / R, Y + (up * (R + out)) / R, (z * (R + out)) / R), 0.4);
};
/** A lip that is as wide as a hand, with its corners up or down. */
const lip = (wide: number, thick: number, long: number, y: number, z: number, bend: number) => {
  const shape = new THREE.SphereGeometry(1, 22, 12);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, up, out] = [at.getX(i), at.getY(i), at.getZ(i)];
    at.setXYZ(i, x * wide, up * thick + x * x * bend + Math.max(0, out) ** 2 * 0.016, out * long);
  }
  shape.computeVertexNormals();
  return plain(shape.translate(0, y, z), 0.4);
};
const EYE = { x: 0.098, up: 0.034 } as const;
interface Look {
  /** How large its eyes are. */
  eyes?: number;
  /** Where it looks, in shares of an eye. */
  to?: readonly [x: number, y: number];
  /** How much of each eye is under its lid, and which way that leans: more than nothing is angry. */
  lids?: { shut: number; lean: number };
  brows?: { up: number; lean: number };
  /** The corners of its bill. */
  smiles?: number;
  /** It says something. */
  isOpen?: boolean;
  /** Its eyes are its costume's. */
  hasNoEyes?: boolean;
  isAsleep?: boolean;
}
/** The same head on everybody, and each has a face of its own. */
const LOOKS: Record<CostumeId | "plain", Look> = {
  plain: {},
  bear: { lids: { shut: 0.42, lean: 0.38 }, brows: { up: 0.1, lean: 0.42 }, smiles: -0.034 },
  bull: { hasNoEyes: true, smiles: 0.05 },
  whale: { lids: { shut: 0.5, lean: 0 }, smiles: 0.03 },
  dog: { to: [0.42, -0.1], brows: { up: 0.115, lean: -0.2 }, smiles: 0.04 },
  moon: { eyes: 1.18, to: [0, 0.35], isOpen: true, smiles: 0.04 },
  crab: { lids: { shut: 0.36, lean: -0.12 }, to: [-0.5, 0], smiles: 0 },
  parrot: { hasNoEyes: true, isOpen: true, smiles: 0.03 },
  penguin: { smiles: 0.03 },
  turtle: { isAsleep: true, smiles: 0.022 },
  egg: { eyes: 1.28, brows: { up: 0.125, lean: -0.42 }, smiles: 0.006 },
};
export const duckHead = (id: CostumeId | "plain") => (bench: Workbench): void => {
  const { eyes = 1, to: [toX, toY] = [0, 0], lids, brows, smiles = 0.03, isOpen = false, hasNoEyes = false, isAsleep = false } = LOOKS[id];
  const it = new Carving(bench, FITTED);
  it.add(DUCK_YELLOW, egg([R * 1.03, R * 0.96, R], 0, Y, 0, 0, 30));
  // Two lips. Under the lower one there is shadow, and that is what makes it a bill.
  it.add(BILL, lip(0.122, 0.034, 0.128, 0.128, 0.205, smiles));
  it.add(UNDER_BILL, lip(0.098, 0.024, 0.096, isOpen ? 0.056 : 0.088, 0.19, smiles));
  if (isOpen) it.add("#8f2f2a", lip(0.085, 0.03, 0.08, 0.09, 0.188, smiles)).add("#f58a94", egg([0.04, 0.012, 0.05], 0, 0.083, 0.225));
  it.both("#ffa07a", (side) => onFace([0.034, 0.022, 0.008], side * 0.158, -0.03, 0));
  if (hasNoEyes) return;
  const { x, up } = EYE;
  if (isAsleep) return void it.both(INK, (side) => put(ring(0.04, 0.009, Math.PI, 14).rotateZ(Math.PI), side * x, Y + up, Math.sqrt(R * R - x * x) - 0.006, { turn: side * 0.42 }));
  const [wide, tall] = [0.037 * eyes, 0.046 * eyes];
  if (toX !== 0) it.both(WHITE, (side) => onFace([wide * 1.25, tall * 1.1, 0.012], side * x, up, 0));
  const inner = toX !== 0 ? 0.72 : 1;
  it.both(INK, (side) => onFace([wide * inner, tall * inner, 0.013], side * x + toX * wide, up + toY * tall * 0.4, 0.005));
  it.both(WHITE, (side) => onFace([wide * 0.36, tall * 0.34, 0.007], side * x + toX * wide - wide * 0.26, up + tall * (0.32 + toY * 0.5), 0.018)).both(WHITE, (side) => onFace([wide * 0.17, tall * 0.15, 0.006], side * x + toX * wide + wide * 0.32, up - tall * 0.3, 0.018));
  if (lids) it.both(DUCK_YELLOW, (side) => onFace([wide * 1.36, tall * 0.8, 0.019], side * x, up + tall * (1.62 - lids.shut * 2), -0.001, side * lids.lean));
  if (brows) it.both("#8a4f1c", (side) => onFace([0.036, 0.0085, 0.01], side * x, up + brows.up * 0.72, 0.006, side * brows.lean));
};

// ---- Its costume ----

/** Over the top and the back of the head, with a roll round the face. */
const hood = (color: string, roll: string, it: Carving) => it.add(color, put(plain(new THREE.SphereGeometry(R + 0.022, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1.03, 1.0, 1), 0.5), 0, Y, -0.02, { tilt: -0.86 })).add(roll, put(plain(new THREE.TorusGeometry(R * 0.94 + 0.014, 0.026, 10, 36).rotateX(Math.PI / 2).translate(0, -0.075, 0), 0.5), 0, Y, -0.02, { tilt: -0.86 }));
/** What is worn on the head. */
const ON_HEADS: Record<CostumeId, (it: Carving) => void> = {
  // Everything goes down.
  bear: (it) => {
    hood(COATS.bear, "#b98463", it);
    it.both(COATS.bear, (side) => egg([0.088, 0.088, 0.05], side * 0.185, 0.375, -0.03)).both("#e8b18c", (side) => egg([0.05, 0.05, 0.03], side * 0.185, 0.372, 0.008));
  },
  // Everything goes up, and its eyes stay red until it does.
  bull: (it) => {
    hood(COATS.bull, "#d8705c", it);
    it.both("#fff0cf", (side) => tapered([[side * 0.16, 0.35, -0.02], [side * 0.29, 0.37, 0], [side * 0.36, 0.46, 0.03], [side * 0.33, 0.57, 0.05]], 0.06, 0.012, { along: 12, sides: 10 })).both(COATS.bull, (side) => egg([0.085, 0.042, 0.04], side * 0.275, 0.25, -0.01, side * -0.35));
    it.add("#7c2a22", egg([0.1, 0.05, 0.08], 0, 0.42, 0.05), egg([0.05, 0.045, 0.05], 0.02, 0.4, 0.12));
    const { x, up } = EYE;
    // Brighter than any paint.
    const [beam, core] = [new THREE.Color(2.6, 0.14, 0.08), new THREE.Color(3.2, 2.3, 1.7)];
    it.both(beam, (side) => onFace([0.044, 0.044, 0.014], side * x, up, 0.004)).both(beam, (side) => onFace([0.108, 0.013, 0.013], side * x, up, 0.012)).both(core, (side) => onFace([0.06, 0.0075, 0.012], side * x, up, 0.019)).both(core, (side) => onFace([0.02, 0.02, 0.013], side * x, up, 0.017));
  },
  // Has most of it. When it turns over, everybody gets wet.
  whale: (it) => {
    hood(COATS.whale, "#d9efff", it);
    it.both("#8fe0ff", (side) => tapered([[0, 0.39, -0.02], [side * 0.02, 0.5, -0.02], [side * 0.1, 0.57, -0.02], [side * 0.165, 0.51, -0.02]], 0.032, 0.022, { along: 14, sides: 9 })).both("#8fe0ff", (side) => egg([0.032, 0.038, 0.032], side * 0.17, 0.485, -0.02));
    it.add(GOLD, put(ring(0.062, 0.01), EYE.x, Y + EYE.up, 0.222, { turn: 0.42 }), tapered([[0.15, 0.17, 0.205], [0.2, 0.08, 0.19], [0.2, -0.01, 0.18]], 0.006, 0.006, { along: 10, sides: 6 }));
  },
  // It was a joke, and then it was money.
  dog: (it) => {
    hood(COATS.dog, CREAM, it);
    it.both("#c97f35", (side) => cone(0.092, 0.19, side * 0.16, 0.41, -0.03, { lean: side * -0.32, flat: 0.55 })).both(CREAM, (side) => cone(0.052, 0.115, side * 0.157, 0.395, 0.008, { lean: side * -0.32, flat: 0.5 }));
    it.add("#f27c8a", egg([0.03, 0.05, 0.014], 0.03, 0.062, 0.292));
  },
  // Everybody was going there.
  moon: (it) => {
    it.add("#ff9340", put(ring(R + 0.022, 0.036, Math.PI * 2, 36), 0, Y + 0.005, 0.06)).add(COATS.moon, put(plain(new THREE.SphereGeometry(R + 0.045, 28, 16), 0.5).scale(1, 1, 0.9), 0, Y + 0.005, -0.05));
    it.both("#6d78b8", (side) => put(turned(0.062, 0.062, 0.07, 16, 0.02), side * 0.285, Y, -0.03, { lean: Math.PI / 2 }));
    it.add("#b8b4d0", put(turned(0.009, 0.009, 0.1, 8), 0, 0.475, -0.05)).add("#ffe27a", egg([0.05, 0.05, 0.05], 0, 0.54, -0.05));
  },
  // Neither up nor down.
  crab: (it) => {
    hood(COATS.crab, "#ffc0a0", it);
    it.both(COATS.crab, (side) => put(turned(0.018, 0.024, 0.12, 10), side * 0.085, 0.42, -0.01)).both(WHITE, (side) => egg([0.055, 0.058, 0.05], side * 0.088, 0.48, 0)).both(INK, (side) => egg([0.027, 0.031, 0.02], side * 0.112, 0.48, 0.04));
  },
  // Says it again, and louder.
  parrot: (it) => {
    hood(COATS.parrot, "#ffd84f", it);
    for (const [i, x] of [-0.08, 0, 0.08].entries()) it.add([RED, "#ff9a3d", RED][i]!, tapered([[x * 0.4, 0.38, -0.02], [x, 0.48, 0], [x * 1.9, 0.56 - Math.abs(x), -0.05]], 0.038, 0.012, { along: 10, sides: 9 }));
    it.both(WHITE, (side) => onFace([0.07, 0.074, 0.016], side * EYE.x, EYE.up + 0.004, 0)).both(INK, (side) => onFace([0.026, 0.03, 0.012], side * (EYE.x - 0.012), EYE.up, 0.014)).both(WHITE, (side) => onFace([0.009, 0.01, 0.006], side * (EYE.x - 0.012) - 0.008, EYE.up + 0.012, 0.026));
  },
  // Keeps its keys where it is cold.
  penguin: (it) => {
    hood(COATS.penguin, CREAM, it);
    it.both(CREAM, (side) => put(egg([0.062, 0.05, 0.02], 0, 0, 0), side * 0.07, 0.375, 0.108, { tilt: -0.85 })).both(INK, (side) => put(egg([0.016, 0.018, 0.012], 0, 0, 0), side * 0.075, 0.38, 0.122, { tilt: -0.85 })).add(BILL, cone(0.03, 0.07, 0, 0.35, 0.165, { tilt: 1.2 }));
  },
  // Bought once, and has not moved since.
  turtle: (it) => {
    hood(COATS.turtle, "#c5e08a", it);
    const cap = (piece: THREE.BufferGeometry) => put(piece, 0, 0.27, -0.04, { tilt: -0.3 });
    it.add("#8a5a34", cap(plain(new THREE.SphereGeometry(0.205, 26, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).scale(1.05, 1.1, 1.05), 0.5))).add("#f0d58a", cap(ring(0.215, 0.032).rotateX(Math.PI / 2)));
    it.add("#c08a52", cap(egg([0.075, 0.03, 0.075], 0, 0.212, 0)), ...[0, 1.26, 2.51, 3.77, 5.03].map((turn) => cap(egg([0.056, 0.05, 0.056], Math.sin(turn) * 0.166, 0.125, Math.cos(turn) * 0.166))));
  },
  // Came today.
  egg: (it) => {
    it.add("#fffaf0", put(plain(new THREE.SphereGeometry(R + 0.022, 26, 12, 0, Math.PI * 2, 0, Math.PI * 0.36).scale(1, 1.22, 1), 0.5), 0.02, Y - 0.01, -0.02, { tilt: -0.22, lean: -0.12 }));
    for (let k = 0; k < 10; k++) {
      const turn = (k / 10) * Math.PI * 2;
      it.add("#fffaf0", put(plain(new THREE.ConeGeometry(0.075, 0.09, 3).scale(1, 1, 0.3), 0.5), 0.02 + Math.sin(turn) * 0.232 + 0.012, 0.262 + Math.cos(turn) * 0.05 - Math.sin(turn) * 0.028, Math.cos(turn) * 0.232 - 0.04, { turn, tilt: Math.PI }));
    }
    it.add("#8fd0bd", put(egg([0.034, 0.034, 0.012], 0, 0, 0), -0.08, 0.395, 0.1, { tilt: -0.8 }), put(egg([0.024, 0.024, 0.012], 0, 0, 0), 0.075, 0.42, 0.075, { tilt: -0.9 }), put(egg([0.02, 0.02, 0.012], 0, 0, 0), 0.02, 0.36, 0.165, { tilt: -0.6 }));
  },
};
export const costume = (id: CostumeId) => (bench: Workbench): void => ON_HEADS[id](new Carving(bench, FITTED));

/** What else hangs on it: a tail of its own, a shell, or what it needs up there. */
const ON_BODIES: Record<CostumeId, (it: Carving) => void> = {
  bear: (it) => void it.add("#e8b18c", egg([0.2, 0.15, 0.1], 0, 0.24, 0.225, 0, 20)),
  bull: (it) => void it.add("#7c2a22", tapered([[0, 0.42, -0.4], [0.03, 0.5, -0.47], [0.07, 0.46, -0.52]], 0.02, 0.012, { along: 10, sides: 8 }), egg([0.045, 0.06, 0.045], 0.08, 0.43, -0.53)),
  whale: (it) => void it.add("#d9efff", egg([0.23, 0.16, 0.1], 0, 0.21, 0.225, 0, 20)).both(COATS.whale, (side) => put(egg([0.13, 0.03, 0.075], 0, 0, 0), side * 0.1, 0.51, -0.43, { turn: side * 0.5, lean: side * 0.35 })),
  dog: (it) => void it.add(CREAM, egg([0.19, 0.15, 0.1], 0, 0.235, 0.225, 0, 20)).add(COATS.dog, tapered([[0, 0.4, -0.38], [0, 0.56, -0.44], [0, 0.63, -0.33], [0, 0.54, -0.28]], 0.07, 0.035, { along: 14, sides: 10 })),
  moon: (it) => void it.add("#6d78b8", ...[-1, 1].map((side) => put(turned(0.075, 0.075, 0.27, 18, 0.05), side * 0.095, 0.4, -0.36))).add("#ff9340", ...[-1, 1].map((side) => cone(0.06, 0.1, side * 0.095, 0.23, -0.36, { lean: 0 }))).add("#ff9340", put(ring(0.225, 0.03).rotateX(Math.PI / 2), 0, 0.465, 0)),
  crab: (it) => {
    it.add("#ffc0a0", egg([0.2, 0.14, 0.1], 0, 0.225, 0.225, 0, 20));
    it.both("#e05a34", (side) => tapered([[side * 0.3, 0.3, 0.08], [side * 0.42, 0.34, 0.14], [side * 0.44, 0.45, 0.17]], 0.036, 0.03, { along: 10, sides: 9 }));
    for (const [to, thick] of [[-1, 0.062], [1, 0.05]] as const) it.both(COATS.crab, (side) => tapered([[side * 0.44, 0.44, 0.17], [side * (0.44 - to * 0.08), 0.53, 0.18], [side * (0.44 - to * 0.03), 0.64, 0.18]], thick, 0.014, { along: 10, sides: 10 }));
  },
  parrot: (it) => {
    it.add("#ffd84f", egg([0.19, 0.15, 0.1], 0, 0.235, 0.225, 0, 20)).both("#3f8fdc", (side) => egg([0.03, 0.05, 0.13], side * 0.36, 0.27, -0.09));
    for (const [i, x] of [-0.07, 0, 0.07].entries()) it.add([RED, "#3f8fdc", RED][i]!, tapered([[x * 0.5, 0.4, -0.36], [x, 0.42, -0.5], [x * 1.7, 0.36, -0.63]], 0.04, 0.02, { along: 8, sides: 8 }));
  },
  penguin: (it) => void it.add(CREAM, egg([0.225, 0.17, 0.1], 0, 0.23, 0.225, 0, 20)).add(RED, put(ring(0.225, 0.045).rotateX(Math.PI / 2), 0, 0.455, 0.005), put(board(0.085, 0.2, 0.04, 0.015), 0.17, 0.345, 0.255, { lean: 0.12, tilt: -0.1 })).add(CREAM, put(board(0.09, 0.03, 0.044, 0.008), 0.18, 0.275, 0.262, { lean: 0.12, tilt: -0.1 })),
  turtle: (it) => {
    it.add("#e2edb0", egg([0.2, 0.15, 0.1], 0, 0.235, 0.225, 0, 20)).add("#7a5230", put(egg([0.29, 0.25, 0.14], 0, 0, 0, 0, 24), 0, 0.33, -0.23, { tilt: -0.35 })).add("#e6c878", put(ring(0.27, 0.035).scale(1, 0.88, 1), 0, 0.33, -0.2, { tilt: -0.35 }));
    it.add("#a87443", put(egg([0.085, 0.085, 0.03], 0, 0, 0), 0, 0.37, -0.355, { tilt: -0.35 }), ...[0, 1.26, 2.51, 3.77, 5.03].map((turn) => put(egg([0.062, 0.062, 0.03], Math.sin(turn) * 0.17, Math.cos(turn) * 0.15, -0.105), 0, 0.33, -0.23, { tilt: -0.35 })));
  },
  // It still sits in the other half.
  egg: (it) => {
    it.add("#fffaf0", plain(new THREE.SphereGeometry(1, 30, 10, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45).scale(0.36, 0.26, 0.36), 0.5).translate(0, 0.262, 0));
    for (let k = 0; k < 14; k++) {
      const turn = (k / 14) * Math.PI * 2;
      it.add("#fffaf0", put(plain(new THREE.ConeGeometry(0.085, 0.09, 3).scale(1, 1, 0.25), 0.5), Math.sin(turn) * 0.352, 0.252, Math.cos(turn) * 0.352, { turn }));
    }
    it.add("#8fd0bd", egg([0.04, 0.035, 0.02], -0.18, 0.13, 0.27), egg([0.03, 0.026, 0.02], 0.2, 0.16, 0.268));
  },
};

// ---- What it is known by ----

/** A token on its chest, and what is on that: drawn round the origin, and out of it. */
const HANGS = new THREE.Matrix4().makeRotationX(-0.2).setPosition(0, 0.285, 0.312);
const arrow = (turn: number, along = 0) => [box([0.03, 0.07, 0.02], 0, -0.028 + along, 0.02), put(plain(new THREE.ConeGeometry(0.05, 0.06, 3).scale(1, 1, 0.3), 0.3), 0, 0.03 + along, 0.02)].map((piece) => piece.rotateZ(turn));
const half = (side: number, points: readonly (readonly [number, number])[]) => plain(new THREE.ExtrudeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x * side, y))), { depth: 0.014, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.004, bevelSegments: 1 }), 0.4).translate(0, 0, 0.012);
const TOKENS: Record<CostumeId, { face: string; sign(it: Carving): void }> = {
  bear: { face: RED, sign: (it) => void it.add(WHITE, ...arrow(Math.PI)) },
  bull: { face: GREEN, sign: (it) => void it.add(WHITE, ...arrow(0)) },
  crab: { face: "#e9a13a", sign: (it) => void it.add(WHITE, ...arrow(Math.PI / 2, 0.03), ...arrow(-Math.PI / 2, 0.03)) },
  whale: { face: "#f7931a", sign: (it) => void it.add(WHITE, box([0.02, 0.1, 0.018], -0.026, 0, 0.02), ...[-1, 0, 1].map((k) => box([0.058, 0.018, 0.018], 0.002, k * 0.041, 0.02)), ...[-1, 1].map((k) => box([0.018, 0.034, 0.018], 0.033, k * 0.021, 0.02)), ...[-1, 1].flatMap((up) => [-0.012, 0.012].map((x) => box([0.01, 0.024, 0.018], x, up * 0.06, 0.02)))) },
  dog: { face: "#ffd54a", sign: (it) => void it.add("#8f5a14", egg([0.036, 0.03, 0.014], 0, -0.02, 0.018), ...[[-0.045, 0.012], [-0.016, 0.036], [0.016, 0.036], [0.045, 0.012]].map(([x, y]) => egg([0.014, 0.018, 0.012], x!, y!, 0.018))) },
  moon: { face: "#3a4690", sign: (it) => void it.add(WHITE, egg([0.028, 0.062, 0.022], 0, 0.006, 0.012, -0.5)).add(RED, cone(0.022, 0.036, 0.031, 0.06, 0.02, { lean: -0.5 }), box([0.02, 0.04, 0.016], -0.052, -0.022, 0.016, -0.1), box([0.02, 0.04, 0.016], -0.006, -0.05, 0.016, -0.9)).add("#ffd34a", cone(0.018, 0.045, -0.04, -0.062, 0.016, { lean: Math.PI - 0.5 })) },
  parrot: { face: "#3f8fdc", sign: (it) => void it.add(WHITE, put(plain(new THREE.CylinderGeometry(0.046, 0.016, 0.075, 16), 0.4), 0.012, 0.004, 0.016, { lean: -Math.PI / 2 }), box([0.03, 0.034, 0.024], -0.04, 0.004, 0.016), box([0.016, 0.04, 0.018], -0.026, -0.03, 0.016, -0.2)).add("#ffd84f", egg([0.012, 0.05, 0.026], 0.052, 0.004, 0.016)) },
  penguin: { face: "#7cc8f0", sign: (it) => void it.add(WHITE, ...[0, 1, 2].flatMap((k) => [box([0.015, 0.14, 0.018], 0, 0, 0.018), ...[-1, 1].flatMap((end) => [-1, 1].map((side) => box([0.011, 0.034, 0.016], side * 0.012, end * 0.047, 0.018, side * end * -0.8)))].map((bar) => bar.rotateZ((k * Math.PI) / 3)))) },
  turtle: { face: "#3f9f8a", sign: (it) => void it.add(WHITE, plain(new THREE.TorusGeometry(0.028, 0.009, 8, 16, Math.PI).translate(0, 0.014, 0.018), 0.4)).add("#ffd34a", box([0.086, 0.064, 0.026], 0, -0.018, 0.018)).add("#7a4d12", egg([0.011, 0.011, 0.008], 0, -0.01, 0.032), box([0.009, 0.026, 0.01], 0, -0.024, 0.031)) },
  // The gem of the notebook that runs machines: two halves with a gap between them.
  egg: { face: "#e4e8ff", sign: (it) => { for (const [side, color] of [[-1, "#8fa2f5"], [1, "#5b6fd6"]] as const) it.add(color, half(side, [[0, 0.076], [0.045, 0.0], [0, -0.025]]), half(side, [[0, -0.041], [0.044, -0.014], [0, -0.076]])); } },
};
export const outfit = (id: CostumeId) => (bench: Workbench): void => {
  ON_BODIES[id](new Carving(bench));
  const { face, sign } = TOKENS[id];
  const token = new Carving(bench, HANGS);
  token.add(GOLD, disc(0.108, 0.036, 0, 0, -0.006)).add(face, disc(0.09, 0.03, 0, 0, 0.002));
  sign(token);
};
/** In whatever colour somebody likes. */
export function scarf(bench: Workbench): void {
  const wool = (piece: THREE.BufferGeometry, color?: string) => bench.add("felt", piece, color, 0.3);
  wool(put(ring(0.225, 0.05).rotateX(Math.PI / 2), 0, 0.455, 0.005));
  wool(put(board(0.1, 0.22, 0.045, 0.015), 0.13, 0.335, 0.28, { lean: 0.12, tilt: -0.12 }));
  wool(put(board(0.105, 0.03, 0.05, 0.008), 0.142, 0.255, 0.292, { lean: 0.12, tilt: -0.12 }), CREAM);
}

const known = new Map<number, CostumeId>();
const coats = COSTUMES.map((id) => ({ id, coat: new THREE.Color(COATS[id]) }));
/** Who comes in a coat of this colour: whoever has the nearest one, so that a doll who comes back is the same one. */
export function costumeWith(color: THREE.Color): CostumeId {
  const key = color.getHex();
  let id = known.get(key);
  if (id) return id;
  const away = ({ coat }: { coat: THREE.Color }) => (coat.r - color.r) ** 2 + (coat.g - color.g) ** 2 + (coat.b - color.b) ** 2;
  known.set(key, (id = coats.reduce((best, other) => (away(other) < away(best) ? other : best)).id));
  return id;
}
