import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { CardId } from "../collapse/cards.ts";
import { Hand, INK, type Point } from "../desktop/hand.ts";
import { canvasTexture, drawPlate } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { cord, cutOut, PAINT, plain, tapered, Workbench } from "../world/workshop.ts";
import { BACK, CEILING, HALF } from "./floor-plan.ts";
import { POSTER } from "./furniture.ts";

// The room has come down, and was built up again. One thing is not quite as it was, for every ending that somebody has seen.
// Nobody speaks of it, and nothing leads to it.

/** Puts one mark together. All of it is drawn or cut around the middle of the mark, which faces +z. */
interface Making {
  /** Something flat. `draw` has 100 units from its top to its bottom, and as many to a unit across. */
  flat(width: number, height: number, draw: (hand: Hand, width: number) => void, at?: { x?: number; y?: number; z?: number; turn?: number }): void;
  solid(geometry: THREE.BufferGeometry, color: string): void;
}
interface Mark {
  make(making: Making): void;
  at: readonly [x: number, y: number, z: number];
  /** Radians about x, about y, and in its own plane. */
  turn?: readonly [number, number, number];
  /** What it sits on, if that isn't a wall. It is meant to be on that, however near that is. */
  sitsOn?: "clock" | "window" | "phone-shelf" | "door-frame";
}

/** Metres that a flat mark is before the wall, so that neither shines through the other. The planks begin a little behind the wall's own place. */
const OFF = 0.004;
const UPPER = BACK - 0.003 + OFF;
const LOWER = BACK + OFF;
const SIDE = HALF + 0.003 - OFF;
const FACES_LEFT = -Math.PI / 2, FACES_RIGHT = Math.PI / 2;

const oval = (x: number, y: number, wide: number, high: number, rough = 0): Point[] => Array.from({ length: 25 }, (_, i) => {
  const angle = (i / 24) * Math.PI * 2, out = 1 + rough * Math.sin(angle * 7) * Math.sin(angle * 3 + 1);
  return [x + Math.cos(angle) * wide * out, y + Math.sin(angle) * high * out];
});
function stickingPlaster({ context }: Hand, x: number, y: number, long: number, turn: number): void {
  context.save();
  context.translate(x, y);
  context.rotate(turn);
  const strip = (width: number, height: number, color: string) => {
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(-width / 2, -height / 2, width, height, height * 0.42);
    context.fill();
  };
  strip(long, long * 0.32, "#b9775a");
  strip(long * 0.97, long * 0.28, "#e8ad88");
  strip(long * 0.34, long * 0.26, "#f7dfc4");
  context.fillStyle = "#c08663";
  for (const side of [-1, 1]) for (const step of [0, 1, 2]) for (const row of [-1, 0, 1]) context.fillRect(side * long * (0.24 + step * 0.075) - 1, row * long * 0.07 - 1, 2, 2);
  context.restore();
}
/** A duck, or a flower: whoever chose the paper couldn't decide. */
function onWallpaper(hand: Hand, x: number, y: number, isDuck: boolean): void {
  if (isDuck) hand.fill(oval(x, y + 1, 4.6, 2.9), INK.yellow, { step: 1.2 }).fill(oval(x + 3, y - 3, 2.5, 2.4), INK.yellow, { step: 1.2 }).fill([[x + 5, y - 3.6], [x + 8, y - 2.6], [x + 5, y - 1.8]], INK.orange, { step: 1 }).fill(oval(x + 3.6, y - 3.6, 0.5, 0.5), INK.ink, { step: 1 });
  else {
    hand.line([[x, y + 1], [x + 0.6, y + 5.5]], INK.green, 0.8);
    for (let i = 0; i < 5; i++) hand.fill(oval(x + Math.sin(i * 1.257) * 2, y - Math.cos(i * 1.257) * 2, 1.5, 1.5), INK.red, { step: 1 });
    hand.fill(oval(x, y, 1.1, 1.1), INK.yellow, { step: 1 });
  }
}

const PAWS = [[0.8, -0.9], [0.947, -0.71], [1.142, -0.57], [1.275, -0.37], [1.462, -0.22]] as const;
/** For every ending what it has left behind, and where. */
export const MENDED_IN_ROOM: Readonly<Record<CardId, Mark>> = {
  /** Beside the tin, on the wall that it brought down. */
  tin: { at: [-1.23, 0.835, LOWER], make: ({ flat }) => flat(0.15, 0.13, (hand, width) => (stickingPlaster(hand, width / 2, 50, 112, 0.62), stickingPlaster(hand, width / 2, 50, 112, -0.7))) },
  /** Rubbed too hard, and the gap between two planks drawn in again, a little beside where it was. */
  rubber: {
    at: [-0.415, 2.13, UPPER],
    make: ({ flat }) => flat(0.27, 0.19, (hand, width) => {
      hand.fill(oval(width / 2, 50, width * 0.48, 47, 0.05), "#fffbef", { step: 9, streak: "#fff", strength: 0.05 });
      hand.line([[width / 2 + 5, 4], [width / 2 + 9, 34], [width / 2 + 3, 62], [width / 2 + 8, 96]], INK.brown, 2.6);
      for (const [x, y, long] of [[24, 34, 22], [38, 66, 18], [96, 28, 20], [104, 60, 24], [84, 80, 16]] as const) hand.line([[x, y], [x + 3, y + long * 0.5], [x - 1, y + long]], "#d8a95c", 2);
    }),
  },
  /** Every single cat was let in. One of them has found out about ceilings. */
  cats: {
    at: [0, CEILING - 0.0045 - OFF, 0], turn: [Math.PI / 2, 0, 0],
    make: ({ flat }) => {
      for (const [i, [x, z]] of PAWS.entries()) flat(0.085, 0.085, (hand) => {
        hand.fill(oval(50, 66, 25, 20), PAINT.teal, { step: 7 });
        for (const [toe, high] of [[17, 40], [38, 22], [62, 22], [83, 40]] as const) hand.fill(oval(toe, high, 9.5, 13), PAINT.teal, { step: 6 });
      }, { x, y: z, turn: Math.PI + 0.75 + (i % 2 ? 0.16 : -0.16) });
    },
  },
  /** There is one for sale, too. */
  yams: {
    at: [2.05, 0.9, -1.133], sitsOn: "phone-shelf",
    make: ({ flat, solid }) => {
      flat(0.165, 0.085, (hand, width) => {
        hand.shape([[4, 50], [26, 6], [width - 4, 6], [width - 4, 94], [26, 94]], "#f4dca0", INK.ink, 3.4).round(20, 50, 6, INK.ink, null);
        hand.words("1,000,001", width / 2 + 11, 66, 44);
      }, { turn: -0.06 });
      solid(cord([[-0.066, 0.004, 0.002], [-0.05, 0.05, 0.004], [-0.03, 0.09, -0.002], [-0.028, 0.121, -0.004]], 0.0025, 8), "#fbf0d4");
    },
  },
  /** One was asked for. */
  twins: {
    at: [-SIDE, 1.37, 0.006], turn: [0, FACES_RIGHT, -0.052],
    make: ({ flat }) => flat(0.56, 0.415, ({ context }, width) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [POSTER.width, POSTER.height];
      drawPlate(canvas, [...POSTER.lines], POSTER.look);
      context.drawImage(canvas, 0, 0, width, 100);
    }),
  },
  doorman: {
    at: [HALF - 0.09 - OFF, 1.55, 0.71], turn: [0, FACES_LEFT, Math.PI / 2 + 0.14], sitsOn: "door-frame",
    make: ({ flat }) => flat(0.3, 0.075, (hand, width) => {
      hand.line([[6, 8], [width - 6, 8], [width - 6, 92], [6, 92], [6, 8]], INK.red, 9);
      hand.words("NOT TODAY", width / 2, 72, 66, INK.red, { bold: 0.06 });
    }),
  },
  /** Somebody gave it away. Everybody else's hang by the door. */
  robot: {
    at: [SIDE, 2.13, 0.88], turn: [0, FACES_LEFT, 0],
    make: ({ flat }) => flat(0.08, 0.15, (hand, width) => {
      const [middle, pale, edge] = [width / 2, "#fffdf4", "#a5803f"];
      hand.round(middle, 26, 19, pale, edge, 3).box(middle - 5, 44, 10, 50, pale, edge, 3).box(middle + 5, 76, 13, 7, pale, edge, 2.4).box(middle + 5, 88, 10, 6, pale, edge, 2.4);
      hand.fill(oval(middle + 2, 17, 4.6, 4.6), "#8d6a3c", { step: 2 }).fill(oval(middle, 14, 4, 4), "#3a332e", { step: 2 });
    }),
  },
  /** The only paper on these planks, and whoever hung it up had it the wrong way round. */
  words: {
    at: [1.985, 2.06, UPPER], turn: [0, 0, Math.PI + 0.012],
    make: ({ flat }) => flat(0.27, 1, (hand, width) => {
      const { context } = hand;
      const torn = Array.from({ length: 12 }, (_, i): Point => [width * (1 - i / 11), 98 + Math.sin(i * 2.4) * 1.1]);
      const paper: Point[] = [[0, 0.5], [width, 0.5], ...torn];
      hand.fill(paper, "#bfe0da", { step: 4, streak: "#fff", strength: 0.1 });
      context.save();
      context.beginPath();
      for (const [i, [x, y]] of paper.entries()) context[i ? "lineTo" : "moveTo"](x, y);
      context.clip();
      for (const x of [2.4, width - 2.4]) hand.line([[x, 0], [x, 100]], "#6fa9a6", 0.9);
      for (let row = 0; row < 8; row++) for (const column of [0, 1]) onWallpaper(hand, width * (0.3 + column * 0.38), 7 + row * 12.4 + column * 5, (row + column) % 2 === 0);
      context.restore();
    }),
  },
  /** Five more minutes. The hands stay where they always are. */
  snooze: {
    at: [-0.055, 2.445, BACK + 0.047], turn: [0, 0, 0.72], sitsOn: "clock",
    make: ({ solid }) => {
      const along = [[0, 0, 0], [0.003, 0.05, 0.003], [-0.016, 0.1, 0.008], [-0.062, 0.128, 0.014], [-0.104, 0.108, 0.02], [-0.122, 0.066, 0.024]] as const;
      const radius = [0.058, 0.052, 0.041, 0.03, 0.02, 0.012];
      for (let i = 1; i < along.length; i++) solid(tapered([along[i - 1]!, along[i]!], radius[i - 1]!, radius[i]!, { along: 1, sides: 12 }).scale(1, 1, 0.6), i % 2 ? PAINT.blue : "#fff6e2");
      solid(plain(new THREE.TorusGeometry(0.056, 0.012, 6, 18).rotateX(Math.PI / 2).scale(1, 1, 0.6)), "#fff6e2");
      solid(plain(new THREE.SphereGeometry(0.02, 10, 8).translate(-0.124, 0.05, 0.015)), PAINT.red);
    },
  },
  /** Nobody in the game is as large as whoever has lost it. */
  "stayed-up": {
    at: [-1.6, 1.223, BACK + 0.112], turn: [-0.2, 0, -0.5], sitsOn: "window",
    make: ({ solid }) => {
      const long = 0.3;
      const leaf = new THREE.Shape().moveTo(0, 0.03).bezierCurveTo(0.085, 0.07, 0.085, 0.19, 0, long).bezierCurveTo(-0.085, 0.19, -0.085, 0.07, 0, 0.03);
      /** It curls over at its tip. */
      const curled = (geometry: THREE.BufferGeometry) => {
        const position = geometry.getAttribute("position");
        for (let i = 0; i < position.count; i++) position.setZ(i, position.getZ(i) + 0.05 * Math.max(0, position.getY(i) / long) ** 2.5 + 2.2 * position.getX(i) ** 2);
        geometry.computeVertexNormals();
        return geometry;
      };
      solid(curled(cutOut(leaf, 0.005, 0.0015)), "#6f9c3f");
      solid(curled(cord([[0, 0, 0.004], [0, 0.1, 0.006], [0, 0.2, 0.006], [0, 0.285, 0.005]], 0.0035, 12)), "#a9c56a");
      for (const side of [-1, 1]) for (const y of [0.08, 0.13, 0.18]) solid(curled(cord([[0, y, 0.005], [side * 0.024, y + 0.022, 0.005], [side * 0.043, y + 0.05, 0.0045]], 0.002, 4)), "#a9c56a");
    },
  },
};

/** Dots to a metre: enough for whoever comes closer. */
const DOTS = 1100;
const PICTURE = { width: 1024, between: 6 };
/** One picture for everything flat, so that all of it is drawn at once. */
class OnePicture {
  private readonly pieces: { width: number; height: number; x: number; y: number; draw(hand: Hand, width: number): void }[] = [];
  private readonly shapes = { back: [] as THREE.BufferGeometry[], elsewhere: [] as THREE.BufferGeometry[] };
  private row = { x: 0, y: 0, high: 0 };

  /** Where in the picture it is drawn is known at once, and how high the picture is only in the end. */
  add(side: "back" | "elsewhere", width: number, height: number, draw: (hand: Hand, width: number) => void, place: THREE.Matrix4): void {
    const { row } = this;
    const [wide, high] = [Math.ceil(width * DOTS), Math.ceil(height * DOTS)];
    if (row.x + wide > PICTURE.width) Object.assign(row, { x: 0, y: row.y + row.high + PICTURE.between, high: 0 });
    this.pieces.push({ width: wide, height: high, x: row.x, y: row.y, draw });
    const shape = new THREE.PlaneGeometry(width, height).applyMatrix4(place);
    const uv = shape.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, row.x + uv.getX(i) * wide, row.y + (1 - uv.getY(i)) * high);
    this.shapes[side].push(shape);
    row.x += wide + PICTURE.between;
    row.high = Math.max(row.high, high);
  }
  meshes(): Partial<Record<"back" | "elsewhere", THREE.Mesh>> {
    if (this.pieces.length === 0) return {};
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [PICTURE.width, this.row.y + this.row.high];
    const context = canvas.getContext("2d")!;
    for (const [i, { width, height, x, y, draw }] of this.pieces.entries()) {
      context.save();
      context.beginPath();
      context.rect(x, y, width, height);
      context.clip();
      context.translate(x, y);
      context.scale(height / 100, height / 100);
      draw(new Hand(context, 40 + i), (width / height) * 100);
      context.restore();
    }
    const material = new THREE.MeshStandardMaterial({ map: canvasTexture(canvas), roughness: 0.95, alphaTest: 0.5 });
    litByHalls(material);
    return Object.fromEntries(Object.entries(this.shapes).filter(([, shapes]) => shapes.length > 0).map(([side, shapes]) => {
      const mesh = new THREE.Mesh(mergeGeometries(shapes)!, material);
      const uv = mesh.geometry.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / canvas.width, 1 - uv.getY(i) / canvas.height);
      mesh.receiveShadow = true;
      mesh.name = "mended";
      return [side, mesh];
    }));
  }
}

/** What is left of these endings: on the wall behind the desk, which can fall down again and takes it along, and everywhere else. */
export async function mendedInRoom(cards: readonly CardId[]): Promise<Record<"back" | "elsewhere", THREE.Group>> {
  const picture = new OnePicture();
  const bench = new Workbench("mended");
  for (const card of new Set(cards)) {
    const { make, at, turn = [0, 0, 0] } = MENDED_IN_ROOM[card];
    const place = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn, "YXZ")).setPosition(...at);
    const side = at[2] < BACK + 0.4 && Math.abs(at[0]) < SIDE - 0.1 ? "back" : "elsewhere";
    make({
      flat: (width, height, draw, { x = 0, y = 0, z = 0, turn = 0 } = {}) => picture.add(side, width, height, draw, place.clone().multiply(new THREE.Matrix4().makeRotationZ(turn).setPosition(x, y, z))),
      solid: (geometry, color) => void bench.add("felt", geometry.applyMatrix4(place), color),
    });
  }
  const [solid, flat] = [await bench.glue(), picture.meshes()];
  const group = (...parts: (THREE.Object3D | undefined)[]) => {
    const all = new THREE.Group();
    all.name = "mended";
    for (const part of parts) if (part) all.add(part);
    return all;
  };
  return { back: group(flat.back, ...solid.children), elsewhere: group(flat.elsewhere) };
}
