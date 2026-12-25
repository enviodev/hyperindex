import * as THREE from "three";
import type { RideId } from "../together/lamp-list.ts";
import { CARDS, type CardId } from "../collapse/cards.ts";
import { smallOf } from "../cards/front.ts";
import { cat, duck, hamster } from "../collapse/drawn-things.ts";
import { Sheet } from "../collapse/wax.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";

/** Where a picture is on its canvas, in shares of it, from the top left. */
export type Cell = readonly [left: number, top: number, right: number, bottom: number];
export interface Quad {
  cell: Cell;
  matrix: THREE.Matrix4;
}

const CORNERS = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;
/** Sheets of paper that are drawn together. Each `matrix` puts a square of one metre, which looks along +z, where its sheet is. */
export class Quads {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly point = new THREE.Vector3();
  constructor(count: number, material: THREE.MeshStandardMaterial) {
    const geometry = new THREE.BufferGeometry();
    for (const [name, size] of [["position", 3], ["normal", 3], ["uv", 2]] as const) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * 6 * size), size));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }
  static of(quads: readonly Quad[], material: THREE.MeshStandardMaterial): Quads {
    const made = new Quads(quads.length, material);
    for (const [i, quad] of quads.entries()) made.set(i, quad);
    return made.done();
  }
  set(i: number, { cell: [left, top, right, bottom], matrix }: Quad): void {
    const { position, normal, uv } = this.mesh.geometry.attributes as Record<"position" | "normal" | "uv", THREE.BufferAttribute>;
    for (const [corner, [x, y]] of CORNERS.entries()) {
      const at = i * 6 + corner;
      position.setXYZ(at, ...this.point.set(x, y, 0).applyMatrix4(matrix).toArray());
      normal.setXYZ(at, ...this.point.set(0, 0, 1).transformDirection(matrix).toArray());
      uv.setXY(at, left + (right - left) * (x + 0.5), 1 - bottom + (bottom - top) * (y + 0.5));
    }
  }
  done(): this {
    for (const attribute of Object.values(this.mesh.geometry.attributes)) (attribute as THREE.BufferAttribute).needsUpdate = true;
    return this;
  }
}
export function paperMaterial(canvas: HTMLCanvasElement, glow: number): THREE.MeshStandardMaterial {
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: map, emissiveIntensity: glow, envMapIntensity: 0.4 });
  litByHalls(material);
  return material;
}

const PAGE = { width: 400, height: 300 };
/** One thing out of each ride, on a page of its own. */
const DRAWN: [RideId, (sheet: Sheet) => void][] = [
  ["genesis", (s) => s.box(90, 110, 220, 140, "brown", { width: 11 }).line([[160, 108], [165, 62], [235, 62], [240, 108]], "black", 14).box(90, 160, 220, 30, "yellow", { width: 8 }).dot(200, 176, 20)],
  ["dao", (s) => s.shape([[110, 215], [140, 180], [150, 100], [200, 60], [250, 100], [260, 180], [290, 215]], "yellow", { edge: "orange", width: 12, isLoose: false }).ball(200, 235, 24, 20, "orange").line([[60, 90], [85, 130]], "red", 11).line([[340, 90], [315, 130]], "red", 11)],
  ["kitties", (s) => cat(s, 200, 115, 135, "orange", { stripes: true })],
  ["defi", (s) => s.shape([[60, 170], [120, 95], [240, 80], [335, 130], [345, 175], [250, 215], [130, 225]], "orange", { edge: "brown", width: 11, isLoose: false }).line([[332, 128], [372, 92]], "green", 15).line([[334, 130], [382, 124]], "green", 15)],
  ["jpegs", (s) => s.box(80, 45, 240, 210, "yellow", { width: 12 }).box(115, 80, 170, 140, "sky", { width: 7 }).ball(200, 150, 38, 38, "red")],
  ["peg", (s) => s.ball(200, 150, 100, 100, "green", { isLoose: false, width: 12 }).write("1", 200, 200, 150, "white", { align: "center" })],
  ["merge", (s) => hamster(s, 200, 165, 92, "tan", { mood: "asleep" })],
  ["halt", (s) => duck(s, 195, 165, 95)],
  ["weekend", (s) => s.box(80, 100, 240, 145, "blue", { width: 12 }).line([[160, 98], [165, 58], [235, 58], [240, 98]], "black", 13).ball(200, 172, 40, 36, "red").line([[200, 136], [212, 112]], "green", 10)],
  ["letters", (s) => s.box(70, 75, 260, 160, "white", { edge: "black", width: 11 }).line([[72, 78], [200, 175], [328, 78]], "black", 10).ball(200, 178, 24, 24, "red")],
  ["head", (s) => s.box(55, 160, 85, 85, "red", { width: 10 }).box(155, 160, 85, 85, "blue", { width: 10 }).line([[262, 162], [285, 161]], "pencil", 9).line([[310, 161], [345, 162], [345, 185]], "pencil", 9).line([[345, 210], [345, 245], [320, 245]], "pencil", 9).line([[290, 245], [262, 245], [262, 220]], "pencil", 9).write("?", 303, 232, 90, "red", { align: "center" })],
  ["locks", (s) => s.ball(110, 150, 58, 58, "yellow", { isLoose: false, width: 13, edge: "orange" }).ball(110, 150, 20, 20, "white", { edge: "orange" }).line([[170, 150], [345, 150]], "orange", 24).line([[290, 155], [290, 200]], "orange", 20).line([[335, 155], [335, 190]], "orange", 20)],
];

/** What is on the back of the page: who holds it, in the words of somebody small. */
const BACKS: readonly (readonly [title: string, rest: string])[] = [
  ["THE FIRST ONE", "7 August 2015."],
  ["PAID NINE TIMES", "It keeps coming back."],
  ["STILL QUEUING", "The cats went first."],
  ["MY YAM", "It changed its mind again."],
  ["MY PICTURE", "Everybody has it."],
  ["A BIG PROMISE", "It went flat."],
  ["SWITCHED", "Light still on!"],
  ["MY TICKET", "It's for one duck."],
  ["MY LUNCH", "The bank's shut till Monday."],
  ["IT'S SEALED", "Pass it on. No peeking."],
  ["KEEPING UP", "There's always more."],
  ["A NEW LOCK", "Click."],
];

const SIZE = 1024;
const TALL = 1344;
const [ACROSS, WIDE, HIGH] = [4, 256, 192];
const CARD = { width: 97, height: 121 };
const cellAt = (x: number, y: number, width: number, height: number): Cell => [x / SIZE, y / TALL, (x + width) / SIZE, (y + height) / TALL];

export interface Pages {
  material: THREE.MeshStandardMaterial;
  /** In the order of the rides. */
  drawings: Cell[];
  /** What is on the back of each. */
  backs: Cell[];
  /** The player's own cards. */
  cards: Cell[];
}
export function drawPages(found: readonly CardId[]): Pages {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [SIZE, TALL];
  const context = canvas.getContext("2d")!;
  const drawings = DRAWN.map(([ride, draw], i) => {
    const sheet = new Sheet({ ...PAGE, scale: WIDE / PAGE.width, seed: `page of ${ride}` });
    draw(sheet);
    const [x, y] = [(i % ACROSS) * WIDE, Math.floor(i / ACROSS) * HIGH];
    context.drawImage(sheet.canvas(), x, y);
    return cellAt(x, y, WIDE, HIGH);
  });
  const material = paperMaterial(canvas, 0.14);
  const cards = CARDS.filter(({ id }) => found.includes(id)).map(({ id }, i) => {
    const [x, y] = [i * (CARD.width + 5), 3 * HIGH + 6];
    context.fillStyle = "#fbf3df";
    context.fillRect(x, y, CARD.width, CARD.height);
    // Blank paper until it is there, and for as long as it can't be had.
    const picture = new Image();
    picture.onload = () => {
      context.drawImage(picture, x, y, CARD.width, CARD.height);
      material.map!.needsUpdate = true;
    };
    picture.src = smallOf(id);
    return cellAt(x, y, CARD.width, CARD.height);
  });
  const backs = BACKS.map(([title, rest], i) => {
    const [x, y] = [(i % ACROSS) * WIDE, TALL - (3 - Math.floor(i / ACROSS)) * HIGH];
    context.fillStyle = "#fbf3df";
    context.fillRect(x, y, WIDE, HIGH);
    context.textAlign = "center";
    for (const [text, up, size, color] of [[title, 84, 60, "#b8372a"], [rest, 142, 44, "#241a12"]] as const) {
      context.font = `400 ${size}px ${FONTS.hand}`;
      context.fillStyle = color;
      context.fillText(text, x + WIDE / 2, y + up, WIDE - 20);
    }
    return cellAt(x, y, WIDE, HIGH);
  });
  return { material, drawings, backs, cards };
}
