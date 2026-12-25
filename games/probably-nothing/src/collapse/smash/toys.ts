import * as THREE from "three";
import { canvasTexture, FONTS } from "../../engine/text.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import { hinged, PosedModel } from "./giant.ts";
import type { Poses } from "./smashes.ts";

// What the somebody plays with. A toy that is held in the hand there is as big as a hall here.

// ---- The pigeon ----

// Everything else in the world is made with love. This came out of a gumball machine: few corners, and
// one small blurred picture that is pressed on from both sides, as cheap toys are printed.

/** The picture, in pixels, and what it covers: metres along the pigeon, and up it. */
const PRINT = { side: 48, back: -1.8, front: 1.4, high: 3.2 };
/** What isn't seen from the side has a corner of the picture to itself, over the tail: left, bottom and size, in shares of it. */
const CORNERS = { eye: [0.02, 0.78, 0.2], foot: [0.28, 0.9, 0.06], beak: [0.28, 0.79, 0.06] } as const;

function printPigeon(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PRINT.side;
  const context = canvas.getContext("2d")!;
  const { side, back, front, high } = PRINT;
  const at = (z: number, y: number) => [((z - back) / (front - back)) * side, (1 - y / high) * side] as const;
  const blot = (color: string, points: readonly (readonly [z: number, y: number])[]) => {
    context.fillStyle = color;
    context.beginPath();
    for (const [z, y] of points) context.lineTo(...at(z, y));
    context.fill();
  };
  context.fillStyle = "#97a2b4";
  context.fillRect(0, 0, side, side);
  blot("#b9c1cd", [[-1.1, 1.75], [0.3, 2.1], [0.45, 1.3], [-0.9, 1.05]]);
  // The tail, with a dark end.
  blot("#7c879b", [[-1.8, 1.3], [-0.95, 1.6], [-0.95, 0.9], [-1.8, 0.7]]);
  blot("#3c4254", [[-1.8, 1.3], [-1.4, 1.4], [-1.4, 0.7], [-1.8, 0.7]]);
  // Two bars on the wing: without them it might be any bird.
  blot("#343a4c", [[-0.62, 1.92], [-0.4, 1.95], [-0.62, 1.1], [-0.86, 1.1]]);
  blot("#343a4c", [[-0.12, 2.0], [0.1, 2.02], [-0.1, 1.15], [-0.34, 1.12]]);
  // Head and neck, and the shine on the neck, in two colours that don't go together.
  blot("#56617a", [[0.2, 3.2], [1.4, 3.2], [1.4, 2.4], [0.3, 2.4]]);
  blot("#3f9c78", [[0.2, 2.5], [1.4, 2.42], [1.4, 2.12], [0.2, 2.2]]);
  blot("#9a5b9c", [[0.2, 2.2], [1.4, 2.12], [1.4, 1.84], [0.3, 1.96]]);
  const corner = ([left, bottom, size]: readonly [number, number, number], color: string) => {
    context.fillStyle = color;
    context.fillRect(left * side, (1 - bottom - size) * side, size * side, size * side);
  };
  corner(CORNERS.foot, "#e0637a");
  corner(CORNERS.beak, "#3d3a45");
  corner(CORNERS.eye, "#f0792b");
  const [left, bottom, size] = CORNERS.eye;
  context.fillStyle = "#15121a";
  context.fillRect((left + size * 0.36) * side, (1 - bottom - size * 0.68) * side, size * 0.36 * side, size * 0.36 * side);
  const texture = canvasTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}
let pigeonPrint: THREE.MeshStandardMaterial | undefined;
function printed(): THREE.MeshStandardMaterial {
  if (pigeonPrint) return pigeonPrint;
  pigeonPrint = new THREE.MeshStandardMaterial({ map: printPigeon(), roughness: 1, envMapIntensity: 0.4 });
  litByHalls(pigeonPrint);
  return pigeonPrint;
}

/** Counts its triangles on its fingers. */
class CheapToy {
  private readonly points: number[] = [];
  private readonly uvs: number[] = [];

  /** Points that go round it, seen from outside. The picture is the one from the side, or a corner of it. */
  face(points: readonly THREE.Vector3[], corner?: readonly [left: number, bottom: number, size: number]): this {
    const { back, front, high } = PRINT;
    const uv = (i: number): [number, number] => {
      const { y, z } = points[i]!;
      if (!corner) return [(z - back) / (front - back), y / high];
      const [left, bottom, size] = corner;
      const angle = (i / points.length) * Math.PI * 2;
      return [left + size * (0.5 + Math.cos(angle) * 0.46), bottom + size * (0.5 + Math.sin(angle) * 0.46)];
    };
    for (let i = 1; i < points.length - 1; i++) for (const j of [0, i, i + 1]) {
      this.points.push(...points[j]!);
      this.uvs.push(...uv(j));
    }
    return this;
  }
  /** From ring to ring. Both have as many points, and go round +z the same way. */
  tube(rings: readonly (readonly THREE.Vector3[])[], corner?: readonly [number, number, number]): this {
    for (const [i, ring] of rings.slice(1).entries()) {
      const before = rings[i]!;
      for (const [j, point] of ring.entries()) {
        const next = (j + 1) % ring.length;
        this.face([before[j]!, before[next]!, ring[next]!, point], corner);
      }
    }
    return this;
  }
  mesh(): THREE.Mesh {
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(this.points, 3)).setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, printed());
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
}
/** A slice of it, square to +z until `tilt` turns it up. */
const ring = (z: number, y: number, wide: number, high: number, tilt = 0, sides = 6): THREE.Vector3[] => Array.from({ length: sides }, (_, i) => {
  const angle = ((i + 0.5) / sides) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(angle) * wide, Math.sin(angle) * high, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), -tilt).add(new THREE.Vector3(0, y, z));
});
/** Stands on the floor and looks to the front, or to both sides. Three metres long, and as good as three high. */
function pigeon(): Promise<PosedModel<Poses["pigeon"]>> {
  const toy = new CheapToy();
  const tail = ring(-1.7, 0.98, 0.42, 0.06, 0.35);
  toy.face([...tail].reverse());
  toy.tube([tail, ring(-0.85, 1.32, 0.36, 0.26, 0.4), ring(-0.2, 1.56, 0.72, 0.62, 0.35), ring(0.42, 1.74, 0.8, 0.72, 0.65), ring(0.66, 2.2, 0.46, 0.44, 1.25), ring(0.64, 2.62, 0.25, 0.25, 1.45)]);
  const face = ring(1.02, 2.72, 0.17, 0.16);
  const crown = ring(0.38, 2.78, 0.15, 0.16);
  toy.face([...crown].reverse()).tube([crown, ring(0.7, 2.8, 0.31, 0.32), face]).face(face);
  const beak = ring(1.0, 2.7, 0.1, 0.1, 0, 3);
  toy.tube([beak, beak.map(() => new THREE.Vector3(0, 2.56, 1.38))], CORNERS.beak);
  for (const side of [-1, 1]) {
    const seen = (points: readonly (readonly [x: number, y: number, z: number])[]) => {
      const placed = points.map(([x, y, z]) => new THREE.Vector3(side * x, y, z));
      return side > 0 ? placed : placed.reverse();
    };
    // It is as flat as a wing can be.
    const [shoulder, back, tip, belly, front] = [[0.76, 1.98, 0.62], [0.58, 2.08, -0.05], [0.4, 1.12, -1.35], [0.84, 1.16, -0.2], [0.86, 1.4, 0.5]] as const;
    toy.face(seen([front, shoulder, back, tip, belly]));
    // One eye for each half of the world.
    const out = new THREE.Vector3(side, 0.05, 0.55).normalize();
    const up = new THREE.Vector3(0, 1, 0).addScaledVector(out, -out.y).normalize();
    const across = new THREE.Vector3().crossVectors(up, out);
    const eye = Array.from({ length: 6 }, (_, i) => new THREE.Vector3(side * 0.275, 2.86, 0.84).addScaledVector(across, Math.cos((i / 6) * Math.PI * 2) * 0.15).addScaledVector(up, Math.sin((i / 6) * Math.PI * 2) * 0.15));
    toy.face(eye, CORNERS.eye);
    const leg = (y: number, z: number) => [0, 1, 2].map((i) => new THREE.Vector3(side * 0.32 + Math.sin((i / 3) * Math.PI * 2) * 0.075, y, z + Math.cos((i / 3) * Math.PI * 2) * 0.075));
    toy.tube([leg(1.25, 0.1).reverse(), leg(0.05, 0.2).reverse()].reverse().map((points) => points.reverse()), CORNERS.foot);
    for (const turn of [-0.6, 0, 0.6]) {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const spot = (x: number, z: number, y: number) => new THREE.Vector3(side * 0.32 + x * c + z * s, y, 0.16 + z * c - x * s);
      toy.face([spot(-0.075, 0, 0.09), spot(0.075, 0, 0.09), spot(0, 0.52, 0.03)], CORNERS.foot);
    }
  }
  const object = new THREE.Group().add(toy.mesh());
  return Promise.resolve(new PosedModel({ object, carries: hinged(object, new THREE.Group(), 0, 3.08, 0.68), joints: {}, poses: { stands: {} } }));
}

// ---- The others ----

export const BALL_RADIUS = 1.25;
/** On a sphere: `x` and `y` in radians from its front. */
const onBall = (x: number, y: number, radius: number) => new THREE.Vector3(Math.sin(x) * Math.cos(y), Math.sin(y), Math.cos(x) * Math.cos(y)).multiplyScalar(radius);
/** Something flat that is made to follow the ball. It is drawn about its own middle, in metres. */
function onto(geometry: THREE.BufferGeometry, x: number, y: number, above: number): THREE.BufferGeometry {
  const position = geometry.getAttribute("position");
  const point = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) position.setXYZ(i, ...point.set(position.getX(i), position.getY(i), BALL_RADIUS).normalize().multiplyScalar(BALL_RADIUS + above + position.getZ(i)).toArray());
  geometry.computeVertexNormals();
  return geometry.rotateX(-y).rotateY(x);
}
/** A streak in the plastic, thin at both ends. */
function streak(points: readonly (readonly [x: number, y: number])[], width: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y]) => onBall(x, y, BALL_RADIUS)));
  const steps = 14;
  const corners: THREE.Vector3[][] = Array.from({ length: steps + 1 }, (_, i) => {
    const at = curve.getPoint(i / steps).normalize();
    const side = curve.getTangent(i / steps).cross(at).multiplyScalar(width * Math.sin((i / steps) * Math.PI) ** 0.7);
    return [-1, 0, 1].map((k) => at.clone().multiplyScalar(BALL_RADIUS).addScaledVector(side, k).normalize().multiplyScalar(BALL_RADIUS + 0.006));
  });
  const flat: number[] = [];
  for (let i = 0; i < steps; i++) for (const k of [0, 1]) for (const [a, b] of [[0, 0], [0, 1], [1, 0], [0, 1], [1, 1], [1, 0]] as const) flat.push(...corners[i + a]![k + b]!);
  const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(flat, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(flat.map((value) => value / BALL_RADIUS), 3));
  return plain(geometry);
}
/** Two for the fingers and one for the thumb. */
const HOLES = [{ x: -0.29, y: 0.36, radius: 0.17, tall: 1.12 }, { x: 0.29, y: 0.36, radius: 0.17, tall: 1.12 }, { x: 0, y: -0.24, radius: 0.24, tall: 1.2 }] as const;
/** Its origin is its middle, so that it can roll. */
async function ball(): Promise<PosedModel<Poses["ball"]>> {
  const bench = new Workbench("ball").add("gloss", plain(new THREE.SphereGeometry(BALL_RADIUS, 30, 20)), "#3f63b8");
  for (const { x, y, radius, tall } of HOLES) {
    bench.add("gloss", plain(onto(new THREE.RingGeometry(radius * 0.92, radius * 1.24, 20, 1).scale(1, tall, 1), x, y, 0.012)), "#7f9fe0");
    bench.add("matt", plain(onto(new THREE.CircleGeometry(radius, 20).scale(1, tall, 1), x, y, 0.016)), "#0d0b16");
  }
  for (const [points, width, color] of [
    [[[1.1, 1.0], [1.5, 0.5], [1.4, -0.1], [1.9, -0.5]], 0.17, PAINT.pink],
    [[[2.3, 0.9], [2.7, 0.3], [3.3, 0.1], [3.7, -0.5]], 0.2, PAINT.yellow],
    [[[-1.2, 0.9], [-1.0, 0.3], [-1.5, -0.1], [-1.4, -0.8]], 0.18, PAINT.yellow],
    [[[-2.4, 0.6], [-2.0, 0.0], [-2.3, -0.6]], 0.16, PAINT.pink],
    [[[-0.5, -0.8], [0.1, -0.95], [0.7, -0.75]], 0.12, PAINT.pink],
    [[[-0.4, 1.0], [0.2, 1.12], [0.8, 0.95]], 0.12, PAINT.yellow],
  ] as const) bench.add("gloss", streak(points, width), color);
  const object = await bench.glue();
  return new PosedModel({ object, carries: hinged(object, new THREE.Group(), 0, BALL_RADIUS, 0), joints: {}, poses: { round: {} } });
}

/** A horseshoe with its ends down, on a string that goes up out of sight. Its origin is between the ends. */
async function magnet(): Promise<PosedModel<Poses["magnet"]>> {
  const [outer, inner, legs] = [0.78, 0.33, 1.02];
  const horseshoe = new THREE.Shape().moveTo(outer, 0.42).lineTo(outer, legs).absarc(0, legs, outer, 0, Math.PI, false).lineTo(-outer, 0.42).lineTo(-inner, 0.42).lineTo(-inner, legs).absarc(0, legs, inner, Math.PI, 0, true).lineTo(inner, 0.42);
  const bench = new Workbench("magnet").add("gloss", put(cutOut(horseshoe as THREE.Shape, 0.46, 0.05), 0, 0, -0.23), "#d8382c");
  for (const x of [-1, 1]) bench.add("gloss", put(board(outer - inner + 0.02, 0.44, 0.48, 0.05), (x * (outer + inner)) / 2, 0.22, 0), "#e6e8ea");
  // Twice round, and a knot: that will hold.
  const top = legs + (outer + inner) / 2;
  for (const x of [-0.05, 0.06]) bench.add("matt", put(plain(new THREE.TorusGeometry(0.31, 0.045, 6, 14), 0.3), x, top, 0, { turn: Math.PI / 2, lean: x }), PAINT.cream);
  bench.add("matt", put(plain(new THREE.SphereGeometry(0.11, 8, 6)), 0, top + 0.36, 0), PAINT.cream).add("matt", cord([[0, top + 0.36, 0], [0.14, top + 0.52, 0.06], [0.3, top + 0.34, 0.1]], 0.04, 8), PAINT.cream);
  bench.add("matt", cord([[0, top + 0.36, 0], [0, 6, 0], [0, 11, 0]], 0.04, 6), PAINT.cream);
  const object = await bench.glue();
  return new PosedModel({ object, carries: hinged(object, new THREE.Group(), 0, 0, 0), joints: {}, poses: { hangs: {} } });
}

const SCOOP = { width: 5.6, height: 1.4, length: 3.2, thick: 0.15 };
const TIPPER = "#f2b52c";
const plate = { background: "#fff4d8", ink: "#2b2a33", border: "#2b2a33" };
async function plateLabel(): Promise<THREE.Mesh> {
  await document.fonts.load(`600 40px ${FONTS.sign}`);
  return new Label([{ text: "I YAM 1", size: 330 }], 1.5, 0.42, plate).mesh;
}
/** The back of a tipper lorry, that comes backwards. Open at the top and to the front. It tips over its front lip, and that is where its origin is. */
async function scoop(): Promise<PosedModel<Poses["scoop"]>> {
  const { width, height, length, thick } = SCOOP;
  const tub = new Workbench("tipper")
    .add("paint", put(board(width, thick, length, 0.06), 0, thick / 2, -length / 2), TIPPER, 0.4)
    .add("paint", put(board(width, height, thick, 0.06), 0, height / 2, -length + thick / 2), TIPPER, 0.4);
  for (const side of [-1, 1]) {
    const cheek = new THREE.Shape([[0.1, 0], [length, 0], [length, height], [0.85, height], [0.1, 0.55]].map(([z, y]) => new THREE.Vector2(z, y)));
    tub.add("paint", put(cutOut(cheek, thick, 0.04), (side * (width - thick)) / 2 - thick / 2, 0, 0, { turn: Math.PI / 2 }), TIPPER, 0.4);
    // A rim on top, and ribs, as on the large ones.
    tub.add("paint", put(board(0.26, 0.14, length - 0.85, 0.05), side * (width / 2 - 0.06), height, -(length + 0.85) / 2), PAINT.orange, 0.4);
    for (const z of [-1.2, -2, -2.8]) tub.add("paint", put(board(0.12, height - 0.1, 0.16, 0.04), side * (width / 2 + 0.02), height / 2, z), PAINT.orange, 0.4);
  }
  tub.add("paint", put(board(width - 0.1, 0.14, 0.26, 0.05), 0, height, -length + 0.08), PAINT.orange, 0.4);
  const chassis = new Workbench("chassis").add("paint", put(board(width - 0.5, 0.5, 0.2, 0.06), 0, -0.36, -0.32), "#4b4a57", 0.4);
  for (const side of [-1, 1]) {
    chassis.add("paint", put(board(0.24, 0.3, length - 0.4, 0.05), side * 1.1, -0.2, -length / 2 - 0.15), "#4b4a57", 0.4);
    for (const [x, color] of [[2.2, PAINT.red], [1.66, PAINT.orange]] as const) {
      chassis.add("matt", put(turned(0.25, 0.25, 0.1, 18), side * x, -0.36, -0.19, { tilt: Math.PI / 2 }), "#2b2a33");
      chassis.add("gloss", put(plain(new THREE.SphereGeometry(0.2, 16, 8).scale(1, 1, 0.5)), side * x, -0.36, -0.14), color);
    }
    // Mud flaps, for the look of it.
    chassis.add("matt", put(board(0.85, 0.62, 0.05, 0.02), side * 1.95, -0.86, -0.42, { tilt: 0.1 }), "#2b2a33");
  }
  const [tray, under, number] = await Promise.all([tub.glue(), chassis.glue(), plateLabel()]);
  const object = new THREE.Group().add(tray, under);
  hinged(under, number, 0, -0.36, -0.21);
  return new PosedModel({ object, carries: hinged(tray, new THREE.Group(), 0, thick, -length / 2), joints: { tray }, poses: { level: {}, tipped: { tray: { tilt: 0.95 } } } });
}

/** A little more than the room is wide and deep: see `floor-plan.ts`. */
const LID = { width: 5.7, height: 0.5, length: 4.1, thick: 0.08 };
async function shopLabel(): Promise<THREE.Mesh> {
  await document.fonts.load(`600 40px ${FONTS.sign}`);
  return new Label([{ text: "SMALL SHOES", size: 130 }, { text: "1 PAIR   SIZE 27", size: 86 }], 1.3, 0.36, { background: "#fff4d8", ink: "#c4302a", border: "#c4302a" }).mesh;
}
/** The lid of a shoebox, open side down. Its origin is in the middle, level with its lower edge. */
async function lid(): Promise<PosedModel<Poses["lid"]>> {
  const { width, height, length, thick } = LID;
  const bench = new Workbench("lid").add("card", put(board(width, thick, length, 0.02, 1.8), 0, height - thick / 2, 0));
  for (const side of [-1, 1]) {
    bench.add("card", put(board(thick, height, length, 0.02, 1.8), (side * (width - thick)) / 2, height / 2, 0));
    bench.add("card", put(board(width, height, thick, 0.02, 1.8), 0, height / 2, (side * (length - thick)) / 2));
    // Folded over at the corners, and glued.
    for (const end of [-1, 1]) bench.add("card", put(cutOut(roundedShape(0.6, height - 0.08, 0.1), 0.03, 0.008), end * (width / 2 - 0.36), height / 2, side * (length / 2 + 0.004) - (side < 0 ? 0.03 : 0)), "#c08d50");
  }
  const brown = "#e9cf9d";
  const strip = new Workbench("tape").add("matt", put(board(0.62, 0.02, length + 0.05, 0.004), 0, 0.01, 0), brown);
  for (const side of [-1, 1]) strip.add("matt", put(board(0.62, height * 0.86, 0.02, 0.004), 0, -height * 0.43, side * (length / 2 + 0.02)), brown);
  const [object, tape, label] = await Promise.all([bench.glue(), strip.glue(), shopLabel()]);
  hinged(object, tape, 0, height, 0);
  hinged(object, label, -1.35, height / 2, length / 2 + 0.012);
  // Not quite nothing: a size of 0 has no normals.
  return new PosedModel({ object, carries: hinged(object, new THREE.Group(), 0, height, 0), joints: { tape }, poses: { loose: { tape: { size: [1, 1, 0.001] } }, taped: {} } });
}

export const TOYS = { pigeon, ball, magnet, scoop, lid };
