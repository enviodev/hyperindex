import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { roundedBox } from "../../world/toy-shapes.ts";
import { cord, plain, put, Workbench } from "../../world/workshop.ts";
import type { ToyModel } from "../toy-model.ts";

// Whoever wears one has a head like `HEAD`, on the y axis, so a mask that is only a front stands forward of it.
// Measured in metres.

/** The head every mask is made for. */
export const HEAD = { y: 0.076, radius: 0.08 };
export const INK = "#17110d";
/** Where the real one is black: the ink of the picture would be lost in anything darker. */
export const NEARLY_BLACK = "#2b2b2d";
/** Whiter than paint can be: the lamps in here are warm, and under them plain white is brown. */
export const WHITE = new THREE.Color(1.12, 1.3, 1.62);
const ROSY = "#f08f8a";

type Color = THREE.ColorRepresentation;
export type Where = readonly [x: number, y: number, z: number];
export type Turned = { tilt?: number; lean?: number; turn?: number };
type Stuff = Parameters<Workbench["add"]>[0];

export class MaskBench {
  private readonly bench: Workbench;
  /** What the next pieces are made of. */
  private stuff: Stuff = "paint";
  constructor(bench: Workbench) {
    this.bench = bench;
  }
  of(stuff: Stuff): this {
    this.stuff = stuff;
    return this;
  }
  add(geometry: THREE.BufferGeometry, color: Color, [x, y, z]: Where, how: Turned = {}): this {
    this.bench.add(this.stuff, put(geometry, x, y, z, how), color, 0.12);
    return this;
  }
  /** `around` is how many sides it has, and what it costs. */
  ball(size: number | Where, color: Color, at: Where, { around = 12, ...how }: Turned & { around?: number } = {}): this {
    const [x, y, z] = typeof size === "number" ? [size, size, size] : size;
    return this.add(plain(new THREE.SphereGeometry(1, around, Math.round(around * 0.65)).scale(x, y, z)), color, at, how);
  }
  slab(size: Where, color: Color, at: Where, how?: Turned, bevel = 0.006): this {
    return this.add(plain(roundedBox(...size, Math.min(bevel, ...size.map((side) => side * 0.45)))), color, at, how);
  }
  /** Too small for anybody to see its corners. */
  chip(size: Where, color: Color, at: Where, how?: Turned): this {
    return this.add(plain(new THREE.BoxGeometry(...size)), color, at, how);
  }
  drum(top: number, bottom: number, height: number, color: Color, at: Where, { sides = 18, ...how }: Turned & { sides?: number } = {}): this {
    return this.add(plain(new THREE.CylinderGeometry(top, bottom, height, sides)), color, at, how);
  }
  ring(radius: number, thick: number, color: Color, at: Where, { from = 0, part = 1, sides = 20, ...how }: Turned & { from?: number; part?: number; sides?: number } = {}): this {
    return this.add(plain(new THREE.TorusGeometry(radius, thick, 5, sides, Math.PI * 2 * part).rotateZ(Math.PI * 2 * from)), color, at, how);
  }
  string(points: readonly Where[], radius: number, color: Color, segments = 12): this {
    return this.add(cord(points, radius, segments), color, [0, 0, 0]);
  }
  /** Cut out of something thick and soft: its edge is round all the way from the front to the back. */
  cushion(outline: THREE.Shape, deep: number, color: Color, at: Where, { round = deep / 2, curve = 10, steps = 3, ...how }: Turned & { round?: number; curve?: number; steps?: number } = {}): this {
    const cut = new THREE.ExtrudeGeometry(outline, { depth: Math.max(0.0005, deep - round * 2), bevelSize: round, bevelOffset: -round, bevelThickness: round, bevelSegments: steps, curveSegments: curve }).translate(0, 0, round);
    return this.add(plain(toCreasedNormals(cut, 0.7)), color, at, how);
  }
  /** Dark, with one light in each. */
  eyes({ z, size = 0.0125, y = 0.065, apart = 0.068 }: { z: number; size?: number; y?: number; apart?: number }): this {
    for (const side of [-1, 1]) {
      const x = (side * apart) / 2;
      this.ball([size, size * 1.16, size * 0.42], INK, [x, y, z], { around: 14 }).ball([size * 0.36, size * 0.36, size * 0.14], "#fff", [x - size * 0.32, y + size * 0.44, z + size * 0.37], { around: 8 });
    }
    return this;
  }
  rosy(z: number, { apart = 0.104, y = 0.042, size = 0.012 } = {}): this {
    for (const side of [-1, 1]) this.ball([size, size * 0.78, size * 0.3], ROSY, [(side * apart) / 2, y, z], { turn: side * 0.35, around: 9 });
    return this;
  }
  smile([x, y, z]: Where, size: number, color: Color = INK, thick = size * 0.17): this {
    return this.ring(size, thick, color, [x, y, z], { from: 0.58, part: 0.34, sides: 14 });
  }
  glue(): Promise<THREE.Group> {
    return this.bench.glue();
  }
}

/** To one side, to the other, and still, when it is tapped: unless somebody asked for less motion. */
export function thatNods(group: THREE.Group, isStill: boolean): ToyModel {
  if (isStill) return { group };
  const seconds = 0.9;
  let age: number | null = null;
  return {
    group,
    trick: () => void (age ??= 0),
    update: (dt) => {
      if (age === null) return;
      age += dt;
      const t = Math.min(1, age / seconds);
      if (t === 1) age = null;
      group.rotation.z = Math.sin(t * Math.PI * 3) * 0.16 * (1 - t);
    },
  };
}
