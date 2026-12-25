import * as THREE from "three";
import { canvasTexture } from "../engine/text.ts";
import { Crowd } from "./assets.ts";
import { litByHalls } from "./hall-light.ts";
import { fromAtlas, readable } from "./toys.ts";

interface CardSize {
  /** Pixels. */
  pixels: readonly [width: number, height: number];
  /** Metres. */
  size: readonly [width: number, height: number];
  columns: number;
  rows: number;
}

/** Small pieces of paper with writing on them. They share one picture, and get a place in it only while they can be seen. */
export class Cards<Owner extends object> {
  readonly crowd: Crowd;
  private readonly layout: CardSize;
  private readonly draw: (context: CanvasRenderingContext2D, owner: Owner, width: number, height: number) => void;
  private readonly context: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly owners: (Owner | null)[];
  private readonly shown = new Set<Owner>();
  private drew = false;

  constructor(layout: CardSize, draw: Cards<Owner>["draw"]) {
    this.layout = layout;
    this.draw = draw;
    const canvas = document.createElement("canvas");
    canvas.width = layout.columns * layout.pixels[0];
    canvas.height = layout.rows * layout.pixels[1];
    this.context = canvas.getContext("2d")!;
    this.texture = canvasTexture(canvas);
    this.owners = new Array<Owner | null>(layout.columns * layout.rows).fill(null);
    const material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.88, side: THREE.DoubleSide, envMapIntensity: 0.4 });
    // What is written can be read in a red room, too.
    material.defines = { ...material.defines, KEEPS_ITS_COLORS: "" };
    litByHalls(material);
    this.crowd = new Crowd({ parts: [{ geometry: new THREE.PlaneGeometry(...layout.size, 4, 1), material: readable(fromAtlas(material)) }] }, this.owners.length, true, 4);
  }
  /** Says who will be added next, so that everybody else's place is free. */
  begin(owners: Iterable<Owner>): void {
    this.shown.clear();
    for (const owner of owners) this.shown.add(owner);
    for (const [slot, owner] of this.owners.entries()) if (owner && !this.shown.has(owner)) this.owners[slot] = null;
    this.crowd.begin();
  }
  add(owner: Owner, matrix: THREE.Matrix4): void {
    const { columns, rows, pixels } = this.layout;
    let slot = this.owners.indexOf(owner);
    const place = (index: number) => [index % columns, Math.floor(index / columns)] as const;
    if (slot < 0) {
      slot = this.owners.indexOf(null);
      if (slot < 0) return;
      this.owners[slot] = owner;
      const [column, row] = place(slot);
      this.context.save();
      this.context.translate(column * pixels[0], row * pixels[1]);
      this.draw(this.context, owner, ...pixels);
      this.context.restore();
      this.drew = true;
    }
    const [column, row] = place(slot);
    this.crowd.add(matrix, undefined, [column / columns, 1 - (row + 1) / rows, 1 / columns, 1 / rows]);
  }
  end(): void {
    this.crowd.end();
    if (this.drew) this.texture.needsUpdate = true;
    this.drew = false;
  }
  /** What is written on them has changed. */
  redraw(): void {
    this.owners.fill(null);
  }
  dispose(): void {
    this.crowd.dispose();
    this.texture.dispose();
    for (const mesh of this.crowd.meshes) (mesh.material as THREE.Material).dispose();
  }
}
