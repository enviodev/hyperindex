import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Opening } from "../../world/hall-plan.ts";
import type { Piece } from "../../world/tunnel.ts";
import { board, PAINT, plain, put, scrap, Workbench } from "../../world/workshop.ts";
import { SumCheckers } from "../machines/sum-checkers.ts";
import { Temptation } from "./temptation.ts";

const WORD = "FISH";
/** The sun comes down right in front of them, and somebody mends a generator right behind. */
const STANDS = { hall: FORKS.twins.hall, into: 7.3, side: 1, x: 1.8 } as const;
/** The room that all of this stands in, in metres. The garden is seen through its walls, just behind where it is seen through the halls. */
const ROOM = { wall: 4.2, high: 5.05, from: -(STANDS.hall - 2) * HALL_LENGTH, to: -(STANDS.hall + 3) * HALL_LENGTH, paper: "#ffd9a0", ceiling: "#fff3d8", sun: "#ffe0a8", curtain: "#e3cfa6" } as const;
/** How much larger a window of the room is than the hole before it. */
const WINDOW_MARGIN = 0.3;
const CURTAIN = new THREE.Color(ROOM.curtain);

/** Knitted walls are one arch each, a metre and a half deep. Lying down they are as flat as a scarf. */
const KNITTED: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole", "plushArch"]);
const FLATTEST = 0.08;
/** What runs the whole length of a hall would stand up, and not lie down. It drops where it hangs. */
const DROPS: ReadonlySet<Piece> = new Set<Piece>(["string", "bulb"]);
/** What lies down already, as long as it isn't up on a shelf. */
const STAYS: ReadonlySet<Piece> = new Set<Piece>(["feltFloor", "track", "board", "sticker"]);

/** Six check each other's sums, and two of those are different. A crate has more of the same kind, cheaper. */
class Twins extends Temptation {
  private readonly checkers: SumCheckers;
  private isEverywhere = false;
  private hasShaken = false;
  private readonly room: THREE.Group;
  constructor(ride: Ride, checkers: SumCheckers, room: THREE.Group) {
    super({ ride, machine: checkers, card: "twins", lines: TEMPTED.twins, stands: STANDS });
    this.checkers = checkers;
    this.room = room;
    room.visible = false;
    ride.scene.add(room);
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, checkers, at } = this;
    // Once the walls go, that is what there is to see.
    return checkers.isEverywhere ? new THREE.Vector3(1, 1.5, ride.z - 8) : new THREE.Vector3(at.x - 0.25, 1.05, at.z + 0.1);
  }
  override get everySign(): string | null {
    return this.isEverywhere ? WORD : null;
  }
  override update(dt: number): void {
    super.update(dt);
    // Before them and not beside them, or the first one shines whiter than its slate.
    this.light(1, dt, LAMP_AT);
  }
  override get torch(): number {
    return 1 - this.near * 0.5;
  }
  protected fall(): void {
    const { ride, checkers } = this;
    if (checkers.isEverywhere && !this.isEverywhere) {
      this.isEverywhere = true;
      ride.tunnel.makeEverySignSay(WORD);
    }
    const { lying } = checkers;
    if (lying <= 0) return;
    this.room.visible = true;
    // From close by, the garden doesn't fill a window all the way to its side.
    ride.scene.background = CURTAIN;
    // There is far more window in here than there was in the halls.
    const [, sun] = ride.borrowedLights;
    sun.color.set(ROOM.sun);
    sun.position.set(-1, 2.3, ride.z - 7);
    sun.intensity = 9 * lying;
    ride.tunnel.falls = lieDown(lying);
    if (lying < 0.99 || this.hasShaken) return;
    this.hasShaken = true;
    ride.services.gfx.addShake(0.7);
  }
  override dispose(): void {
    super.dispose();
    this.room.removeFromParent();
    scrap(this.room);
  }
}
const LAMP_AT = new THREE.Vector3(STANDS.x - 0.5, 2.1, -(STANDS.hall * HALL_LENGTH + STANDS.into) + 1.7);
const fallen = new THREE.Matrix4();
const [there, back] = [new THREE.Matrix4(), new THREE.Matrix4()];
/** Everything comes forward about where it stands, all of it at once. Whoever is on the line is under the middle of an arch. */
const lieDown = (lying: number) => {
  const turn = new THREE.Matrix4().makeRotationX(lying * (Math.PI / 2));
  return (matrix: THREE.Matrix4, piece: Piece): THREE.Matrix4 => {
    if (STAYS.has(piece) && matrix.elements[13]! < 0.3) return matrix;
    if (DROPS.has(piece)) return fallen.multiplyMatrices(back.makeScale(1, 1 - lying * 0.98, 1), matrix);
    const z = matrix.elements[14]!;
    there.makeTranslation(0, 0, z).multiply(turn);
    if (KNITTED.has(piece)) there.multiply(back.makeScale(1, 1, 1 - lying * (1 - FLATTEST)));
    return fallen.multiplyMatrices(there.multiply(back.makeTranslation(0, 0, -z)), matrix);
  };
};

const rectangle = <T extends THREE.Path>(path: T, [left, low, right, high]: readonly [number, number, number, number]): T => {
  path.moveTo(left, low).lineTo(right, low).lineTo(right, high).lineTo(left, high).closePath();
  return path;
};
/** Wallpaper, a ceiling, a floor and a door, with a window for every hole of the halls. */
async function roomAround(openings: readonly Opening[]): Promise<THREE.Group> {
  const bench = new Workbench("the room around it");
  const { wall, high, from, to, paper, ceiling } = ROOM;
  const [middle, length] = [(from + to) / 2, from - to];
  const windows = openings.filter(({ z, width }) => z + width / 2 < from - 1 && z - width / 2 > to + 1);
  for (const side of [-1, 0, 1] as const) {
    // Seen from the room, the right wall runs away from the eye to the left.
    const along = (z: number) => (side === -1 ? -z : z);
    const sheet = rectangle(new THREE.Shape(), side === 0 ? [-wall, to, wall, from] : side === 1 ? [to, 0, from, high] : [-from, 0, -to, high]);
    for (const { side: where, x, y, z, width, height } of windows) {
      if (where !== side) continue;
      const [wide, tall] = [width / 2 + WINDOW_MARGIN, height / 2 + WINDOW_MARGIN];
      sheet.holes.push(rectangle(new THREE.Path(), side === 0 ? [x - tall, z - wide, x + tall, z + wide] : [along(z) - wide, y - tall, along(z) + wide, y + tall]));
      for (const end of [-1, 1]) {
        if (side === 0) bench.add("paint", put(board(0.12, 0.1, wide * 2 + 0.12), x + end * tall, high, z), PAINT.cream).add("paint", put(board(tall * 2 + 0.12, 0.1, 0.12), x, high, z + end * wide), PAINT.cream);
        else bench.add("paint", put(board(0.1, 0.12, wide * 2 + 0.24), side * wall, y + end * tall, z), PAINT.cream).add("paint", put(board(0.1, tall * 2 + 0.12, 0.12), side * wall, y, z + end * wide), PAINT.cream);
      }
    }
    const cut = plain(new THREE.ShapeGeometry(sheet));
    if (side === 0) bench.add("paint", put(cut, 0, high, 0, { tilt: Math.PI / 2 }), ceiling, 0);
    else {
      bench.add("paint", put(cut, side * wall, 0, 0, { turn: (-side * Math.PI) / 2 }), paper, 0);
      bench.add("paint", put(board(0.08, 0.34, length), side * wall, 0.17, middle), PAINT.cream);
    }
  }
  bench.add("paint", put(plain(new THREE.PlaneGeometry(wall * 2, high)), 0, high / 2, to), paper, 0);
  bench.add("paint", put(board(wall * 2, 0.34, 0.08), 0, 0.17, to), PAINT.cream);
  // The door.
  bench.add("paint", put(board(2, 3.9, 0.1), 0, 1.95, to), PAINT.cream).add("paint", put(board(1.7, 3.7, 0.16), 0, 1.85, to), PAINT.teal).add("paint", put(plain(new THREE.SphereGeometry(0.11, 14, 10)), 0.65, 1.8, to + 0.18), PAINT.yellow);
  bench.add("wood", put(plain(new THREE.PlaneGeometry(wall * 2, length)), 0, -0.04, middle, { tilt: -Math.PI / 2 }));
  const room = await bench.glue();
  room.traverse((part) => void (part.castShadow = false));
  return room;
}

export async function loadTwins(ride: Ride): Promise<Temptation> {
  const [checkers, room] = await Promise.all([SumCheckers.load(ride.services.audio, ride.services.gfx.reducedMotion), roomAround(ride.tunnel.openings)]);
  return new Twins(ride, checkers, room);
}
