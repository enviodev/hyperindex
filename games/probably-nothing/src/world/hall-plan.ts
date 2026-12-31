import * as THREE from "three";
import type { LevelBlock } from "../../shared/types.ts";
import { clamp, Random } from "../engine/math.ts";
import type { Board } from "./forest-plants.ts";
import { HALL_LENGTH, LAMP_HEIGHT } from "./hall-light.ts";
import { type Decal, decalCell, decalShape, glyphIndex, isOnlyInk } from "./prints.ts";
import { beamOf, type Sunbeams } from "./sunbeams.ts";
import { BEAMS, STRING, stringY, type PartId } from "./toys.ts";

// Where everything in one hall goes. The block's hash decides all of it, so a block always looks the
// same, and no two look alike.

/** Places along each side of a hall, where a shelf, a note or a hole can be. */
export const BAYS = 5;
export const bayZ = (bay: number) => 1.85 + bay * 2.3;
export interface Bay {
  side: -1 | 1;
  bay: number;
  /** Metres behind the middle of it, for the middle of what hangs there: see src/world/what-hangs.ts. */
  behind?: number;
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
  /** Nothing of its own that could fall: words on a book, a crack in a wall. */
  isOnlyInk?: boolean;
}
/** Something that shines with the lamp of its hall, or with its strings. */
export interface Bulb {
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

/** A hole to the outside, in line space. Its middle is where the face of the wall is. */
export interface Opening {
  hall: number;
  /** 0 is the roof. */
  side: -1 | 0 | 1;
  x: number;
  y: number;
  z: number;
  /** Along the line. */
  width: number;
  /** Up. In the roof: across the line. */
  height: number;
  /** What may grow in through it: see forest-plants.ts. */
  inside?: { ivy: number; floor: boolean };
  /** What shuts the wall behind the fronts beside it: see forest-plants.ts. */
  boards?: Board[];
}
export interface Showpiece {
  side: -1 | 1;
  into: number;
  y: number;
  /** How tall something here may be. */
  height: number;
}
/** The part of the wall that the front of something takes, in metres into its hall. */
export interface BuiltIn {
  from: number;
  to: number;
  /** How high it reaches, from the floor. */
  up: number;
  /** How far behind the face of the wall it reaches. */
  deep: number;
}
interface Hole {
  side: -1 | 1;
  into: number;
  y: number;
  width: number;
  height: number;
  /** How far behind the face of the wall it has been cut, where that is only in front of the real one. */
  behind?: number;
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
  /** It is one of a word, which somebody who looks back would read backwards. */
  isBackBare?: boolean;
  /** How worn paint is, 0 to 1. The hall's own damage if absent. */
  wear?: number;
}
interface Sticking extends Omit<Pose, "size"> {
  color?: THREE.ColorRepresentation;
  /** On something that has been put up askew: where that is, as `put` said. Then the place is counted from its middle, and `into` goes away from whoever is coming. */
  on?: THREE.Matrix4;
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

/** A tag on a record, in metres. Its bulb is above the end of it that is nearest to the shelf. */
export const TAG = { width: 0.75, height: 0.247, turn: Math.PI / 2 - 0.62, tilt: -0.18, bulb: 0.028 };
/** Where a tag and its bulb go: all of it before the edge of the shelf or the wall at `front`, or its first word is inside of that. */
export function tagBefore(front: number, side: -1 | 1, y: number, z: number, lean: number): { tag: THREE.Matrix4; bulb: THREE.Matrix4 } {
  const pose = { turn: -side * TAG.turn, tilt: TAG.tilt, lean };
  const reach = new THREE.Vector3();
  const turned = poseMatrix(0, 0, 0, pose);
  const deep = Math.max(...[-1, 1].flatMap((right) => [-1, 1].map((up) => side * reach.set((right * TAG.width) / 2, (up * TAG.height) / 2, 0).applyMatrix4(turned).x)));
  return { tag: poseMatrix(side * (front - deep - 0.01), y, z, pose), bulb: poseMatrix(side * (front + TAG.bulb), y + TAG.height / 2 + TAG.bulb * 1.7, z + (TAG.width / 2) * Math.sin(TAG.turn)) };
}

export interface HallSite {
  data: LevelBlock;
  index: number;
  /** The one before it shows another year, and so does the wagon's screen until it is in here. */
  startsAnotherYear?: boolean;
  /** 0 at the start of the ride, 1 at its end. */
  along: number;
  /** The walls and the roof are somewhere else. */
  open: boolean;
  /** No jokes from here on. */
  quiet: boolean;
  /** Something is going to happen here, and needs the room beside the track. */
  claimed: boolean;
  /** Somebody walks beside the track here. */
  walked: boolean;
  /** Where something is played, which has the floor to itself. */
  scenes?: readonly (-1 | 1)[];
  /** The wall that the sun is behind. */
  sunny: -1 | 1;
  /** Has something on its shelf. `free` is the board in the middle that toys may stand on: none under a tag. */
  shelved: readonly (Bay & { free?: 1 | 2 })[];
  /** Kept for what has to be seen in this hall. */
  kept: readonly Bay[];
  /** Has something in front of the wall, or belongs to somebody else. */
  taken: readonly Bay[];
  /** The player has brought this place down once, and it has been mended since: see src/collapse/mended.ts. */
  isMended?: boolean;
}

/** A front stands on the floor, and leaves that alone. */
const FLOOR_IS_UNDER = 0.1;
/** Metres that a block may stand out of the wall and still be one of it, and how long it can be at most. */
const [IN_THE_WALL, LONGEST_PIECE] = [0.12, 2.2];
/** From the back of a front to the board behind it. */
const BEHIND_A_FRONT = 0.05;
/** How far past both ends of that board, and behind it, nothing grows: a look along the wall goes in beside it. */
const CLEAR_OF_A_BOARD = { along: 0.5, behind: 0.13 };
/** What a scene in the middle of a hall is in front of, and what would be in front of the scene. */
export const SCENE_BAYS: readonly number[] = [1, 2, 3];

/** Where the floor beside the track starts, and how much of it is left alone for a job, or for whoever walks there. */
export const FLOOR_FROM = { usually: 1.06, claimed: 1.72, walked: 2.15 };
export const floorFrom = ({ walked, claimed }: Pick<HallSite, "walked" | "claimed">): number => (walked ? FLOOR_FROM.walked : claimed ? FLOOR_FROM.claimed : FLOOR_FROM.usually);
/** As high as a door has to be for a train of this size. */
const DOOR = { y: 1.3, width: 1.95, height: 2.6 };
/** How many halls it has. */
const SHORTEST_RIDE = 8;
const LEAST_WEAR = 0.12;
const isSame = (a: Bay, b: Bay) => a.bay === b.bay && a.side === b.side;
export const isAmong = (bays: readonly Bay[], bay: Bay) => bays.some((other) => isSame(other, bay));
export class HallPlan {
  readonly placed: Placed[] = [];
  readonly bulbs: Bulb[] = [];
  /** How far the tops of the walls lean in, in metres. */
  lean = 0;
  readonly random: Random;
  readonly site: HallSite;
  /** 0 to 1. A full block has had more feet through it. */
  readonly damage: number;
  /** Where the face of the wall is. */
  readonly wall: number;
  readonly openings: Opening[] = [];
  /** Its roof has the kind of hole that a roof like this gets. */
  hasTornRoof = false;
  /** Bays where the wall has to stay flat, because something is on it. */
  readonly flat: Bay[] = [];
  /** How much of the day gets in. It goes round in fours, so a hall that blazes has calmer ones on both sides. */
  readonly sunshine: "blazing" | "ordinary" | "calm";
  /** How wide the beam is that it has to have, across the line. */
  readonly beam: Sunbeams;
  readonly start: number;
  private readonly free: Bay[] = [];
  private readonly doorAt: (bay: number) => number | null;
  /** Its walls are cloth, and there is no room behind them. */
  readonly isRound: boolean;

  /** `doorAt` says where in a bay a wall like this can have a door, if it can. */
  constructor(site: HallSite, { wall, damage, doorAt, isRound = false, beams = "usual" }: { wall: number; damage: number; doorAt: (bay: number) => number | null; isRound?: boolean; beams?: Sunbeams }) {
    this.site = site;
    this.wall = wall;
    this.isRound = isRound;
    this.doorAt = doorAt;
    this.random = new Random(`${site.data.hash}hall`);
    this.damage = clamp(damage + site.data.fullness * 0.3 + this.random.range(-0.15, 0.15), 0, 1);
    this.sunshine = (["ordinary", "blazing", "ordinary", "calm"] as const)[site.index % 4]!;
    this.beam = beamOf(beams, this.sunshine);
    this.start = -site.index * HALL_LENGTH;
    this.flat.push(...site.shelved, ...site.kept, ...site.taken);
    this.unshown = [...site.kept];
    for (let bay = 0; bay < BAYS; bay++) {
      for (const side of [-1, 1] as const) if (!isAmong([...site.shelved, ...site.kept, ...site.taken], { side, bay })) this.free.push({ side, bay });
    }
    this.random.shuffle(this.free);
  }

  /** All of it, so far back along the line. */
  move(back: number): void {
    const move = new THREE.Matrix4().makeTranslation(0, 0, back);
    for (const { matrix } of [...this.placed, ...this.bulbs]) matrix.premultiply(move);
    for (const opening of this.openings) opening.z += back;
  }
  /** `into` is how far into the hall it is, in metres. */
  put(part: PartId, x: number, y: number, into: number, { color = "#fff", glyph, isBackBare = false, wear = this.damage * 0.7 + LEAST_WEAR, ...pose }: Pose & Finish = {}): THREE.Matrix4 {
    const matrix = poseMatrix(x, y, this.start - into, pose);
    this.placed.push({ part, matrix, color: new THREE.Color(color), extra: [glyph ? glyphIndex(glyph) + (isBackBare ? 0.25 : 0) : -1, wear] });
    return matrix;
  }
  /** `height` in metres. It faces whoever is coming, unless it is turned. */
  stick(decal: Decal, x: number, y: number, into: number, height: number, { color = "#fff", on, ...pose }: Sticking = {}): void {
    const matrix = poseMatrix(x, y, (on ? 0 : this.start) - into, { ...pose, size: [height * decalShape(decal), height, height] });
    this.placed.push({
      part: "sticker",
      matrix: on ? matrix.premultiply(on) : matrix,
      color: new THREE.Color(color),
      extra: decalCell(decal),
      isOnlyInk: isOnlyInk(decal),
    });
  }
  /** How far the wall comes in at this height. */
  leansIn(y: number): number {
    return this.lean * clamp(y / 3.9, 0, 1) ** 1.6;
  }
  /** On the face of the wall. `layer` counts up from the wall, for things on top of things. */
  stickOnWall(decal: Decal, side: number, y: number, into: number, height: number, { layer = 0, ...pose }: Sticking & { layer?: number } = {}): void {
    this.stick(decal, side * (this.wall - 0.02 - layer * 0.012 - this.leansIn(y + height / 2)), y, into, height, { turn: (-side * Math.PI) / 2, ...pose });
  }
  stickOnFloor(decal: Decal, x: number, y: number, into: number, height: number, turn: number): void {
    this.stick(decal, x, y, into, height, { tilt: -Math.PI / 2, turn });
  }

  /** The one of a ride's `all` that is in this hall, if it has one: they are spread over the first eight, and none is there twice. */
  only<T>(all: readonly T[]): T | undefined {
    const every = Math.max(1, Math.floor(SHORTEST_RIDE / all.length));
    return this.site.index % every === 0 ? all[this.site.index / every] : undefined;
  }
  /** An empty bay that nobody else will get. */
  takeBay(from = 0, side?: -1 | 1): Bay | undefined {
    const isFree = ({ bay }: Bay) => bay >= from;
    const there = this.free.findIndex((bay) => isFree(bay) && bay.side === side);
    const i = there < 0 ? this.free.findIndex(isFree) : there;
    return i < 0 ? undefined : this.free.splice(i, 1)[0];
  }
  get freeBays(): readonly Bay[] {
    return this.free;
  }
  /** Whether a hole high in the wall would be behind something to be read or looked at. A scene has light over it on purpose, so that everybody looks there. */
  isBehindWriting(side: -1 | 1, into: number, width: number): boolean {
    const hasScene = this.site.scenes?.includes(side);
    return this.isShown(side, into) || this.site.taken.some((bay) => bay.side === side && !(hasScene && SCENE_BAYS.includes(bay.bay)) && Math.abs(bayZ(bay.bay) - into) < width / 2 + 0.55);
  }
  /** Which wall gets a hole. Those on the other side only show the wood. */
  sideForHole(): -1 | 1 {
    return this.random.chance(this.sunshine === "ordinary" ? 0.75 : 0.95) ? this.site.sunny : this.site.sunny === 1 ? -1 : 1;
  }
  cut({ side, into, y, width, height, behind = 0 }: Hole): void {
    this.openings.push({ hall: this.site.index, side, x: side * (this.wall + behind), y, z: this.start - into, width, height, ...(this.isRound ? { inside: { ivy: 0, floor: true } } : {}) });
  }
  cutRoof(x: number, y: number, into: number, along: number, across: number): void {
    this.openings.push({ hall: this.site.index, side: 0, x, y, z: this.start - into, width: along, height: across });
  }
  /** Finds room for a door and cuts it. */
  cutDoor(side?: -1 | 1): { side: -1 | 1; into: number } | null {
    for (const bay of this.free) {
      const into = this.doorAt(bay.bay);
      if (into === null || (side && bay.side !== side)) continue;
      this.free.splice(this.free.indexOf(bay), 1);
      this.cut({ side: bay.side, into, ...DOOR });
      return { side: bay.side, into };
    }
    return null;
  }
  /** Two doors, one across from the other. */
  cutDoors(): number | null {
    for (const left of this.free) {
      const right = this.free.find((other) => isSame(other, { bay: left.bay, side: 1 }));
      const into = this.doorAt(left.bay);
      if (left.side > 0 || !right || into === null) continue;
      for (const bay of [left, right]) {
        this.free.splice(this.free.indexOf(bay), 1);
        this.cut({ side: bay.side, into, ...DOOR });
      }
      return into;
    }
    return null;
  }
  private readonly unshown: Bay[];
  private readonly showpieces: Showpiece[] = [];
  /** The next place that was kept for something to be seen, on the side that it has to be on if it matters, and as far behind the middle of its bay as it wants. */
  showpiece(side?: -1 | 1, behind = 0): Showpiece {
    const i = this.unshown.findIndex((bay) => !side || bay.side === side);
    const bay = this.unshown.splice(i, 1)[0];
    if (i < 0 || !bay) throw new Error(`Hall ${this.site.index} has nowhere left to show anything.`);
    const spot = { side: bay.side, into: bayZ(bay.bay) + behind, y: 1.85, height: 1.1 };
    this.showpieces.push(spot);
    return spot;
  }
  /** Whether there is something here that a hole would spoil. */
  isShown(side: number, into: number): boolean {
    return this.showpieces.some((spot) => spot.side === side && Math.abs(spot.into - into) < 1.6);
  }
  /** Whether a hole of this width would be behind something that hangs or stands here already. */
  isTaken(side: number, into: number, width: number): boolean {
    return this.site.taken.some((bay) => bay.side === side && Math.abs(bayZ(bay.bay) - into) < width / 2 + 0.95);
  }
  /** Whether a hole goes through the wall here, or within `margin` metres of here. */
  isHole(side: number, into: number, y: number, margin = 0): boolean {
    return this.openings.some((hole) => hole.side === side && Math.abs(this.start - hole.z - into) < hole.width / 2 + margin && Math.abs(hole.y - y) < hole.height / 2 + margin);
  }
  doorNear(side: number, into: number): boolean {
    return this.openings.some((hole) => hole.side === side && hole.height === DOOR.height && Math.abs(this.start - hole.z - into) < 0.95);
  }
  /** Keeps the daylight out behind a wall, apart from through its holes. `top` may differ along it. */
  boardUp(side: -1 | 1, x: number, top: (into: number) => number, color: THREE.ColorRepresentation): void {
    const holes = this.openings.filter((hole) => hole.side === side).map((hole) => ({ from: this.start - hole.z - hole.width / 2, to: this.start - hole.z + hole.width / 2, low: hole.y - hole.height / 2, high: hole.y + hole.height / 2 }));
    const cuts = [...new Set([...Array.from({ length: 11 }, (_, i) => i * 1.3), ...holes.flatMap(({ from, to }) => [from, to])])].filter((into) => into >= 0 && into <= HALL_LENGTH + 0.01).sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const [from, to] = [cuts[i - 1]!, cuts[i]!];
      if (to - from < 0.01) continue;
      const middle = (from + to) / 2;
      let floor = 0;
      const across = holes.filter((hole) => hole.from < middle && hole.to > middle).sort((a, b) => a.low - b.low);
      for (const { low, high } of [...across, { low: top(middle), high: 0 }]) {
        if (low - floor > 0.02) this.put("board", side * x, (low + floor) / 2, middle, { size: [1, low - floor, to - from + 0.02], color });
        floor = Math.max(floor, high);
      }
    }
  }
  /** Takes away every piece of the wall that a front stands in, and shuts what is left open behind it with one board. The blocks beside it are its frame. `boxOf` is how large a part is, before it is put anywhere. */
  buildIn({ from, to, up, deep }: BuiltIn, side: -1 | 1, color: THREE.ColorRepresentation, boxOf: (part: PartId) => THREE.Box3 | null): void {
    const front = new THREE.Box3(new THREE.Vector3(this.wall + 0.001, FLOOR_IS_UNDER, this.start - to), new THREE.Vector3(this.wall + deep, up, this.start - from));
    const gone = new THREE.Box3();
    const boxes = this.placed.map(({ part, matrix }) => {
      const box = boxOf(part)?.clone().applyMatrix4(matrix);
      // As if it stood on the right.
      return box && side < 0 ? new THREE.Box3(new THREE.Vector3(-box.max.x, box.min.y, box.min.z), new THREE.Vector3(-box.min.x, box.max.y, box.max.z)) : box;
    });
    const isOfTheWall = ({ min, max }: THREE.Box3) => min.x > this.wall - IN_THE_WALL && max.z - min.z < LONGEST_PIECE;
    const kept = this.placed.filter((_, i) => {
      const box = boxes[i];
      if (!box || !isOfTheWall(box) || !box.intersectsBox(front)) return true;
      gone.union(box);
      return false;
    });
    if (gone.isEmpty()) return;
    // What was stuck on them.
    this.placed.splice(0, Infinity, ...kept.filter(({ matrix, isOnlyInk, part }) => !((isOnlyInk || part === "sticker") && gone.containsPoint(position.setFromMatrixPosition(matrix).setX(side * position.x + 0.1)))));
    const [low, high, x] = [Math.max(0, gone.min.y), gone.max.y, this.wall + deep + BEHIND_A_FRONT];
    const [start, end] = [this.start - gone.max.z, this.start - gone.min.z];
    for (const hole of this.openings) if (hole.side === side) (hole.boards ??= []).push({ from: this.start - end - CLEAR_OF_A_BOARD.along, to: this.start - start + CLEAR_OF_A_BOARD.along, out: deep + BEHIND_A_FRONT + CLEAR_OF_A_BOARD.behind });
    // Daylight still comes in where it did.
    const holes = this.openings.filter((hole) => hole.side === side).map(({ y, z, width, height }) => ({ from: this.start - z - width / 2, to: this.start - z + width / 2, low: y - height / 2, high: y + height / 2 }));
    const cuts = [...new Set([start, end, ...holes.flatMap((hole) => [hole.from, hole.to])])].filter((into) => into >= start && into <= end).sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const [near, far] = [cuts[i - 1]!, cuts[i]!];
      const hole = holes.find((one) => one.from < (near + far) / 2 && one.to > (near + far) / 2);
      for (const [bottom, top] of hole ? [[low, hole.low], [hole.high, high]] as const : [[low, high]] as const)
        if (far - near > 0.01 && top - bottom > 0.01) this.put("board", side * x, (bottom + top) / 2, (near + far) / 2, { size: [1.5, top - bottom, far - near + 0.02], color });
    }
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
