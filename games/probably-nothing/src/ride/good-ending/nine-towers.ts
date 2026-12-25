import * as THREE from "three";
import { CARDS, type CardId } from "../../collapse/cards.ts";
import { drawPicture, PICTURE } from "../../collapse/drawings.ts";
import { Sheet } from "../../collapse/wax.ts";
import { movingMaterial } from "../../engine/raytrace-surface.ts";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { Crowd } from "../../world/assets.ts";
import { board, PAINT, Workbench } from "../../world/workshop.ts";
import { type Cell, paperMaterial, Quads } from "../den-pages.ts";

// Every way it could have gone wrong, on a tower of blocks. Where each block is comes from the
// seconds and nothing else, so all of it can be stopped, slowed down and played backwards.

type Triple = readonly [x: number, y: number, z: number];
export const BLOCK = 0.5;
/** Blocks: those at the back are higher, or nobody would see them. */
const highOf = (tower: number) => (tower < 3 ? 3 : 4);
const HIGHEST = 4;
/** In the metres of the den: the pigeon tips the first, the leg gets the next two, and the ball the other six. */
export const TOWERS: readonly (readonly [x: number, z: number])[] = [[1.15, -17.95], [0.95, -18.8], [0.55, -19.6], [1.8, -18.6], [1.6, -19.45], [2.5, -19.0], [1.25, -20.25], [2.25, -19.95], [3.1, -19.7]];
/** What knocks a tower over: when, which way, and how hard, in metres a second. */
export interface Knock {
  at: number;
  way: readonly [x: number, z: number];
  hard: number;
}
/** Where the blocks are before they are towers, at the moment that somebody lets go of them. */
export interface Thrown {
  at: number;
  from: THREE.Matrix4;
}
/** Seconds that a block is in the air on its way to its tower. The lowest land first. */
const FLIES_FOR = 0.75;
const LATER = { level: 0.18, tower: 0.025 };
/** Seconds after they have been thrown when all nine stand. */
export const ALL_STAND = FLIES_FOR + (HIGHEST - 1) * LATER.level + 8 * LATER.tower;
const IN_ARMS = 0.42;
const GRAVITY = 9.8;
/** How much of its speed a wooden block has left when it has hit a rug. */
const BOUNCES = 0.34;
/** No block ever comes nearer to the wagon than this, or goes through the wall. */
export const KEEPS_WITHIN = { near: -16, far: -23.6, left: -3.2, right: 4.4 } as const;
const COLORS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.orange, PAINT.blue, PAINT.green, PAINT.pink].map((color) => new THREE.Color(color));
const SHEET = { width: 0.68, height: 0.51 };

interface Block {
  tower: number;
  stands: THREE.Vector3;
  /** In the heap that is carried in, in the space of whoever's arm it is on. */
  heap: THREE.Vector3;
  color: THREE.Color;
  turn: number;
  /** For when it falls: to the side, up, and how often it goes round. */
  aside: number;
  up: number;
  spin: number;
  axis: THREE.Vector3;
  thrownLater: number;
  isTop: boolean;
}
export const BLOCKS: readonly Block[] = TOWERS.flatMap(([x, z], tower) => {
  const random = new Random(`tower ${tower}`);
  return Array.from({ length: highOf(tower) }, (_, level) => ({
    tower,
    stands: new THREE.Vector3(x + random.range(-0.03, 0.03), (level + 0.5) * BLOCK + 0.05, z + random.range(-0.03, 0.03)),
    heap: new THREE.Vector3(random.range(-0.3, 0.3), random.range(0, 0.5) + level * 0.12, random.range(-0.16, 0.2)),
    color: COLORS[(tower * 3 + level * 2) % COLORS.length]!,
    turn: random.range(-0.09, 0.09),
    aside: random.range(-0.42, 0.42),
    up: random.range(1.6, 3) + level * 0.7,
    spin: random.int(1, 2) * (random.chance(0.5) ? 1 : -1),
    axis: new THREE.Vector3(random.chance(0.5) ? 1 : 0, 0, 0),
    thrownLater: level * LATER.level + tower * LATER.tower,
    isTop: level === highOf(tower) - 1,
  }));
}).map((block) => (block.axis.x === 0 ? { ...block, axis: new THREE.Vector3(0, 0, 1) } : block));

const UP = new THREE.Vector3(0, 1, 0);
/** Seconds that something which starts at `y` and goes up at `up` metres a second needs to be down at `floor`. */
const falls = (y: number, up: number, floor: number) => (up + Math.sqrt(up * up + 2 * GRAVITY * Math.max(0, y - floor))) / GRAVITY;

/** Where something is that was knocked off its place `since` seconds ago: through the air, one bounce, and still. Its turns end flat on one side. */
export function knocked(from: Triple, { x: vx, y: vy, z: vz }: { x: number; y: number; z: number }, floor: number, since: number): { at: Triple; done: number } {
  const first = falls(from[1], vy, floor);
  const again = (BOUNCES * (GRAVITY * first - vy) * 2) / GRAVITY;
  const air = clamp(since, 0, first);
  const bounce = clamp(since - first, 0, again);
  const along = air + bounce * 0.55;
  const y = since < first ? from[1] + vy * air - (GRAVITY * air * air) / 2 : floor + BOUNCES * (GRAVITY * first - vy) * bounce - (GRAVITY * bounce * bounce) / 2;
  const within = (value: number, low: number, high: number) => clamp(value, low, high);
  return {
    at: [within(from[0] + vx * along, KEEPS_WITHIN.left, KEEPS_WITHIN.right), Math.max(floor, y), within(from[2] + vz * along, KEEPS_WITHIN.far, KEEPS_WITHIN.near)],
    done: clamp((air + bounce) / (first + again), 0, 1),
  };
}
const spare = { turn: new THREE.Quaternion(), more: new THREE.Quaternion(), size: new THREE.Vector3(), from: new THREE.Vector3(), at: new THREE.Vector3() };
/** One block at one moment. `thrown.from` moves with whoever carries them until then. */
export function placeBlock(block: Block, now: number, thrown: Thrown, knock: Knock | null, into: THREE.Matrix4): THREE.Matrix4 {
  const { turn, more, size, from, at } = spare;
  const since = now - thrown.at - block.thrownLater;
  turn.setFromAxisAngle(UP, block.turn);
  const falling = knock ? now - knock.at : -1;
  if (knock && falling > 0) {
    const { stands } = block;
    const [wx, wz] = knock.way;
    // What is hit low goes far, and what stood on it comes down after it.
    const speed = knock.hard * (1.1 - (stands.y / BLOCK) * 0.16);
    const { at: [x, y, z], done } = knocked([stands.x, stands.y, stands.z], { x: wx * speed - wz * block.aside * knock.hard, y: block.up * (0.4 + knock.hard * 0.16), z: wz * speed + wx * block.aside * knock.hard }, BLOCK / 2 + 0.05, falling);
    turn.premultiply(more.setFromAxisAngle(block.axis, (Math.PI / 2) * block.spin * (1 - (1 - done) ** 1.6)));
    return into.compose(at.set(x, y, z), turn, size.setScalar(1));
  }
  from.copy(block.heap).applyMatrix4(thrown.from);
  const share = clamp(since / FLIES_FOR, 0, 1);
  at.lerpVectors(from, block.stands, smoothstep(0, 1, share) * 0.35 + share * 0.65);
  at.y += Math.sin(share * Math.PI) * (1.5 - block.stands.y * 0.3);
  turn.premultiply(more.setFromAxisAngle(block.axis, (1 - share) * Math.PI * 2 * block.spin * (share > 0 ? 1 : 0)));
  // It gives a little where it lands.
  const lands = share === 1 ? Math.exp(-(since - FLIES_FOR) * 9) * Math.sin((since - FLIES_FOR) * 26) * 0.12 : 0;
  const grown = IN_ARMS + (1 - IN_ARMS) * smoothstep(0, 0.8, share);
  return into.compose(at, turn, size.set(grown + lands * 0.5, grown - lands, grown + lands * 0.5));
}

/** The endings that somebody has had, and a question mark for each of the others. */
function drawEndings(found: readonly CardId[]): { material: THREE.MeshStandardMaterial; cells: Cell[] } {
  const [across, wide, high] = [3, 340, 255];
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [wide * across, high * across];
  const context = canvas.getContext("2d")!;
  const cells = CARDS.filter(({ isPretend }) => isPretend).map(({ id }, i): Cell => {
    const sheet = new Sheet({ ...PICTURE, scale: wide / PICTURE.width, seed: `tower of ${id}` });
    if (found.includes(id)) drawPicture(sheet, id);
    else sheet.write("?", PICTURE.width / 2, 420, 440, "red", { align: "center" });
    const [x, y] = [(i % across) * wide, Math.floor(i / across) * high];
    context.drawImage(sheet.canvas(), x, y, wide, high);
    return [x / canvas.width, y / canvas.height, (x + wide) / canvas.width, (y + high) / canvas.height];
  });
  return { material: movingMaterial(paperMaterial(canvas, 0.25)), cells };
}

export class NineTowers {
  readonly group = new THREE.Group();
  private readonly crowd: Crowd;
  private readonly sheets: Quads;
  private readonly cells: readonly Cell[];
  private readonly matrix = new THREE.Matrix4();

  static async load(found: readonly CardId[]): Promise<NineTowers> {
    const block = await new Workbench("a block of a tower").add("paint", board(BLOCK, BLOCK, BLOCK, 0.035), "#ffffff", 0.7).glue();
    return new NineTowers(block, drawEndings(found));
  }
  private constructor(block: THREE.Group, { material, cells }: ReturnType<typeof drawEndings>) {
    this.crowd = new Crowd({ parts: (block.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]).map(({ geometry, material: own }) => ({ geometry, material: movingMaterial(own) })) }, BLOCKS.length);
    this.cells = cells;
    this.sheets = new Quads(TOWERS.length, material);
    this.group.add(this.crowd.group, this.sheets.mesh);
  }
  /** All of them, as they are at this moment. A tower without a knock stands. */
  show(now: number, thrown: Thrown, knocks: readonly (Knock | null)[]): void {
    const { crowd, matrix } = this;
    crowd.begin();
    for (const block of BLOCKS) {
      placeBlock(block, now, thrown, knocks[block.tower] ?? null, matrix);
      crowd.add(matrix, block.color);
      if (block.isTop) this.sheets.set(block.tower, { cell: this.cells[block.tower]!, matrix: matrix.multiply(ON_FRONT) });
    }
    crowd.end();
    this.sheets.done();
  }
  dispose(): void {
    this.group.removeFromParent();
    for (const { geometry } of this.crowd.meshes) geometry.dispose();
    this.crowd.dispose();
    this.sheets.mesh.geometry.dispose();
    this.sheets.mesh.material.map?.dispose();
    this.sheets.mesh.material.dispose();
  }
}
const ON_FRONT = new THREE.Matrix4().compose(new THREE.Vector3(0, -0.02, BLOCK / 2 + 0.012), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.05), new THREE.Vector3(SHEET.width, SHEET.height, 1));
