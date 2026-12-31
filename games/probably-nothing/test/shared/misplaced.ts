// Where things are, and what is wrong with it: asked in a browser by ../whole/look-probe.ts and without one by ../model. It
// measures what stands there. All of it is in line space, where a ride is straight: see src/world/line.ts.
import * as THREE from "three";
import type { Hands } from "../../src/play/hands.ts";
import { Ride } from "../../src/ride/ride.ts";
import type { Place } from "../../src/services.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { ForTheEye } from "../../src/world/chosen-pieces.ts";
import type { BuiltIn } from "../../src/world/hall-plan.ts";

/** Something that is wrong with where a thing is. */
export interface Misplaced {
  what: "floats" | "is through the wall" | "is through the floor" | "is in the wagon's way" | "is in another thing" | "has nothing behind it";
  /** As far as it has a name, or what is written on it. */
  thing: string;
  /** Metres: to the right of the track, above the floor, and into the hall. */
  at: [x: number, y: number, into: number];
  size: [x: number, y: number, z: number];
  /** For something in another thing: which, and how much of it. */
  how?: string;
}
/** Metres along the edge of one of the little cubes that a hall is cut into. A gap has to be wider than one to be seen as one. */
const CUBE = 0.04;
const HALL = { side: 4.2, below: 0.24, high: 5 };
/** Metres outside of a hall that are looked at too, for what holds on to something there. */
const MARGIN = 0.6;
const GRID = { x: Math.ceil((HALL.side * 2) / CUBE), y: Math.ceil((HALL.high + HALL.below) / CUBE), z: Math.ceil((HALL_LENGTH + MARGIN * 2) / CUBE) };
/** What a wagon takes up on its way, in metres, a hand's breadth inside of its sides. */
const WAY = { half: 0.72, from: 0.42, to: 1.85 };
/** Metres. Anything smaller is a crumb. */
const CRUMB = 0.09;
/** Metres across a gap in a wall or in the roof through which nothing but the dark is seen, from which on somebody sees it. And metres up a wall where its foot and the roof begin. */
const GAP = { across: 0.3, from: 0.3, to: 3.2 };
/** Metres that a thing may go into a wall or a floor: planks aren't even, and a foot stands firmly. */
const SINKS_IN = { wall: 0.14, floor: 0.08 };
/** The share of a thing behind a wall from which on it is cut in two, and up to which only a corner of it leans in there. */
const IN_THE_WALL = 0.3;
/** The same for something with words on it: a word without its last letter is another word. */
const WORDS_IN_THE_WALL = 0.02;
/** And under the floor, where a heap of snow has a fifth of itself. */
const IN_THE_FLOOR = 0.25;
/** The share of a thing in another above which it isn't only leaning on it. */
const IN_ANOTHER = 0.35;

export type Drawn = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;
interface Piece {
  mesh: Drawn;
  /** Which of many, or -1. */
  instance: number;
  matrix: THREE.Matrix4;
  box: THREE.Box3;
  owner: number;
}

export const isShown = (object: THREE.Object3D): boolean => object.visible && (!object.parent || isShown(object.parent));
export const isIn = (object: THREE.Object3D | null, root: THREE.Object3D): boolean => object !== null && (object === root || isIn(object.parent, root));
export const isUnbent = (object: THREE.Object3D | null): boolean => object !== null && (object.userData["unbent"] === true || isUnbent(object.parent));
export const materialsOf = ({ material }: Drawn) => [material].flat();
/** Light in the air, glass and shadows painted on a floor aren't things. */
export const isSolid = (mesh: Drawn) => materialsOf(mesh).some((material) => material.visible && !(material instanceof THREE.ShaderMaterial) && material.blending === THREE.NormalBlending && !(material.transparent && (material.opacity < 0.6 || !material.depthWrite)));
const picturesOf = (mesh: Drawn): object[] => [...new Set(materialsOf(mesh).flatMap((material) => ["map", "emissiveMap"].flatMap((name) => (material as unknown as Record<string, THREE.Texture | null | undefined>)[name]?.image ?? [])))];
export const instanceAt = (mesh: THREE.InstancedMesh, i: number): THREE.Matrix4 => {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(i, matrix);
  return matrix;
};

/** Before a ray asks for them: three keeps the sphere round many of a kind from the first ray that ever met them, and misses all that have gone somewhere else since. */
export const whereTheyAreNow = (roots: readonly THREE.Object3D[]): void => {
  for (const root of roots) root.traverse((node) => {
    if (node instanceof THREE.InstancedMesh && !(node instanceof ForTheEye)) node.boundingSphere = null;
  });
};
/** All that stand there. Of the halls' pieces only those are drawn that were in the last picture, and what isn't drawn stands there all the same. */
const standingIn = (mesh: THREE.InstancedMesh): THREE.Matrix4[] =>
  mesh instanceof ForTheEye && mesh.standing
    ? mesh.standing.flatMap(({ matrices, count }) => Array.from({ length: count }, (_, i) => new THREE.Matrix4().fromArray(matrices, i * 16)))
    : Array.from({ length: mesh.count }, (_, i) => instanceAt(mesh, i));

export interface MisplacedProbe {
  /** What is wrong with where things are in one hall. The game has to have taken a step there. */
  misplacedIn(hall: number): Misplaced[];
  /** What to call a thing, so that somebody finds it. */
  nameOf(mesh: Drawn, instance?: number): string;
}
/** `wordsOn` tells what is written in a picture. */
export function openMisplaced(placeNow: () => Place | null, wordsOn: (picture: object) => string[]): MisplacedProbe {
  const rideNow = (): Ride => {
    const place = placeNow();
    if (!(place instanceof Ride)) throw new Error("Only a ride has halls.");
    return place;
  };

  // ---- Names ----

  /** Which part of the ride a thing without a name belongs to, so that somebody knows which file to open. */
  const holderOf = (mesh: Drawn): string => {
    for (const [part, held] of Object.entries(placeNow() ?? {})) {
      const one = [held].flat().find((holder: unknown) => typeof holder === "object" && holder !== null && Object.values(holder).some((value) => value instanceof THREE.Object3D && !(value instanceof THREE.Scene) && isIn(mesh, value)));
      if (one) return `a piece of the ride's ${part}`;
    }
    return "something without a name";
  };
  const nameOf = (mesh: Drawn, instance = -1): string => {
    const names: string[] = [];
    for (let object: THREE.Object3D | null = mesh; object; object = object.parent) if (object.name) names.push(object.name);
    const hands = (placeNow() as unknown as { hands?: Hands }).hands as unknown as { states: Map<{ id: string; object: THREE.Object3D }, unknown> } | undefined;
    const grip = [...(hands?.states.keys() ?? [])].find(({ object }) => isIn(mesh, object));
    if (grip) names.push(grip.id);
    const place = placeNow();
    if (place instanceof Ride && instance >= 0) for (const [kind, { meshes }] of (place.tunnel as unknown as { crowds: Map<string | object, { meshes: object[] }> }).crowds) if (meshes.includes(mesh)) names.push(typeof kind === "string" ? kind : JSON.stringify((kind as { shape?: object }).shape ?? kind).replace(/["{}]/g, "").slice(0, 60));
    const cards = place instanceof Ride && (place.tunnel as unknown as Record<"tags" | "dates", { crowd: { meshes: object[] } }>);
    if (cards && cards.dates.crowd.meshes.includes(mesh)) return "date card";
    if (cards && cards.tags.crowd.meshes.includes(mesh)) return "tag";
    const words = instance < 0 ? picturesOf(mesh).flatMap((picture) => wordsOn(picture)) : [];
    if (words.length > 0) names.push(`with "${words.join(" ").slice(0, 50)}"`);
    const { r, g, b } = (materialsOf(mesh)[0] as THREE.MeshStandardMaterial).color ?? new THREE.Color();
    if (names.length > 0) return `${[...new Set(names)].join(" of ")}${instance < 0 ? ` (${holderOf(mesh)})` : ""}`;
    return `${holderOf(mesh)} (${mesh.geometry.type.replace("Geometry", "").toLowerCase() || "made of pieces"}, ${materialsOf(mesh)[0]!.name || `#${new THREE.Color(r, g, b).getHexString()}`})`;
  };

  // ---- Where things are ----

  /** Every single thing that is shown between two places of the line. */
  function piecesBetween(scene: THREE.Scene, from: number, to: number, without: readonly THREE.Object3D[]): Piece[] {
    const pieces: Piece[] = [];
    const visit = (object: THREE.Object3D, owner: number) => {
      if (!(object instanceof ForTheEye ? object.isThere : object.visible) || without.includes(object) || object.userData["unbent"]) return;
      const mesh = object as Drawn;
      if (mesh.isMesh && isSolid(mesh)) {
        mesh.updateWorldMatrix(true, false);
        mesh.geometry.boundingBox ?? mesh.geometry.computeBoundingBox();
        const many = object as THREE.InstancedMesh;
        const all = many.isInstancedMesh ? standingIn(many) : null;
        for (let i = 0; i < (all?.length ?? 1); i++) {
          const matrix = mesh.matrixWorld.clone();
          if (all) matrix.multiply(all[i]!);
          const box = mesh.geometry.boundingBox!.clone().applyMatrix4(matrix);
          if (box.isEmpty() || box.max.z < to || box.min.z > from) continue;
          pieces.push({ mesh, instance: many.isInstancedMesh ? i : -1, matrix, box, owner: many.isInstancedMesh ? -1 : owner });
        }
      }
      for (const child of object.children) visit(child, owner);
    };
    for (const [owner, child] of scene.children.entries()) visit(child, owner);
    return pieces;
  }
  /** A flat sheet that somebody drew words or a picture on. */
  const isWritten = ({ geometry, material }: Drawn): boolean => geometry.type === "PlaneGeometry" && [material].flat().some((one) => (one as THREE.MeshStandardMaterial).map instanceof THREE.CanvasTexture);
  /** Points all over a thing, no further apart than a cube is wide. */
  function forEachPoint({ mesh, matrix }: Piece, visit: (x: number, y: number, z: number) => void): void {
    const position = mesh.geometry.getAttribute("position");
    const { index, drawRange } = mesh.geometry;
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const end = Math.min(index?.count ?? position.count, drawRange.start + drawRange.count);
    for (let i = drawRange.start; i + 2 < end; i += 3) {
      for (const [corner, at] of [a, b, c].entries()) at.fromBufferAttribute(position, index ? index.getX(i + corner) : i + corner).applyMatrix4(matrix);
      const steps = Math.min(400, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (CUBE * 0.7)));
      for (let u = 0; u <= steps; u++) for (let v = 0; v <= steps - u; v++) {
        const [s, t] = steps === 0 ? [0, 0] : [u / steps, v / steps];
        visit(a.x + (b.x - a.x) * s + (c.x - a.x) * t, a.y + (b.y - a.y) * s + (c.y - a.y) * t, a.z + (b.z - a.z) * s + (c.z - a.z) * t);
      }
    }
  }

  /** 0 is empty. Else one more than the piece that is there. */
  let cubes: Uint16Array | null = null;
  function misplacedIn(hall: number): Misplaced[] {
    const ride = rideNow();
    const { scene, tunnel, cart } = ride;
    const start = -hall * HALL_LENGTH;
    const wall = tunnel.style.wall;
    const own = [cart.group, ride.services.cueCard.group];
    const pieces = piecesBetween(scene, start + MARGIN, start - HALL_LENGTH - MARGIN, own);
    cubes ??= new Uint16Array(GRID.x * GRID.y * GRID.z);
    cubes.fill(0);
    const cubeAt = (x: number, y: number, z: number): number => {
      const [i, j, k] = [Math.floor((x + HALL.side) / CUBE), Math.floor((y + HALL.below) / CUBE), Math.floor((start + MARGIN - z) / CUBE)];
      return i < 0 || j < 0 || k < 0 || i >= GRID.x || j >= GRID.y || k >= GRID.z ? -1 : (k * GRID.y + j) * GRID.x + i;
    };
    const placeOf = (cube: number): [number, number, number] => {
      const i = cube % GRID.x;
      const j = Math.floor(cube / GRID.x) % GRID.y;
      return [(i + 0.5) * CUBE - HALL.side, (j + 0.5) * CUBE - HALL.below, Math.floor(cube / GRID.x / GRID.y) * CUBE + CUBE / 2 - MARGIN];
    };
    const isBuilt = ({ mesh }: Piece) => isIn(mesh, tunnel.group);
    const wrong: Misplaced[] = [];
    const holds: number[] = [];
    /** Of what isn't the hall itself: which cubes each thing is in. */
    const things = new Map<number, Set<number>>();
    const openings = tunnel.openings.filter((hole) => hole.hall === hall);
    const fronts = (tunnel as unknown as { builtIn: ReadonlyMap<object, readonly (BuiltIn & { side: number })[]> }).builtIn.get(tunnel.halls[hall]!) ?? [];
    /** Where the wall was taken out for what stands in it. */
    const isBuiltIn = (x: number, y: number, z: number) => fronts.some(({ side, from, to, up, deep }) => Math.sign(x) === side && start - z >= from && start - z <= to && y <= up && Math.abs(x) <= wall + deep);
    for (const [index, piece] of pieces.entries()) {
      const counts = { all: 0, behindWall: 0, underFloor: 0 };
      const reach = { out: 0, down: 0 };
      const isOfHall = isBuilt(piece);
      const mine = isOfHall ? null : (things.get(piece.owner) ?? things.set(piece.owner, new Set()).get(piece.owner)!);
      forEachPoint(piece, (x, y, z) => {
        counts.all++;
        if (Math.abs(x) > wall + SINKS_IN.wall && !openings.some((hole) => Math.abs(hole.z - z) < hole.width / 2 && Math.abs(hole.y - y) < hole.height / 2) && !isBuiltIn(x, y, z)) {
          counts.behindWall++;
          reach.out = Math.max(reach.out, Math.abs(x) - wall);
        }
        if (y < -SINKS_IN.floor) {
          counts.underFloor++;
          reach.down = Math.max(reach.down, -y);
        }
        const cube = cubeAt(x, y, z);
        if (cube < 0) return;
        mine?.add(cube);
        if (cubes![cube] !== 0) return;
        cubes![cube] = index + 1;
        // The floor, the walls and the roof hold everything else.
        if (isOfHall && (y < CUBE || Math.abs(x) > wall - CUBE || y > 3.9)) holds.push(cube);
      });
      const share = (count: number) => count / Math.max(1, counts.all);
      const { box } = piece;
      const middle = box.getCenter(new THREE.Vector3());
      if (isOfHall || middle.z > start || middle.z < start - HALL_LENGTH || ride.tunnel.halls[hall]!.open) continue;
      const about = { thing: nameOf(piece.mesh, piece.instance), at: [middle.x, middle.y, start - middle.z] as Misplaced["at"], size: box.getSize(new THREE.Vector3()).toArray() as Misplaced["size"] };
      const mayLeanIn = isWritten(piece.mesh) ? WORDS_IN_THE_WALL : IN_THE_WALL;
      if (share(counts.behindWall) > mayLeanIn && share(counts.behindWall) < 0.97) wrong.push({ what: "is through the wall", ...about, how: `${Math.round(share(counts.behindWall) * 100)}% of it is up to ${reach.out.toFixed(2)} m behind it` });
      if (share(counts.underFloor) > IN_THE_FLOOR) wrong.push({ what: "is through the floor", ...about, how: `${Math.round(share(counts.underFloor) * 100)}% of it is up to ${reach.down.toFixed(2)} m under it` });
    }

    // Whatever is reached from the hall over cubes that touch each other is held by something.
    const seen = new Uint8Array(cubes.length);
    const spread = (from: number[]): number[] => {
      for (const cube of from) seen[cube] = 1;
      for (let next = 0; next < from.length; next++) {
        const cube = from[next]!;
        const i = cube % GRID.x;
        const j = Math.floor(cube / GRID.x) % GRID.y;
        const k = Math.floor(cube / GRID.x / GRID.y);
        for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if (i + di < 0 || j + dj < 0 || k + dk < 0 || i + di >= GRID.x || j + dj >= GRID.y || k + dk >= GRID.z) continue;
          const other = ((k + dk) * GRID.y + j + dj) * GRID.x + i + di;
          if (cubes![other] === 0 || seen[other]) continue;
          seen[other] = 1;
          from.push(other);
        }
      }
      return from;
    };
    const describe = (part: number[]): Omit<Misplaced, "what"> & { reach: number } => {
      const box = new THREE.Box3();
      const owners = new Map<number, number>();
      for (const cube of part) {
        box.expandByPoint(new THREE.Vector3(...placeOf(cube)));
        owners.set(cubes![cube]!, (owners.get(cubes![cube]!) ?? 0) + 1);
      }
      const [most] = [...owners].sort((a, b) => b[1] - a[1])[0]!;
      const { mesh, instance } = pieces[most - 1]!;
      const size = box.getSize(new THREE.Vector3()).addScalar(CUBE);
      return { thing: nameOf(mesh, instance), at: box.getCenter(new THREE.Vector3()).toArray() as Misplaced["at"], size: size.toArray() as Misplaced["size"], reach: size.length() };
    };
    const isHere = ({ at: [, , into] }: Pick<Misplaced, "at">) => into >= 0 && into < HALL_LENGTH;
    spread(holds);
    for (let cube = 0; cube < cubes.length; cube++) {
      if (cubes[cube] === 0 || seen[cube]) continue;
      const { reach, ...about } = describe(spread([cube]));
      if (reach > CRUMB * Math.sqrt(3) && isHere(about) && Math.abs(about.at[0]) - about.size[0] / 2 < wall + SINKS_IN.wall) wrong.push({ what: "floats", ...about });
    }

    for (const gap of gapsIn(hall)) wrong.push(gap);

    seen.fill(1);
    for (let cube = 0; cube < cubes.length; cube++) {
      const [x, y] = placeOf(cube);
      if (cubes[cube] !== 0 && Math.abs(x) < WAY.half && y > WAY.from && y < WAY.to) seen[cube] = 0;
    }
    for (let cube = 0; cube < cubes.length; cube++) {
      if (cubes[cube] === 0 || seen[cube]) continue;
      const { reach, ...about } = describe(spread([cube]));
      if (reach > CRUMB * Math.sqrt(3) && isHere(about)) wrong.push({ what: "is in the wagon's way", ...about });
    }

    const all = [...things].filter(([, { size }]) => size > 20);
    for (const [i, [owner, one]] of all.entries()) for (const [other, another] of all.slice(i + 1)) {
      const [small, large] = one.size < another.size ? [one, another] : [another, one];
      let both = 0;
      for (const cube of small) if (large.has(cube)) both++;
      if (both / small.size < IN_ANOTHER) continue;
      const nameFor = (which: number) => nameOf(pieces.find((piece) => piece.owner === which)!.mesh);
      const [inside, around] = one.size < another.size ? [owner, other] : [other, owner];
      const { reach: _, ...about } = describe([...small].filter((cube) => cubes![cube] !== 0));
      if (isHere(about)) wrong.push({ what: "is in another thing", ...about, thing: nameFor(inside), how: `${Math.round((both / small.size) * 100)}% of it is in "${nameFor(around)}"` });
    }
    const rounded = (values: readonly number[]) => values.map((value) => Math.round(value * 100) / 100) as [number, number, number];
    return wrong.map((one) => ({ ...one, at: rounded(one.at), size: rounded(one.size) }));
  }

  /** Holes that somebody has cut and nobody has put the wood behind. Goes straight out through each place of the walls of the hall that `cubes` has. */
  function gapsIn(hall: number): Misplaced[] {
    const { tunnel, daylight } = rideNow();
    if (tunnel.halls[hall]!.open) return [];
    const { outside: mesh } = daylight as unknown as { outside: THREE.Mesh<THREE.InstancedBufferGeometry> };
    const [holes, sizes] = [mesh.geometry.getAttribute("aHole"), mesh.geometry.getAttribute("aSize")];
    const panels = Array.from({ length: mesh.visible ? mesh.geometry.instanceCount : 0 }, (_, i) => ({ x: holes.getX(i), y: holes.getY(i), into: -hall * HALL_LENGTH - holes.getZ(i), width: sizes.getX(i), height: sizes.getY(i) }));
    const [across, up, along] = [GRID.x, GRID.y, GRID.z];
    const inside = Math.floor((HALL.side - (tunnel.style.wall - 0.4)) / CUBE);
    const wrong: Misplaced[] = [];
    for (const side of [-1, 1]) {
      const isOpen = (j: number, k: number): boolean => {
        const [y, into] = [(j + 0.5) * CUBE - HALL.below, (k + 0.5) * CUBE - MARGIN];
        if (j < 0 || j >= up || y < GAP.from || y > GAP.to || into < 0 || into > HALL_LENGTH) return false;
        for (let i = 0; i <= inside; i++) if (cubes![(k * up + j) * across + (side < 0 ? i : across - 1 - i)] !== 0) return false;
        return !panels.some((panel) => Math.sign(panel.x) === side && Math.abs(panel.y - y) < panel.height + CUBE && Math.abs(panel.into - into) < panel.width + CUBE);
      };
      const seen = new Set<number>();
      for (let k = 0; k < along; k++) for (let j = 0; j < up; j++) {
        if (seen.has(k * up + j) || !isOpen(j, k)) continue;
        const gap = [[j, k] as [number, number]];
        seen.add(k * up + j);
        for (let next = 0; next < gap.length; next++) {
          const [high, far] = gap[next]!;
          for (const [a, b] of [[high + 1, far], [high - 1, far], [high, far + 1], [high, far - 1]] as [number, number][]) {
            if (seen.has(b * up + a) || !isOpen(a, b)) continue;
            seen.add(b * up + a);
            gap.push([a, b]);
          }
        }
        const reach = (of: 0 | 1) => {
          const all = gap.map((place) => place[of]);
          const [low, high] = [all.reduce((a, b) => Math.min(a, b)), all.reduce((a, b) => Math.max(a, b))];
          return { size: (high - low + 1) * CUBE, middle: ((low + high + 1) / 2) * CUBE };
        };
        const [height, width] = [reach(0), reach(1)];
        // A crack may be long.
        if (gap.length * CUBE * CUBE < GAP.across ** 2 || Math.min(height.size, width.size) < GAP.across) continue;
        wrong.push({ what: "has nothing behind it", thing: `a hole in the ${side < 0 ? "left" : "right"} wall`, at: [side * tunnel.style.wall, height.middle - HALL.below, width.middle - MARGIN], size: [0, height.size, width.size] });
      }
    }
    return wrong;
  }

  return { misplacedIn, nameOf };
}
