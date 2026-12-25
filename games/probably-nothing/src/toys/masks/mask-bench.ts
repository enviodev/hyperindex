import * as THREE from "three";
import { roundedBox } from "../../world/toys.ts";
import { cord, crumb, plain, put, Workbench } from "../../world/workshop.ts";
import { MASK_EYES, type ToyModel } from "../toy-model.ts";

// Whoever wears one has a head like `HEAD`, on the y axis, so a mask that is only a front stands forward of it.
// Everything is fat, round and wide-eyed. Measured in metres.

/** The head every mask is made for. */
export const HEAD = { y: 0.076, radius: 0.08 };
export const INK = "#17110d";
export const WHITE = "#fffaf0";
export const ROSY = "#f08f8a";

type Color = THREE.ColorRepresentation;
export type Where = readonly [x: number, y: number, z: number];
export type Turned = { tilt?: number; lean?: number; turn?: number };
type Stuff = Parameters<Workbench["add"]>[0];

export class MaskBench {
  private readonly bench: Workbench;
  /** What the next pieces are made of. */
  stuff: Stuff = "paint";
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
  drum(top: number, bottom: number, height: number, color: Color, at: Where, { sides = 18, isOpen = false, ...how }: Turned & { sides?: number; isOpen?: boolean } = {}): this {
    return this.add(plain(new THREE.CylinderGeometry(top, bottom, height, sides, 1, isOpen)), color, at, how);
  }
  ring(radius: number, thick: number, color: Color, at: Where, { from = 0, part = 1, sides = 20, ...how }: Turned & { from?: number; part?: number; sides?: number } = {}): this {
    return this.add(plain(new THREE.TorusGeometry(radius, thick, 5, sides, Math.PI * 2 * part).rotateZ(Math.PI * 2 * from)), color, at, how);
  }
  string(points: readonly Where[], radius: number, color: Color, segments = 12): this {
    return this.add(cord(points, radius, segments), color, [0, 0, 0]);
  }
  /** Cotton wool, or anything else that isn't quite round. */
  puff(radius: number, color: Color, at: Where, seed: number): this {
    return this.add(crumb(radius, seed), color, at);
  }
  /** Large, black and wet, with a light in them. `look` is how far they are turned to a side. */
  eyes({ z, size = 0.017, look = 0, up = 0, white = 0, apart = MASK_EYES.apart }: { z: number; size?: number; look?: number; up?: number; /** How much larger the white round it is, or none. */ white?: number; apart?: number }): this {
    const before = this.stuff;
    this.stuff = "paint";
    for (const side of [-1, 1]) {
      const [x, y] = [(side * apart) / 2, MASK_EYES.y];
      if (white) this.ball([size * white, size * white, size * 0.5], WHITE, [x, y, z - size * 0.1], { around: 14 });
      const [px, py, pz] = [x + look * size * 0.5, y + up * size * 0.5, z + (white ? size * 0.28 : 0)];
      this.ball([size, size * 1.16, size * 0.42], INK, [px, py, pz], { around: 12 });
      this.ball([size * 0.36, size * 0.36, size * 0.14], "#fff", [px - size * 0.32, py + size * 0.44, pz + size * 0.37], { around: 7 });
      this.ball([size * 0.17, size * 0.17, size * 0.1], "#fff", [px + size * 0.34, py - size * 0.42, pz + size * 0.36], { around: 6 });
    }
    this.stuff = before;
    return this;
  }
  rosy(z: number, { apart = 0.104, y = 0.042, size = 0.012 } = {}): this {
    for (const side of [-1, 1]) this.ball([size, size * 0.78, size * 0.3], ROSY, [(side * apart) / 2, y, z], { turn: side * 0.35, around: 9 });
    return this;
  }
  smile([x, y, z]: Where, size: number, color: Color = INK, thick = size * 0.17): this {
    return this.ring(size, thick, color, [x, y, z], { from: 0.58, part: 0.34, sides: 9 });
  }
  /** All of it a little smaller, if it came out too wide. */
  async glue(size = 1): Promise<THREE.Group> {
    const group = await this.bench.glue();
    if (size !== 1) group.traverse((part) => part instanceof THREE.Mesh && part.geometry.scale(size, size, size));
    return group;
  }
}

/** What a mask does with itself when it is tapped, unless somebody asked for less motion: `pose` gets 0 to 1 on the way there and back again, and 0 at the end. */
export function thatDoes(group: THREE.Group, isStill: boolean, seconds: number, pose: (t: number) => void): ToyModel {
  if (isStill) return { group };
  let age: number | null = null;
  return {
    group,
    trick: () => void (age ??= 0),
    update: (dt) => {
      if (age === null) return;
      age += dt;
      const t = Math.min(1, age / seconds);
      if (t === 1) age = null;
      pose(t % 1);
    },
  };
}
/** To one side, to the other, and still. */
export const thatNods = (group: THREE.Group, isStill: boolean): ToyModel => thatDoes(group, isStill, 0.9, (t) => (group.rotation.z = Math.sin(t * Math.PI * 3) * 0.16 * (1 - t)));
