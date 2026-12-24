import * as THREE from "three";
import { Random } from "../engine/math.ts";
import type { Gap } from "./daylight.ts";
import { glyphIndex } from "./prints.ts";
import { loadPart, metreUv, roundedBox, toyMaterial } from "./toys.ts";
import { board, cord, PAINT, plain, put, turned, Workbench } from "./workshop.ts";

/** Half the width of the den between its walls, and how far back it goes. The line comes in at the origin and runs along -z. */
const HALF = 6.6;
export const DEN_LENGTH = 25;
/** How big a block is, and half as long as it is. */
export const BLOCK = 0.65;
const ROWS = 7;
const WALL = ROWS * BLOCK;
/** Where blankets are held up from below. The first is what the line comes out next to. */
const MASTS = [{ x: 2.7, z: -8.2, high: 8 }, { x: -3.1, z: -17.6, high: 7.2 }] as const;
/** The biggest hole anybody left: the blocks ran out. */
const HOLE = { x: 0.65, y: 2.275, width: 2.6, height: 1.95 } as const;

/** A tear in the last blanket, and blocks that are missing on the left. The morning sun comes in through them, and lands on the rug. */
const TEAR = { x: -4.9, z: -21.4, along: 2.5, deep: 1.5 } as const;
const LEFT_HOLE = { y: 4 * 0.65, z: -12.2, along: 2.6, high: 1.3 } as const;

/** Without the triangles that have all of their corners in a hole. */
export function tear(geometry: THREE.BufferGeometry, isInHole: (x: number, y: number, z: number) => boolean): THREE.BufferGeometry {
  const position = geometry.getAttribute("position");
  const corners = Array.from(geometry.getIndex()!.array);
  const isOut = (corner: number) => isInHole(position.getX(corner), position.getY(corner), position.getZ(corner));
  return geometry.setIndex(corners.filter((_, i) => !corners.slice(i - (i % 3), i - (i % 3) + 3).every(isOut)));
}
/** How high the blankets hang. Whoever built this had two brooms and a lot of blankets. */
function roofAt(x: number, z: number): number {
  let high = WALL + 0.12;
  for (const mast of MASTS) high += (mast.high - WALL) * Math.exp(-Math.hypot(x - mast.x, (z - mast.z) * 0.8) / 2.9);
  const edge = Math.min(1, (HALF + 0.4 - Math.abs(x)) / 1.6, -z / 1.6, (z + DEN_LENGTH) / 1.6);
  return WALL + 0.12 + (high - WALL - 0.12) * Math.max(0, edge) + 0.05 * Math.sin(x * 2.1 + z) - 0.16 * Math.max(0, edge) * Math.sin(z * 0.9) ** 2;
}

/** One blanket of the roof. Where two meet, the later one lies over the other. */
function blanket(left: number, right: number, near: number, far: number, layer: number, metres: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(right - left, near - far, 130, 90).rotateX(-Math.PI / 2).translate((left + right) / 2, 0, (near + far) / 2);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    const [x, z] = [position.getX(i), position.getZ(i)];
    position.setY(i, roofAt(x, z) + layer * 0.07);
    uv.setXY(i, (x + layer) / metres, z / metres);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export interface Laid {
  at: THREE.Vector3;
  turn: number;
}
/** Blocks where somebody small would lay them: most plain, some painted, hardly any quite straight. */
export async function blockwork(places: readonly Laid[], random: Random): Promise<THREE.InstancedMesh> {
  const { parts } = await loadPart("brick");
  const mesh = new THREE.InstancedMesh(parts[0]!.geometry.clone(), parts[0]!.material, places.length);
  const extra = new Float32Array(places.length * 2);
  for (const [i, { at, turn }] of places.entries()) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeRotationY(turn + random.range(-0.025, 0.025)).setPosition(at));
    mesh.setColorAt(i, new THREE.Color(random.chance(0.56) ? "#dcb98c" : random.pick([PAINT.red, PAINT.teal, PAINT.yellow, PAINT.cream, PAINT.blue, PAINT.cream])));
    extra.set([random.chance(0.3) ? glyphIndex(random.pick([..."ENVIOENVIOABGKMRSTUXYZ"])) : -1, 0.2], i * 2);
  }
  mesh.geometry.setAttribute("aExtra", new THREE.InstancedBufferAttribute(extra, 2));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
/** All of the walls. */
function walls(random: Random): Promise<THREE.InstancedMesh> {
  const places: Laid[] = [];
  const lay = (x: number, y: number, z: number, turn: number) => places.push({ at: new THREE.Vector3(x, y, z), turn });
  for (let row = 0; row < ROWS; row++) {
    const y = (row + 0.5) * BLOCK;
    const stagger = row % 2 ? BLOCK : 0;
    for (const side of [-1, 1]) for (let z = -BLOCK - stagger; z > -DEN_LENGTH; z -= BLOCK * 2) {
      const isInHole = side < 0 && Math.abs(z - LEFT_HOLE.z) < LEFT_HOLE.along / 2 + BLOCK * 0.6 && Math.abs(y - LEFT_HOLE.y) < LEFT_HOLE.high / 2;
      if (!isInHole) lay(side * (HALF + 0.32 + random.range(-0.05, 0.03)), y, z, 0);
    }
    for (let x = -HALF + stagger; x <= HALF; x += BLOCK * 2) {
      const isInHole = Math.abs(x - HOLE.x) < HOLE.width / 2 + BLOCK * 0.9 && Math.abs(y - HOLE.y) < HOLE.height / 2;
      if (!isInHole) lay(x, y, -DEN_LENGTH + random.range(-0.04, 0.05), Math.PI / 2);
    }
  }
  return blockwork(places, random);
}

/** Everything that lies about, because this is where they live when they can. */
function furnish(bench: Workbench, random: Random): void {
  bench.add("oak", metreUv(new THREE.BoxGeometry(HALF * 2 + 1.4, 0.1, DEN_LENGTH + 1).translate(0, -0.052, -DEN_LENGTH / 2), 3.4));
  bench.add("rug", metreUv(new THREE.CylinderGeometry(5.1, 5.1, 0.05, 64), 2.4).translate(0.4, 0.004, -15.5), PAINT.cream);
  bench.add("rug", metreUv(new THREE.CylinderGeometry(4.2, 4.2, 0.05, 64), 2.4).translate(0.4, 0.014, -15.5), "#d9705f");
  bench.add("rug", metreUv(new THREE.CylinderGeometry(3, 3, 0.05, 64), 2.4).translate(0.4, 0.024, -15.5), PAINT.cream);
  for (const { x, z, high } of MASTS) {
    bench.add("wood", put(turned(0.09, 0.09, high, 18, 0.02), x, high / 2, z)).add("paint", put(turned(0.13, 0.16, 0.5, 18, 0.04), x, high - 0.1, z), PAINT.red, 0.4);
    // It stands in a bucket of sand, or it wouldn't.
    bench.add("paint", put(turned(0.52, 0.4, 0.8, 32, 0.04), x, 0.4, z), PAINT.blue, 0.5).add("felt", put(turned(0.46, 0.46, 0.06, 28, 0.01), x, 0.78, z), "#e4c48a");
  }
  const cushions = [["velvet", -4.6, -11.2], ["gingham", -5.2, -13.4], ["denim", 5.1, -12.4], ["mint", 4.4, -16.4], ["tartan", 5.3, -18.2], ["plush", -5, -20.6]] as const;
  for (const [stuff, x, z] of cushions) {
    const cushion = roundedBox(1.9, 0.62, 1.7, 0.28, 1.6, 4);
    bench.add(stuff, put(cushion, x, 0.32, z, { turn: random.range(0, 6), tilt: random.range(-0.05, 0.05) }));
  }
  // Books keep the blankets on.
  for (let i = 0; i < 9; i++) {
    const [side, z] = [i % 2 ? 1 : -1, -2.4 - i * 2.5];
    for (let book = 0; book < 2 + (i % 2); book++) bench.add("paint", put(board(0.9, 0.17, 0.66, 0.02), side * (HALF + 0.05), WALL + 0.32 + book * 0.18, z, { turn: random.range(-0.4, 0.4) }), random.pick([PAINT.red, PAINT.navy, PAINT.green, PAINT.orange, PAINT.pink]), 0.6);
  }
  // Pegs, where one blanket holds on to the next.
  for (const [z, from] of [[-8.4, -5.4], [-16.8, -5.8]] as const) for (let i = 0; i < 6; i++) {
    const x = from + i * 2.15;
    for (const lean of [-0.09, 0.09]) bench.add("wood", put(board(0.09, 0.42, 0.05, 0.01), x + lean * 0.4, roofAt(x, z) - 0.12, z, { lean }));
  }
}

/** Bulbs on a wire, from one mast to the next and on to the walls. */
function lights(bench: Workbench): THREE.InstancedMesh {
  const hooks = [new THREE.Vector3(-HALF, WALL - 0.3, -2), new THREE.Vector3(MASTS[0].x, 6.1, MASTS[0].z), new THREE.Vector3(MASTS[1].x, 5.7, MASTS[1].z), new THREE.Vector3(HALF, WALL - 0.3, -DEN_LENGTH + 1.2)];
  const spots: THREE.Vector3[] = [];
  for (let i = 0; i + 1 < hooks.length; i++) {
    const [from, to] = [hooks[i]!, hooks[i + 1]!];
    const along = Array.from({ length: 11 }, (_, k) => from.clone().lerp(to, k / 10).setY(THREE.MathUtils.lerp(from.y, to.y, k / 10) - Math.sin((k / 10) * Math.PI) * 1.05));
    bench.add("matt", cord(along.map(({ x, y, z }) => [x, y, z] as const), 0.018, 40), "#4d3a2c");
    spots.push(...along.slice(1));
  }
  const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.11, 14, 12).scale(1, 1.3, 1), new THREE.MeshBasicMaterial(), spots.length);
  for (const [i, spot] of spots.entries()) {
    bulbs.setMatrixAt(i, new THREE.Matrix4().makeTranslation(spot.x, spot.y - 0.16, spot.z));
    bulbs.setColorAt(i, new THREE.Color(["#ffd27a", "#ff9d7c", "#ffe9b8", "#9fdcc4"][i % 4]!).multiplyScalar(1.9));
  }
  return bulbs;
}

export interface Den {
  group: THREE.Group;
  /** What hangs from the roof goes here. */
  hook: THREE.Vector3;
  /** Where the outside can be seen, and the sun comes in, if the den's origin is at `z`. */
  gaps: (z: number, hall: number) => Gap[];
  /** What is between its walls, then. */
  inside: (z: number) => THREE.Box3;
}
/** Where the line ends: a room that a child made of blocks, brooms and every blanket in the house. */
export async function den(): Promise<Den> {
  const random = new Random("the den");
  const bench = new Workbench("den");
  furnish(bench, random);
  const bulbs = lights(bench);
  const [built, stuff, quilt, mint, tartan] = await Promise.all([walls(random), bench.glue(), toyMaterial("quilt"), toyMaterial("mint"), toyMaterial("tartan")]);
  const group = new THREE.Group().add(built, stuff, bulbs);
  for (const [geometry, material] of [
    [blanket(-HALF - 0.8, HALF + 0.8, 0.3, -9, 1, 6.5), quilt], [blanket(-HALF - 0.8, HALF + 0.8, -8.2, -17.2, 0, 3.6), tartan], [tear(blanket(-HALF - 0.8, HALF + 0.8, -16.4, -DEN_LENGTH - 0.6, 1, 3.4), (x, _, z) => Math.abs(x - TEAR.x) < TEAR.along / 2 && Math.abs(z - TEAR.z + 0.12 * Math.sin(x * 4)) < TEAR.deep / 2), mint],
  ] as const) group.add(cloth(geometry, material));
  // Blocks never meet quite, and it is day outside.
  const back = new THREE.Shape([[-HALF - 0.8, 0], [HALF + 0.8, 0], [HALF + 0.8, WALL], [-HALF - 0.8, WALL]].map(([x, y]) => new THREE.Vector2(x, y)));
  const [left, right, low, high] = [HOLE.x - HOLE.width / 2 - 0.85, HOLE.x + HOLE.width / 2 + 1.2, HOLE.y - HOLE.height / 2, HOLE.y + HOLE.height / 2];
  back.holes.push(new THREE.Path([[left, low], [left, high], [right, high], [right, low]].map(([x, y]) => new THREE.Vector2(x, y))));
  const lining = new Workbench("den-back").add("felt", plain(new THREE.ShapeGeometry(back)).translate(0, 0, -DEN_LENGTH - 0.34), "#3a2433");
  const beside = (side: number, near: number, far: number, low: number, high: number) => lining.add("felt", plain(new THREE.BoxGeometry(0.05, high - low, near - far)).translate(side * (HALF + 0.68), (low + high) / 2, (near + far) / 2), "#3a2433");
  // The sun comes in at a slant, so there is more room behind the hole on the side that it comes from.
  const hole = { near: LEFT_HOLE.z + LEFT_HOLE.along / 2 + 0.1, far: LEFT_HOLE.z - LEFT_HOLE.along / 2 - 0.4, low: LEFT_HOLE.y - LEFT_HOLE.high / 2 - 0.1, high: LEFT_HOLE.y + LEFT_HOLE.high / 2 + 0.4 };
  beside(1, 0, -DEN_LENGTH, 0, WALL);
  beside(-1, 0, hole.near, 0, WALL);
  beside(-1, hole.far, -DEN_LENGTH, 0, WALL);
  beside(-1, hole.near, hole.far, 0, hole.low);
  beside(-1, hole.near, hole.far, hole.high, WALL);
  group.add(await lining.glue());
  return {
    group,
    hook: new THREE.Vector3(0.9, roofAt(0.9, -17) - 0.25, -17),
    gaps: (z, hall) => [
      { hall, side: "ahead", x: HOLE.x, y: HOLE.y, z: z - DEN_LENGTH, width: HOLE.width, height: HOLE.height },
      { hall, side: 0, x: TEAR.x, y: roofAt(TEAR.x, TEAR.z), z: z + TEAR.z, width: TEAR.deep, height: TEAR.along },
      { hall, side: -1, x: -HALF, y: LEFT_HOLE.y, z: z + LEFT_HOLE.z, width: LEFT_HOLE.along, height: LEFT_HOLE.high },
    ],
    inside: (z) => new THREE.Box3(new THREE.Vector3(-HALF, 0, z - DEN_LENGTH), new THREE.Vector3(HALF, 8, z)),
  };
}
function cloth(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, 1);
  mesh.setMatrixAt(0, new THREE.Matrix4());
  mesh.setColorAt(0, new THREE.Color("#fff"));
  // A lamp that close to cloth can't tell it from its own shadow.
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
