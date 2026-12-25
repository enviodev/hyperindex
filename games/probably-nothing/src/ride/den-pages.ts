import * as THREE from "three";
import { smallOf } from "../cards/front.ts";
import { CARDS, type CardId } from "../collapse/cards.ts";
import { canvasTexture } from "../engine/text.ts";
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
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: map, emissiveIntensity: glow, envMapIntensity: 0.4 });
  litByHalls(material);
  return material;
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
