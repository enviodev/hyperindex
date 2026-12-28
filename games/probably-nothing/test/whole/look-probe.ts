// What the checks of looks ask the scene. Opened by ./probe.ts, so nobody who plays has it. It measures what stands there, and
// goes to a hall as `Ride.skipTo` does. All of it is in line space, where a ride is straight: see src/world/line.ts.
import * as THREE from "three";
import { Cabin } from "../../src/cabin/cabin.ts";
import { Ride } from "../../src/ride/ride.ts";
import type { Hands, Readable } from "../../src/play/hands.ts";
import type { Place, Services } from "../../src/services.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { line } from "../../src/world/line.ts";
import type { Lettering } from "./lettering.ts";
import { type LightAt, openLight } from "./light-probe.ts";
import type { Spot } from "./probe.ts";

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
/** A surface with writing on it, as it is in the picture now. */
export interface Sign {
  /** The same one from wherever it is seen. */
  id: string;
  text: string;
  /** Its middle in line space. */
  at: [x: number, y: number, z: number];
  /** Pixels of the window that its largest letters are high, and its smallest. */
  largest: number;
  smallest: number;
  /** 0 to 1, of its words: outside of the window, and behind something else. */
  outside: number;
  covered: number;
  /** What is in front of it, if something is. */
  by: string | null;
  /** Belongs to the wagon, or is held before the eyes. */
  isAboard: boolean;
  /** It is the card with what is being said. */
  isSpoken: boolean;
  /** Somebody can lean in to it with a press, and then sees it this much larger. */
  leans: number;
  spot: Spot;
}
export interface LookProbe {
  halls(): number;
  /** To so many halls from the start of a ride, which needn't be a whole number. */
  goTo(halls: number): void;
  /** What is wrong with where things are in one hall. The game has to have taken a step there. */
  misplacedIn(hall: number): Misplaced[];
  /** Whether a scene is played in a hall. */
  hasScene(hall: number): boolean;
  /** Throws a ball from the wagon at the nearest thing on a shelf, or at the duck nearest to the line. Call `landed` once it has flown. */
  throwAt(what: "shelf" | "duck"): void;
  /** Metres past the middle of what it was thrown at that the ball first hit something. Null: it hit nothing. */
  landed(): number | null;
  /** What is in front of a sign is only looked for if its largest letters are at least so many pixels high, for that takes a while. */
  signs(least: number): Sign[];
  /** What is written on the card that speech comes up on. What lies over it may be of the page, too. */
  spokenCard(): Sign[];
  /** How many of the corners of GM-9's two blocks, eyes and hands are outside of the window. */
  storytellerOutside(): number;
  /** The ride itself turns the view to something, and not the player. */
  isGlancing(): boolean;
  /** Where the thing of a hall that something is said about is in the window, in pixels: its scene, or a place in it. */
  spotOf(about: "scene" | readonly [x: number, y: number, into: number], hall: number): { x: number; y: number } | null;
  /** How much of the scene of a hall the wagon and GM-9 stand in front of, 0 to 1. Null where there is no scene. */
  sceneHidden(hall: number): number | null;
  /** The share of the picture that sunlight is in, as a beam or as the patch where one lands, 0 to 1. A hall lit evenly has none. */
  sunlit(): number;
  /** The wagon stays where it is until it is let go. */
  hold(isHeld: boolean): void;
  /** The torch in the hand of whoever is in the room, as when that is dark. */
  takeTorch(): void;
  /** What is under a pointer there, and how the light and the eye do on it. Null for nothing, and for leaves, which are full of holes. */
  light(at: Spot): LightAt | null;
  /** Waits until the graphics card is done, as a real one is before the next picture. */
  finishDrawing(): void;
}
declare global {
  interface Window {
    wholeLooks?: LookProbe;
  }
}

/** Metres along the edge of one of the little cubes that a hall is cut into. A gap has to be wider than one to be seen as one. */
const CUBE = 0.04;
const HALL = { side: 4, below: 0.24, high: 5 };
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

type Drawn = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;
interface Piece {
  mesh: Drawn;
  /** Which of many, or -1. */
  instance: number;
  matrix: THREE.Matrix4;
  box: THREE.Box3;
  owner: number;
}

export function openLooks(services: Services, placeNow: () => Place | null): void {
  const { gfx } = services;
  const rideNow = (): Ride => {
    const place = placeNow();
    if (!(place instanceof Ride)) throw new Error("Only a ride has halls.");
    return place;
  };
  const isShown = (object: THREE.Object3D): boolean => object.visible && (!object.parent || isShown(object.parent));
  const isIn = (object: THREE.Object3D | null, root: THREE.Object3D): boolean => object !== null && (object === root || isIn(object.parent, root));
  const isUnbent = (object: THREE.Object3D | null): boolean => object !== null && (object.userData["unbent"] === true || isUnbent(object.parent));
  const materialsOf = ({ material }: Drawn) => [material].flat();
  /** Light in the air, glass and shadows painted on a floor aren't things. */
  const isSolid = (mesh: Drawn) => materialsOf(mesh).some((material) => material.visible && !(material instanceof THREE.ShaderMaterial) && material.blending === THREE.NormalBlending && !(material.transparent && (material.opacity < 0.6 || !material.depthWrite)));

  // ---- Names ----

  const picturesOf = (mesh: Drawn): object[] => [...new Set(materialsOf(mesh).flatMap((material) => ["map", "emissiveMap"].flatMap((name) => (material as unknown as Record<string, THREE.Texture | null | undefined>)[name]?.image ?? [])))];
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
    const words = instance < 0 ? picturesOf(mesh).flatMap((picture) => window.wholeLettering(picture).map(({ text }) => text)) : [];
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
      if (!object.visible || without.includes(object) || object.userData["unbent"]) return;
      const mesh = object as Drawn;
      if (mesh.isMesh && isSolid(mesh)) {
        mesh.updateWorldMatrix(true, false);
        mesh.geometry.boundingBox ?? mesh.geometry.computeBoundingBox();
        const many = object as THREE.InstancedMesh;
        for (let i = 0; i < (many.isInstancedMesh ? many.count : 1); i++) {
          const matrix = mesh.matrixWorld.clone();
          if (many.isInstancedMesh) matrix.multiply(instanceAt(many, i));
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
  const instanceAt = (mesh: THREE.InstancedMesh, i: number): THREE.Matrix4 => {
    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(i, matrix);
    return matrix;
  };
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

  let thrown: { object: THREE.Mesh; goal: THREE.Vector3; way: THREE.Vector3; past: number | null } | null = null;
  /** 0 is empty. Else one more than the piece that is there. */
  let cubes: Uint16Array | null = null;
  function misplacedIn(hall: number): Misplaced[] {
    const ride = rideNow();
    const { scene, tunnel, cart } = ride;
    const start = -hall * HALL_LENGTH;
    const wall = tunnel.style.wall;
    const own = [cart.group, services.cueCard.group];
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
    for (const [index, piece] of pieces.entries()) {
      const counts = { all: 0, behindWall: 0, underFloor: 0 };
      const reach = { out: 0, down: 0 };
      const isOfHall = isBuilt(piece);
      const mine = isOfHall ? null : (things.get(piece.owner) ?? things.set(piece.owner, new Set()).get(piece.owner)!);
      forEachPoint(piece, (x, y, z) => {
        counts.all++;
        if (Math.abs(x) > wall + SINKS_IN.wall && !openings.some((hole) => Math.abs(hole.z - z) < hole.width / 2 && Math.abs(hole.y - y) < hole.height / 2)) {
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

  // ---- What is written ----

  type Sheet = { triangles: { uv: [number, number][]; at: THREE.Vector3[] }[] };
  const sheets = new WeakMap<THREE.BufferGeometry, Sheet>();
  function sheetOf(geometry: THREE.BufferGeometry): Sheet {
    let sheet = sheets.get(geometry);
    if (!sheet) {
      const [position, uv, { index }] = [geometry.getAttribute("position"), geometry.getAttribute("uv"), geometry];
      const triangles: Sheet["triangles"] = [];
      for (let i = 0; uv && i + 2 < (index?.count ?? position.count); i += 3) {
        const corners = [0, 1, 2].map((corner) => (index ? index.getX(i + corner) : i + corner));
        triangles.push({ uv: corners.map((corner) => [uv.getX(corner), uv.getY(corner)]), at: corners.map((corner) => new THREE.Vector3().fromBufferAttribute(position, corner)) });
      }
      sheets.set(geometry, (sheet = { triangles }));
    }
    return sheet;
  }
  /** Where a place of the picture on a thing is on the thing, and in which of its triangles. A little beside its edge still counts. */
  function placeOn({ triangles }: Sheet, u: number, v: number): THREE.Vector3 | null {
    for (const { uv: [a, b, c], at } of triangles) {
      const area = (b![0] - a![0]) * (c![1] - a![1]) - (c![0] - a![0]) * (b![1] - a![1]);
      if (Math.abs(area) < 1e-9) continue;
      const s = ((u - a![0]) * (c![1] - a![1]) - (c![0] - a![0]) * (v - a![1])) / area;
      const t = ((b![0] - a![0]) * (v - a![1]) - (u - a![0]) * (b![1] - a![1])) / area;
      if (s < -0.02 || t < -0.02 || s + t > 1.02) continue;
      return at[0]!.clone().multiplyScalar(1 - s - t).addScaledVector(at[1]!, s).addScaledVector(at[2]!, t);
    }
    return null;
  }

  const ray = new THREE.Raycaster();
  /** Points of the window that are looked through, across and down. */
  const PEEPHOLES = { across: 64, down: 40 };
  function sceneHidden(hall: number): number | null {
    const { camera, cart, people, sights } = rideNow() as unknown as { camera: THREE.PerspectiveCamera; cart: { group: THREE.Group }; people: { group: THREE.Group }; sights: { hall: number; group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[] };
    const groups = sights.filter((sight) => sight.pointIn(hall)).map(({ group }) => group);
    if (groups.length === 0) return null;
    for (const group of [...groups, people.group, cart.group]) group.updateWorldMatrix(true, true);
    camera.updateMatrixWorld();
    const first = (roots: THREE.Object3D[]) => ray.intersectObjects(roots, true).find(({ object }) => isShown(object) && isSolid(object as Drawn))?.distance ?? Infinity;
    let [all, hidden] = [0, 0];
    const { across, down } = PEEPHOLES;
    for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) {
      ray.setFromCamera(new THREE.Vector2(((i + 0.5) / across) * 2 - 1, 1 - ((j + 0.5) / down) * 2), camera);
      const metres = first([...groups, people.group]);
      if (metres === Infinity) continue;
      all++;
      if (first([cart.group]) < metres) hidden++;
    }
    return all === 0 ? null : hidden / all;
  }
  function signs(least: number, among?: THREE.Object3D): Sign[] {
    const place = placeNow();
    if (!place) return [];
    const { camera } = gfx;
    const eye = place instanceof Ride ? place.camera.position : camera.position;
    const readables = [...((place as unknown as { hands?: Hands }).hands?.readables() ?? [])].filter(({ isOutside }) => !isOutside);
    const solids: Drawn[] = [];
    const written: { mesh: Drawn; instance: number; matrix: THREE.Matrix4; words: { word: Lettering; at: THREE.Vector3[] }[]; id: string }[] = [];
    place.scene.traverseVisible((object) => {
      const mesh = object as Drawn;
      if (!mesh.isMesh) return;
      if (isSolid(mesh)) solids.push(mesh);
      if (among && !isIn(mesh, among)) return;
      const map = materialsOf(mesh).map((material) => (material as THREE.MeshStandardMaterial).map).find((picture) => picture?.image && window.wholeLettering(picture.image as object).length > 0);
      if (!map) return;
      const { width, height } = map.image as HTMLCanvasElement;
      const lettering = window.wholeLettering(map.image as object);
      const many = object as THREE.InstancedMesh;
      const extra = mesh.geometry.getAttribute("aExtra");
      for (let i = 0; i < (many.isInstancedMesh ? many.count : 1); i++) {
        // A place in a picture that many share: its corner and its size.
        const [left, low, wide, high] = extra?.itemSize === 4 ? [0, 1, 2, 3].map((n) => extra.getComponent(i, n)) as [number, number, number, number] : [0, 0, 1, 1];
        const words = lettering.flatMap((word) => {
          const at = [...word.corners, [(word.corners[0]![0] + word.corners[2]![0]) / 2, (word.corners[0]![1] + word.corners[2]![1]) / 2] as [number, number]].map(([x, y]) => {
            const spot = new THREE.Vector2(x / width, map.flipY ? 1 - y / height : y / height);
            if (map.matrixAutoUpdate) map.updateMatrix();
            spot.applyMatrix3(map.matrix.clone().invert());
            const [u, v] = [(spot.x - left) / wide, (spot.y - low) / high];
            return u < -0.02 || u > 1.02 || v < -0.02 || v > 1.02 ? null : placeOn(sheetOf(mesh.geometry), u, v);
          });
          return at[4] && at.every((spot) => spot !== null) ? [{ word, at: at as THREE.Vector3[] }] : [];
        });
        if (words.length === 0) continue;
        const matrix = mesh.matrixWorld.clone();
        if (many.isInstancedMesh) matrix.multiply(instanceAt(many, i));
        written.push({ mesh, instance: many.isInstancedMesh ? i : -1, matrix, words, id: "" });
      }
    });
    const { width, height } = services.input.size;
    const isBent = line.on;
    const [bent, straight] = [solids.filter((solid) => !isUnbent(solid)), solids.filter(isUnbent)];
    /** What is nearer to the eye than a place on a sign. What bends with the line is looked for where it was made, and the rest in the world. */
    const inFrontOf = (point: THREE.Vector3, isInWorld: boolean, sign: Drawn): THREE.Intersection | undefined => {
      const look = (from: THREE.Vector3, to: THREE.Vector3, among: Drawn[]) => {
        ray.set(from, to.clone().sub(from).normalize());
        ray.near = 0.04;
        // The card that speech comes up on is near and small: a finger before it is a millimetre there.
        ray.far = from.distanceTo(to) - (isIn(sign, services.cueCard.group) ? 0.001 : 0.03);
        return ray.intersectObjects(among.filter((solid) => solid !== sign || (solid as unknown as THREE.InstancedMesh).isInstancedMesh), false)[0];
      };
      const [inLine, inWorld] = isInWorld ? [isBent ? line.toLine(point, eye.z) : point, point] : [point, line.toWorld(point)];
      return look(eye, inLine, bent) ?? look(camera.position, inWorld, straight);
    };
    return written.flatMap(({ mesh, matrix, words }): Sign[] => {
      const unbent = isUnbent(mesh);
      const toPicture = (at: THREE.Vector3) => (unbent ? at.clone() : line.toWorld(at)).applyMatrix4(camera.matrixWorldInverse);
      let [letters, outside, covered] = [0, 0, 0];
      let [largest, smallest] = [0, Infinity];
      let by: string | null = null;
      const middle = new THREE.Vector3();
      const pictured: THREE.Vector3[][] = [];
      const spot = { x: 0, y: 0 };
      for (const { word, at } of words) {
        const there = at.map((corner) => corner.clone().applyMatrix4(matrix));
        const seen = there.map(toPicture);
        const pixels = seen.map((from) => {
          const { x, y } = from.clone().applyMatrix4(camera.projectionMatrix);
          return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
        });
        const [a, b, , d] = pixels as [Spot, Spot, Spot, Spot, Spot];
        // From behind it is the wrong way round, or behind the eye.
        if (seen.some(({ z }) => z > -0.02) || (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x) <= 0) return [];
        const length = word.text.length;
        letters += length;
        middle.addScaledVector(there[4]!, length);
        spot.x += pixels[4]!.x * length;
        spot.y += pixels[4]!.y * length;
        const boxHigh = Math.hypot(word.corners[3]![0] - word.corners[0]![0], word.corners[3]![1] - word.corners[0]![1]);
        // What a letter would measure in the picture, whichever letters there are.
        const letter = (Math.hypot(d.x - a.x, d.y - a.y) * word.letter) / Math.max(1, boxHigh);
        [largest, smallest] = [Math.max(largest, letter), Math.min(smallest, letter)];
        pictured.push(there);
        const isOut = pixels.map(({ x, y }) => x < -1 || y < -1 || x > width + 1 || y > height + 1);
        if (isOut.some(Boolean)) outside += length;
      }
      const leansTo = letters > 0 ? readables.find(({ at, radius }) => at.distanceTo(middle.clone().divideScalar(letters)) < Math.max(radius, 0.3)) : undefined;
      const leaning = leansTo && place instanceof Ride ? (place as unknown as { viewOf(readable: Readable): number }).viewOf(leansTo) : camera.fov;
      const leans = Math.max(1, Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(leaning / 2)));
      if (largest * leans >= least && outside === 0) for (const [i, [a, b, c, d]] of pictured.entries()) {
        for (const share of [0.12, 0.5, 0.88]) {
          const hit = inFrontOf(a!.clone().lerp(b!, share).lerp(d!.clone().lerp(c!, share), 0.5), unbent, mesh);
          if (hit) [covered, by] = [covered + words[i]!.word.text.length / 3, nameOf(hit.object as Drawn, hit.instanceId ?? -1)];
        }
      }
      if (letters === 0) return [];
      middle.divideScalar(letters);
      const text = words.map(({ word }) => word.text).join(" ");
      const isAboard = unbent || (place instanceof Ride && isIn(mesh, place.cart.group));
      return [{
        id: `${text.slice(0, 40)} ${isAboard ? "aboard" : middle.toArray().map((value) => value.toFixed(1)).join(" ")}`, text, at: middle.toArray() as Sign["at"], largest, smallest,
        outside: outside / letters, covered: covered / letters, by, isAboard, isSpoken: isIn(mesh, services.cueCard.group),
        leans,
        spot: { x: Math.round(spot.x / letters), y: Math.round(spot.y / letters) },
      }];
    });
  }

  /** Pixels across that a picture is made smaller to, and of 255 how much brighter a place has to be for the sun than without it. */
  const SUNLIT = { across: 320, by: 6 };
  /** The same moment is drawn with the sun and without it, and the two are compared. */
  function sunlit(): number {
    const { shafts, shaftsAroundEye, sunlight } = rideNow().daylight as unknown as Record<"shafts" | "shaftsAroundEye" | "sunlight", { mesh: THREE.Mesh }>;
    const canvas = gfx.renderer.domElement, small = new OffscreenCanvas(SUNLIT.across, Math.round((SUNLIT.across * canvas.height) / canvas.width));
    const pen = small.getContext("2d", { willReadFrequently: true })!;
    const drawn = () => {
      gfx.render(0);
      pen.drawImage(canvas, 0, 0, small.width, small.height);
      return pen.getImageData(0, 0, small.width, small.height).data;
    };
    const suns = [shafts, shaftsAroundEye, sunlight].map(({ mesh }) => mesh).filter(({ visible }) => visible);
    const withSun = drawn();
    for (const mesh of suns) mesh.visible = false;
    const without = drawn();
    for (const mesh of suns) mesh.visible = true;
    const light = (picture: Uint8ClampedArray, i: number) => picture[i]! * 0.2126 + picture[i + 1]! * 0.7152 + picture[i + 2]! * 0.0722;
    let lit = 0;
    for (let i = 0; i < withSun.length; i += 4) if (light(withSun, i) - light(without, i) >= SUNLIT.by) lit++;
    return (lit * 4) / withSun.length;
  }

  window.wholeLooks = {
    light: openLight(services, placeNow),
    takeTorch: () => {
      const place = placeNow();
      if (place instanceof Cabin) place.torchHeld = true;
    },
    finishDrawing: () => services.gfx.renderer.getContext().finish(),
    sunlit,
    halls: () => rideNow().tunnel.halls.length,
    goTo: (halls) => rideNow().skipTo(halls),
    misplacedIn,
    hasScene: (hall) => (rideNow() as unknown as { sights: { pointIn(hall: number): THREE.Vector3 | null }[] }).sights.some((sight) => sight.pointIn(hall)),
    throwAt: (what) => {
      const ride = rideNow();
      const goal = new THREE.Vector3();
      if (what === "duck") goal.copy(ride.people.drawn.map(({ root }) => new THREE.Vector3().setFromMatrixPosition(root)).sort((one, other) => Math.abs(one.x) - Math.abs(other.x))[0]!).setY(0.6);
      else goal.copy(ride.tunnel.halls.flatMap(({ records }) => records).filter(({ thing, position }) => thing && ride.z - position.z > 2).sort((one, other) => other.position.z - one.position.z)[0]!.position);
      const object = new THREE.Mesh(new THREE.SphereGeometry(0.1));
      object.position.set(Math.sign(goal.x) * 0.8, 1.2, goal.z + 0.9);
      const way = goal.clone().sub(object.position);
      thrown = { object, goal, way: way.clone().normalize(), past: null };
      ride.physics.add(object, "ball", 0.25, way.multiplyScalar(4).add(new THREE.Vector3(0, 1.2, 0)));
      const { onImpact } = ride.physics;
      // Where it first hits something. After that it rolls about.
      ride.physics.onImpact = (loose, speed) => {
        if (thrown?.object === loose.object) {
          thrown.past = object.position.clone().sub(goal).dot(thrown.way);
          ride.physics.onImpact = onImpact;
        }
        onImpact?.(loose, speed);
      };
    },
    landed: () => thrown!.past,
    signs,
    spokenCard: () => signs(0, services.cueCard.group).map((card) => {
      const above = [-0.2, 0, 0.2].flatMap((share) => [-0.8, 0, 0.8].map((lines) => document.elementFromPoint(card.spot.x + share * innerWidth, card.spot.y + lines * card.smallest))).find((element) => element && element !== gfx.renderer.domElement);
      return above ? { ...card, covered: 1, by: above.outerHTML.slice(0, 80) } : card;
    }),
    isGlancing: () => rideNow().glanceAt !== null,
    spotOf: (about, hall) => {
      const { sights } = rideNow() as unknown as { sights: { pointIn(hall: number): THREE.Vector3 | null }[] };
      const at = about === "scene" ? sights.map((sight) => sight.pointIn(hall)).find((point) => point !== null) : new THREE.Vector3(about[0], about[1], -hall * HALL_LENGTH - about[2]);
      if (!at) return null;
      const { x, y } = line.toWorld(at.clone()).project(gfx.camera);
      return { x: ((x + 1) / 2) * innerWidth, y: ((1 - y) / 2) * innerHeight };
    },
    sceneHidden,
    hold: (isHeld) => void (isHeld ? rideNow().brakes.set("test", 0) : rideNow().brakes.delete("test")),
    storytellerOutside: () => {
      const { group } = rideNow().cart.wagon.gm9;
      group.updateWorldMatrix(true, true);
      let outside = 0;
      group.traverseVisible((part) => {
        if (!(part instanceof THREE.Mesh)) return;
        part.geometry.computeBoundingBox();
        const { min, max } = part.geometry.boundingBox!;
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
          const seen = line.toWorld(part.localToWorld(new THREE.Vector3(x, y, z))).project(gfx.camera);
          // What he stands on may be cut off below, as the wagon is.
          if (Math.abs(seen.x) > 1 || seen.y > 1) outside++;
        }
      });
      return outside;
    },
  };
}
