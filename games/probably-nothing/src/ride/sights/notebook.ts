import * as THREE from "three";
import { FONTS } from "../../engine/text.ts";
import { board, cord, Label, PAINT, put, turned, Workbench } from "../../world/workshop.ts";

/** One page, in metres, and how far a line is from the one above it. */
const PAGE = { wide: 0.72, high: 0.98, above: 0.62 };
export const LINE = { high: 0.2, first: 0.32 };
const INK = "#2b2f8a";

/** An open exercise book as tall as a person, on an easel. Its middle fold is at x = 0, and it leans back a little. */
export function openNotebook(cover: string = PAINT.blue): Promise<THREE.Group> {
  const bench = new Workbench(`open notebook ${cover}`);
  const page = (geometry: THREE.BufferGeometry) => geometry.rotateX(-0.16).translate(0, PAGE.above + PAGE.high / 2, 0);
  for (const side of [-1, 1]) {
    const leaf = (geometry: THREE.BufferGeometry) => page(geometry.rotateY(-side * 0.1));
    bench.add("felt", leaf(put(board(PAGE.wide + 0.07, PAGE.high + 0.09, 0.05, 0.02), side * PAGE.wide * 0.5, 0, -0.05)), cover);
    bench.add("paper", leaf(put(board(PAGE.wide, PAGE.high, 0.07, 0.02, 3), side * PAGE.wide * 0.5, 0, 0)), "#fffdf4");
    for (let i = 0; i < 5; i++) bench.add("paper", leaf(put(board(PAGE.wide - 0.06, 0.01, 0.006, 0.002), side * PAGE.wide * 0.5, LINE.first - LINE.high * i - 0.09, 0.035)), "#a9cdec");
    bench.add("wood", put(board(0.08, 1.5, 0.07, 0.02), side * 0.5, 0.72, -0.16, { tilt: -0.12, lean: side * 0.1 }));
  }
  for (let i = 0; i < 7; i++) bench.add("felt", page(cord([[-0.05, 0, 0.03], [0, 0, 0.075], [0.05, 0, 0.03]], 0.013, 6).translate(0, -0.42 + i * 0.14, 0)), "#6a5a86");
  bench.add("wood", put(board(1.3, 0.07, 0.2, 0.02), 0, PAGE.above - 0.08, 0.07)).add("wood", put(board(0.08, 1.35, 0.07, 0.02), 0, 0.66, -0.42, { tilt: 0.2 }));
  return bench.glue();
}
/** Where something on a page is, in the space of the book. `x` runs from the fold, and `line` from the top. */
export function onPage(x: number, line: number, out = 0.05): THREE.Vector3 {
  const side = Math.sign(x) || 1;
  return new THREE.Vector3(x, LINE.first - LINE.high * line, out).applyAxisAngle(new THREE.Vector3(0, 1, 0), -side * 0.1).applyAxisAngle(new THREE.Vector3(1, 0, 0), -0.16).add(new THREE.Vector3(0, PAGE.above + PAGE.high / 2, 0));
}
/** Something in pencil, written from the left as far as it is told to. */
export class Written {
  readonly mesh: Label["mesh"];
  readonly wide: number;
  private readonly from: THREE.Vector3;
  private constructor(words: string, wide: number, from: THREE.Vector3, size: number) {
    [this.wide, this.from] = [wide, from];
    this.mesh = new Label([{ text: words, size: size, font: FONTS.hand, weight: 400 }], wide, LINE.high * 0.92, { background: "#fffdf4", ink: INK, align: "left" }, 0.05).mesh;
    this.mesh.geometry.translate(wide / 2, 0, 0);
    this.mesh.rotation.set(-0.16, from.x < 0 ? 0.1 : -0.1, 0);
    this.mesh.position.copy(from);
  }
  static async load(words: string, wide: number, page: -1 | 1, line: number, size = 150): Promise<Written> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    return new Written(words, wide, onPage(page < 0 ? -PAGE.wide + 0.05 : 0.06, line), size);
  }
  /** Returns where the point of the pencil is. */
  show(share: number): THREE.Vector3 {
    const { mesh, from, wide } = this;
    mesh.visible = share > 0.01;
    mesh.scale.x = Math.max(share, 0.01);
    mesh.material.map!.repeat.x = Math.max(share, 0.01);
    return from.clone().add(new THREE.Vector3(wide * share, 0, 0.02).applyEuler(mesh.rotation));
  }
}
/** Nearly a metre long, with its point at the origin and its rubber up. */
export function bigPencil(color: string = PAINT.yellow): Promise<THREE.Group> {
  const bench = new Workbench(`big pencil ${color}`);
  bench.add("gloss", put(turned(0.018, 0.002, 0.05, 6, 0.0005), 0, 0.025, 0), "#3d3a52").add("wood", put(turned(0.05, 0.018, 0.1, 6, 0.002), 0, 0.1, 0));
  bench.add("gloss", put(turned(0.05, 0.05, 0.55, 6, 0.004), 0, 0.425, 0), color).add("gloss", put(turned(0.054, 0.054, 0.06, 16, 0.006), 0, 0.73, 0), "#c9d3df");
  return bench.add("gloss", put(turned(0.048, 0.05, 0.08, 16, 0.02), 0, 0.8, 0), "#f0909c").glue();
}
