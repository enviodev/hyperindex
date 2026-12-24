import * as THREE from "three";
import type { LevelBlock } from "../../shared/types.ts";
import { clamp, Random } from "../engine/math.ts";
import { HALL_LENGTH, LAMP_HEIGHT } from "./hall-light.ts";
import { type Decal, decalCell, decalShape, glyphIndex } from "./prints.ts";
import { BEAMS, STRING, stringY, type PartId } from "./toys.ts";

// Where everything in one hall goes. The block's hash decides all of it, so a block always looks the
// same, and no two look alike.

/** Places along each side of a hall, where a shelf, a note or a hole can be. */
export const BAYS = 5;
export const bayZ = (bay: number) => 1.85 + bay * 2.3;
export interface Bay {
  side: -1 | 1;
  bay: number;
}
export const SHELF_X = 2.72;
/** The tops of the boards. Records stand on the middle two. */
export const SHELF_TOPS = [0.16, 0.72, 1.3, 1.88] as const;

export interface Placed {
  part: PartId;
  matrix: THREE.Matrix4;
  color: THREE.Color;
  /** What its material asks for: see `EXTRAS` in toys.ts. */
  extra: readonly number[];
}
/** Something that shines with the lamp of its hall, or with its strings. */
export interface Bulb {
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

interface Pose {
  turn?: number;
  tilt?: number;
  lean?: number;
  size?: number | readonly [x: number, y: number, z: number];
}
interface Finish {
  color?: THREE.ColorRepresentation;
  /** What is printed on a block. */
  glyph?: string;
  /** How worn paint is, 0 to 1. The hall's own damage if absent. */
  wear?: number;
}
interface Sticking extends Omit<Pose, "size"> {
  color?: THREE.ColorRepresentation;
  peeled?: boolean;
}

const euler = new THREE.Euler();
const quaternion = new THREE.Quaternion();
const position = new THREE.Vector3();
const scale = new THREE.Vector3();
export function poseMatrix(x: number, y: number, z: number, { turn = 0, tilt = 0, lean = 0, size = 1 }: Pose = {}): THREE.Matrix4 {
  if (typeof size === "number") scale.setScalar(size);
  else scale.set(...size);
  return new THREE.Matrix4().compose(position.set(x, y, z), quaternion.setFromEuler(euler.set(tilt, turn, lean, "YXZ")), scale);
}

export interface HallSite {
  data: LevelBlock;
  index: number;
  /** 0 at the start of the ride, 1 at its end. */
  along: number;
  /** The walls and the roof are somewhere else. */
  open: boolean;
  /** Has something on its shelf. */
  shelved: readonly Bay[];
  /** Has something in front of the wall, or belongs to somebody else. */
  taken: readonly Bay[];
}

const LEAST_WEAR = 0.12;
const isSame = (a: Bay, b: Bay) => a.bay === b.bay && a.side === b.side;
export class HallPlan {
  readonly placed: Placed[] = [];
  readonly bulbs: Bulb[] = [];
  readonly random: Random;
  readonly site: HallSite;
  /** 0 to 1. A full block has had more feet through it. */
  readonly damage: number;
  /** Where the face of the wall is. */
  readonly wall: number;
  /** Bays with a hole in the wall. */
  readonly holes: Bay[] = [];
  /** Bays where the wall has to stay flat, because something is on it. */
  readonly flat: Bay[] = [];
  private readonly start: number;
  private readonly free: Bay[] = [];

  constructor(site: HallSite, wall: number, damage: number) {
    this.site = site;
    this.wall = wall;
    this.random = new Random(`${site.data.hash}hall`);
    this.damage = clamp(damage + site.data.fullness * 0.3 + this.random.range(-0.15, 0.15), 0, 1);
    this.start = -site.index * HALL_LENGTH;
    this.flat.push(...site.shelved);
    for (let bay = 0; bay < BAYS; bay++) {
      for (const side of [-1, 1] as const) if (![...site.shelved, ...site.taken].some((other) => isSame(other, { side, bay }))) this.free.push({ side, bay });
    }
    this.random.shuffle(this.free);
  }

  /** `into` is how far into the hall it is, in metres. */
  put(part: PartId, x: number, y: number, into: number, { color = "#fff", glyph, wear = this.damage * 0.7 + LEAST_WEAR, ...pose }: Pose & Finish = {}): void {
    this.placed.push({ part, matrix: poseMatrix(x, y, this.start - into, pose), color: new THREE.Color(color), extra: [glyph ? glyphIndex(glyph) : -1, wear] });
  }
  /** `height` in metres. It faces whoever is coming, unless it is turned. */
  stick(decal: Decal, x: number, y: number, into: number, height: number, { color = "#fff", peeled = false, ...pose }: Sticking = {}): void {
    this.placed.push({
      part: peeled ? "peeledSticker" : "sticker",
      matrix: poseMatrix(x, y, this.start - into, { ...pose, size: [height * decalShape(decal), height, height] }),
      color: new THREE.Color(color),
      extra: decalCell(decal),
    });
  }
  /** On the face of the wall. `layer` counts up from the wall, for things on top of things. */
  stickOnWall(decal: Decal, side: number, y: number, into: number, height: number, { layer = 0, ...pose }: Sticking & { layer?: number } = {}): void {
    this.stick(decal, side * (this.wall - 0.02 - layer * 0.012), y, into, height, { turn: (-side * Math.PI) / 2, ...pose });
  }
  stickOnFloor(decal: Decal, x: number, y: number, into: number, height: number, turn: number): void {
    this.stick(decal, x, y, into, height, { tilt: -Math.PI / 2, turn });
  }

  /** An empty bay that nobody else will get. */
  takeBay(from = 0): Bay | undefined {
    const i = this.free.findIndex(({ bay }) => bay >= from);
    return i < 0 ? undefined : this.free.splice(i, 1)[0];
  }
  /** Two of them, one across from the other. */
  takeOpposite(): [Bay, Bay] | undefined {
    for (const left of this.free) {
      const right = this.free.find((other) => isSame(other, { bay: left.bay, side: 1 }));
      if (left.side > 0 || !right) continue;
      this.free.splice(this.free.indexOf(left), 1);
      this.free.splice(this.free.indexOf(right), 1);
      return [left, right];
    }
    return undefined;
  }
  get freeBays(): readonly Bay[] {
    return this.free;
  }
  isHole(side: number, into: number, y: number): boolean {
    return y < 2.6 && this.holes.some((hole) => hole.side === side && Math.abs(bayZ(hole.bay) - into) < 0.98);
  }
  isFlat(side: number, into: number): boolean {
    return this.flat.some((bay) => bay.side === side && Math.abs(bayZ(bay.bay) - into) < 1.1);
  }

  /** A colour that is nearly this one: no two pots of paint are the same. */
  shade(color: THREE.ColorRepresentation, amount = 0.06): THREE.Color {
    return new THREE.Color(color).offsetHSL(this.random.range(-0.012, 0.012), this.random.range(-1, 0.4) * amount, this.random.range(-1, 0.7) * amount * 0.7);
  }

  hangLamp(color: THREE.ColorRepresentation): void {
    this.put("lampshade", 0, LAMP_HEIGHT, HALL_LENGTH / 2, { turn: this.random.range(0, 6), tilt: this.random.range(-0.09, 0.09) * (1 + this.damage), color });
  }
  hangStrings(colors: readonly string[], wire: string): void {
    for (const side of [-1, 1]) {
      this.put("string", side * STRING.x, STRING.y, 0, { color: wire });
      for (let i = 0; i < STRING.bulbs; i++) {
        // One in a while has gone, and somebody has the rest of the packet.
        if (this.random.chance(this.damage * 0.08)) continue;
        const into = ((i + 0.5) / STRING.bulbs) * HALL_LENGTH;
        this.bulbs.push({
          matrix: poseMatrix(side * STRING.x, stringY(-into) - 0.06, this.start - into, { tilt: this.random.range(-0.35, 0.35), lean: this.random.range(-0.35, 0.35) }),
          color: new THREE.Color(this.random.pick(colors)),
        });
      }
    }
  }
  /** Pencils, for the roof to lie on. */
  layBeams(y: number, colors: readonly string[]): void {
    for (const beam of BEAMS) this.put("pencil", this.random.range(-0.15, 0.15), y, beam, { turn: this.random.range(-0.035, 0.035) + (this.random.chance(0.5) ? Math.PI : 0), color: this.random.pick(colors) });
  }
}
