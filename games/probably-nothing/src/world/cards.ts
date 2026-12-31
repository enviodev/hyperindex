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
  /** The most strings that ever hold one of them. */
  strings?: number;
  /** Pixels of coloured edge along the top of each. A string is painted with that. */
  edge?: number;
}
/** What one of them shows. Those that nobody turns over have only the first. */
type Face = 0 | 1;
/** A plane that is drawn as a string: where it is, and the card whose edge it has the colour of. */
interface Tied<Owner> {
  owner: Owner;
  matrix: THREE.Matrix4;
}

/** Small pieces of paper with writing on them, on one side or on both. They share one picture, and each side gets a place in it only while the card can be seen. */
export class Cards<Owner extends object> {
  readonly crowd: Crowd;
  private readonly layout: CardSize;
  private readonly draw: (context: CanvasRenderingContext2D, owner: Owner, width: number, height: number, face: Face) => void;
  private readonly facesOf: (owner: Owner) => 1 | 2;
  private readonly context: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly sides: ({ owner: Owner; face: Face } | null)[];
  private readonly shown = new Set<Owner>();
  /** Which of the crowd each is. */
  private readonly numbers = new Map<Owner, number>();
  private readonly tied: (Tied<Owner> | null)[];
  private drew = false;

  constructor(layout: CardSize, draw: Cards<Owner>["draw"], facesOf: Cards<Owner>["facesOf"] = () => 1) {
    this.layout = layout;
    this.draw = draw;
    this.facesOf = facesOf;
    const canvas = document.createElement("canvas");
    canvas.width = layout.columns * layout.pixels[0];
    canvas.height = layout.rows * layout.pixels[1];
    this.context = canvas.getContext("2d")!;
    this.texture = canvasTexture(canvas);
    this.sides = new Array<null>(layout.columns * layout.rows).fill(null);
    this.tied = new Array<null>(layout.strings ?? 0).fill(null);
    const material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.88, side: THREE.DoubleSide });
    // What is written can be read in a red room, too.
    material.defines = { ...material.defines, KEEPS_ITS_COLORS: "" };
    litByHalls(material);
    this.crowd = new Crowd({ parts: [{ geometry: new THREE.PlaneGeometry(...layout.size, 4, 1), material: readable(fromAtlas(material)) }] }, this.sides.length + this.tied.length, true, 4);
  }
  /** Says who will be added next, so that everybody else's places are free. */
  begin(owners: Iterable<Owner>): void {
    this.shown.clear();
    this.numbers.clear();
    for (const owner of owners) this.shown.add(owner);
    for (const [slot, side] of this.sides.entries()) if (side && !this.shown.has(side.owner)) this.sides[slot] = null;
    this.crowd.begin();
  }
  add(owner: Owner, matrix: THREE.Matrix4, face: Face = 0): void {
    // Both sides at once: nobody waits for a picture in the middle of a turn.
    const slots = Array.from({ length: this.facesOf(owner) }, (_, side) => this.slotOf(owner, side as Face));
    const slot = slots[face];
    if (slot === undefined || slot < 0) return;
    this.numbers.set(owner, this.crowd.count);
    this.crowd.add(matrix, undefined, this.cellOf(slot));
  }
  end(): void {
    for (const string of this.tied) if (string && this.numbers.has(string.owner)) this.crowd.add(string.matrix, undefined, this.edgeOf(string.owner));
    this.crowd.end();
    if (this.drew) this.texture.needsUpdate = true;
    this.drew = false;
  }
  /** One of those that hang here has been moved or turned over, and hangs on a string now, or on none. Nothing is drawn or counted again. */
  show(owner: Owner, matrix: THREE.Matrix4, face: Face, string: THREE.Matrix4 | null = null): void {
    const at = this.numbers.get(owner);
    if (at === undefined) return;
    this.write(at, matrix, this.cellOf(this.slotOf(owner, face)));
    const before = this.tied.findIndex((one) => one?.owner === owner), free = before >= 0 ? before : this.tied.indexOf(null);
    if (string && free >= 0) this.tied[free] = { owner, matrix: string };
    else if (before >= 0) this.tied[before] = null;
    let count = this.numbers.size;
    for (const one of this.tied) if (one && this.numbers.has(one.owner)) this.write(count++, one.matrix, this.edgeOf(one.owner));
    this.crowd.count = count;
    this.crowd.end();
  }
  /** What is written on them has changed. */
  redraw(): void {
    this.sides.fill(null);
  }
  dispose(): void {
    this.crowd.dispose();
    this.texture.dispose();
    for (const mesh of this.crowd.meshes) (mesh.material as THREE.Material).dispose();
  }

  /** Where one side of it is in the picture. It is drawn if it hasn't been. Less than nothing: there is no room. */
  private slotOf(owner: Owner, face: Face): number {
    const known = this.sides.findIndex((side) => side?.owner === owner && side.face === face);
    if (known >= 0) return known;
    const slot = this.sides.indexOf(null);
    if (slot < 0) return slot;
    this.sides[slot] = { owner, face };
    const { columns, pixels } = this.layout;
    this.context.save();
    this.context.translate((slot % columns) * pixels[0], Math.floor(slot / columns) * pixels[1]);
    this.draw(this.context, owner, ...pixels, face);
    this.context.restore();
    this.drew = true;
    return slot;
  }
  private cellOf(slot: number): [left: number, bottom: number, wide: number, high: number] {
    const { columns, rows } = this.layout;
    return [(slot % columns) / columns, 1 - (Math.floor(slot / columns) + 1) / rows, 1 / columns, 1 / rows];
  }
  /** The middle of its coloured edge, away from whatever is beside that. */
  private edgeOf(owner: Owner): [left: number, bottom: number, wide: number, high: number] {
    const { edge = 0, pixels } = this.layout, [left, bottom, wide, high] = this.cellOf(this.slotOf(owner, 0));
    return [left + wide / 4, bottom + high * (1 - edge / 2 / pixels[1]), wide / 2, 0];
  }
  private write(at: number, matrix: THREE.Matrix4, cell: ArrayLike<number>): void {
    for (const mesh of this.crowd.meshes) {
      mesh.setMatrixAt(at, matrix);
      (mesh.geometry.getAttribute("aExtra") as THREE.InstancedBufferAttribute).set(cell, at * 4);
    }
  }
}
