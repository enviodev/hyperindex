import * as THREE from "three";
import { smallOf } from "../cards/front.ts";
import { CARDS, type CardId } from "../collapse/cards.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Caller } from "../story/script.ts";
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
  constructor(quads: readonly Quad[], material: THREE.MeshStandardMaterial) {
    const [positions, normals, uvs]: [number[], number[], number[]] = [[], [], []];
    const point = new THREE.Vector3();
    for (const { cell: [left, top, right, bottom], matrix } of quads) for (const [x, y] of CORNERS) {
      positions.push(...point.set(x, y, 0).applyMatrix4(matrix).toArray());
      normals.push(...point.set(0, 0, 1).transformDirection(matrix).toArray());
      uvs.push(left + (right - left) * (x + 0.5), 1 - bottom + (bottom - top) * (y + 0.5));
    }
    const geometry = new THREE.BufferGeometry();
    for (const [name, numbers, size] of [["position", positions, 3], ["normal", normals, 3], ["uv", uvs, 2]] as const) geometry.setAttribute(name, new THREE.Float32BufferAttribute(numbers, size));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }
  /** Only the first few of them are there. */
  show(count: number): void {
    this.mesh.geometry.setDrawRange(0, count * CORNERS.length);
  }
}
export function paperMaterial(canvas: HTMLCanvasElement, glow: number): THREE.MeshStandardMaterial {
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: map, emissiveIntensity: glow });
  litByHalls(material);
  return material;
}

/** Metres of the card that somebody brings whom the Helpline has helped, and dots to a metre. */
const BROUGHT = { width: 0.72, height: 0.62, dots: 720, stick: 0.8 } as const;
const [CALLER_INK, CALLER_PAPER] = ["#33271d", "#fbf3df"];
/** Whoever has rung the Helpline, as a thing of theirs, in the middle of a picture that is 100 wide and 86 high. */
const CALLERS: Record<Caller, { word: string; draw(context: CanvasRenderingContext2D): void }> = {
  jar: {
    word: "JAR",
    draw(context) {
      filled(context, "#cfe6e6", () => context.roundRect(34, 16, 32, 42, 7));
      for (const [x, y] of [[42, 51], [51, 52], [59, 50], [46, 44], [55, 43]] as const) filled(context, "#e3b23c", () => context.ellipse(x, y, 5, 4.5, 0, 0, 7));
      filled(context, "#c8402f", () => context.roundRect(36, 9, 28, 9, 3));
    },
  },
  ticket: {
    word: "TICKET",
    draw(context) {
      filled(context, "#ee9aa8", () => {
        context.moveTo(18, 18);
        context.lineTo(82, 18);
        context.lineTo(82, 28);
        context.arc(82, 36, 8, -Math.PI / 2, Math.PI / 2, true);
        context.lineTo(82, 54);
        context.lineTo(18, 54);
        context.lineTo(18, 44);
        context.arc(18, 36, 8, Math.PI / 2, -Math.PI / 2, true);
        context.closePath();
      });
      for (const y of [29, 36, 43]) filled(context, CALLER_INK, () => context.rect(36, y - 1, y === 43 ? 18 : 28, 2));
    },
  },
  envelope: {
    word: "ENVELOPE",
    draw(context) {
      filled(context, "#b98a52", () => context.roundRect(20, 14, 60, 42, 3));
      context.beginPath();
      context.moveTo(21, 16);
      context.lineTo(50, 38);
      context.lineTo(79, 16);
      context.stroke();
      filled(context, "#efb52f", () => context.rect(64, 41, 11, 11));
    },
  },
};
function filled(context: CanvasRenderingContext2D, color: string, outline: () => void): void {
  context.beginPath();
  outline();
  context.fillStyle = color;
  context.fill();
  context.stroke();
}
/** The picture of a caller on a stick. Its origin is in the middle of the card, which looks along +z. */
export function cardOf(caller: Caller): THREE.Mesh {
  const { width, height, dots, stick } = BROUGHT;
  const canvas = document.createElement("canvas");
  // At the bottom of the canvas a strip in the paint of the stick.
  const strip = 12;
  [canvas.width, canvas.height] = [Math.round(width * dots), Math.round(height * dots) + strip];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#c99a62";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = CALLER_PAPER;
  context.fillRect(0, 0, canvas.width, canvas.height - strip);
  const { word, draw } = CALLERS[caller];
  context.save();
  context.scale(canvas.width / 100, canvas.width / 100);
  [context.strokeStyle, context.lineWidth, context.lineJoin] = [CALLER_INK, 2.4, "round"];
  draw(context);
  context.restore();
  context.fillStyle = CALLER_INK;
  context.textAlign = "center";
  context.font = `400 ${Math.round(canvas.width * 0.19)}px ${FONTS.hand}`;
  context.fillText(word, canvas.width / 2, canvas.width * 0.8);
  const top = (canvas.height - strip) / canvas.height;
  const { mesh } = new Quads([
    { cell: [0, 0, 1, top - 0.002], matrix: new THREE.Matrix4().makeScale(width, height, 1) },
    { cell: [0.1, top + 0.006, 0.9, 0.995], matrix: new THREE.Matrix4().makeTranslation(0, -(height + stick) / 2 + 0.05, -0.01).scale(new THREE.Vector3(0.035, stick, 1)) },
  ], paperMaterial(canvas, 0.16));
  mesh.name = `card of the ${caller}`;
  return mesh;
}

const CARD = { width: 194, height: 242, across: 5 };
const [WIDE, HIGH] = [1024, 768];

/** The cards that the player has found, in the order of the string in the room. */
export function drawCards(found: readonly CardId[]): { material: THREE.MeshStandardMaterial; cells: Cell[] } {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDE, HIGH];
  const context = canvas.getContext("2d")!;
  const material = paperMaterial(canvas, 0.14);
  const cells = CARDS.filter(({ id }) => found.includes(id)).map(({ id }, i): Cell => {
    const [x, y] = [(i % CARD.across) * (CARD.width + 8), Math.floor(i / CARD.across) * (CARD.height + 8)];
    context.fillStyle = "#fbf3df";
    context.fillRect(x, y, CARD.width, CARD.height);
    // Blank paper until it is there, and for as long as it can't be had.
    const picture = new Image();
    picture.onload = () => {
      context.drawImage(picture, x, y, CARD.width, CARD.height);
      material.map!.needsUpdate = true;
    };
    picture.src = smallOf(id);
    return [x / WIDE, y / HIGH, (x + CARD.width) / WIDE, (y + CARD.height) / HIGH];
  });
  return { material, cells };
}
