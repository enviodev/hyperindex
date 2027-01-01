import * as THREE from "three";
import { HELD, WORDS } from "../../src/engine/closer.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { line } from "../../src/world/line.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { paintAt } from "../light/paint.ts";
import { type Drawn, isIn, openMisplaced } from "../shared/misplaced.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { shownMeshes } from "./eye.ts";
import { colorOf, contrastOf, hexOf } from "./paints.ts";
import { type Lettering, type Paper, paperOf } from "./recording-canvas.ts";
import { type Moment, type Recorder, recordRide, type Screen } from "./recording.ts";
import { type Met, SightLines } from "./sight-lines.ts";
import { SCREENS, type World } from "./world.ts";

/** Somebody looks again after so many metres, degrees or seconds, whichever comes first. */
const LOOKS_AFTER = { metres: 0.3, degrees: 4, seconds: 0.5 };
/** Nearer than this, seen from the eye, something is a part of the paper: metres, and a share of the way there. */
const ON_PAPER = { metres: 0.03, share: 0.01 };
/** Metres behind wax in which there has to be what it is on. */
const BEHIND = 0.4;
/** Degrees between the eye and the way that words face, from which on they are too narrow. */
const FACING = 75;
/** Metres from which on nobody reads anything. */
const FAR = 22;
/** Of words, from their middle: four of these five have to be seen. */
const ALONG = [-0.45, -0.22, 0, 0.22, 0.45];
const ENOUGH = 0.8;

/** The share of its width that a word needs beside it before its paper ends. */
export const SPARE = 0.02;

/** A word is where the same place of its picture is on a thing. */
interface Hit {
  at: THREE.Vector3;
  normal: THREE.Vector3;
}
const hits = new WeakMap<THREE.BufferGeometry, Map<string, Hit[]>>();
/** Every place on a thing that shows this place of its picture, in its own space. */
function hitsOf(geometry: THREE.BufferGeometry, u: number, v: number): readonly Hit[] {
  const known = hits.get(geometry) ?? new Map<string, Hit[]>();
  hits.set(geometry, known);
  const key = `${u.toFixed(5)} ${v.toFixed(5)}`, found = known.get(key) ?? [];
  if (known.has(key)) return found;
  known.set(key, found);
  const { position, uv } = geometry.attributes, corners = geometry.index?.count ?? position!.count;
  const corner = (i: number) => geometry.index?.getX(i) ?? i;
  for (let i = 0; i + 2 < corners; i += 3) {
    const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
    const [ax, ay, bx, by, cx, cy] = [uv!.getX(a), uv!.getY(a), uv!.getX(b), uv!.getY(b), uv!.getX(c), uv!.getY(c)];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const second = ((u - ax) * (cy - ay) - (v - ay) * (cx - ax)) / area, third = ((bx - ax) * (v - ay) - (by - ay) * (u - ax)) / area;
    if (!(second >= -1e-6 && third >= -1e-6 && second + third <= 1 + 1e-6)) continue;
    const triangle = new THREE.Triangle().setFromAttributeAndIndices(position!, a, b, c);
    const at = new THREE.Vector3().addScaledVector(triangle.a, 1 - second - third).addScaledVector(triangle.b, second).addScaledVector(triangle.c, third);
    if (!found.some((other) => other.at.distanceTo(at) < 1e-4)) found.push({ at, normal: triangle.getNormal(new THREE.Vector3()) });
  }
  return found;
}

/** Words on one thing in the scene, wherever that is now. In line space, as the scene has it. */
export interface Written {
  words: Lettering;
  mesh: Drawn;
  instance: number;
  isBent: boolean;
  /** Five places along them. */
  places: readonly THREE.Vector3[];
  /** The upper edge of their middle. */
  top: THREE.Vector3;
  normal: THREE.Vector3;
  /** They go over the edge of their own part of a shared picture. */
  isCutOff: boolean;
  /** Everything that is written there now, these words too. */
  beside: readonly string[];
}
/** Which part of a shared picture one of many shows. */
interface Cell {
  left: number;
  bottom: number;
  wide: number;
  high: number;
}
const WHOLE: Cell = { left: 0, bottom: 0, wide: 1, high: 1 };
const pictureOf = (mesh: THREE.Mesh): THREE.Texture | null => {
  const { map, emissiveMap, visible } = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
  return visible ? (map ?? emissiveMap ?? null) : null;
};
/** Everything that is written on anything in a scene, seen or not. */
export function* writtenIn(scene: THREE.Object3D, isWanted: (at: THREE.Vector3, isBent: boolean) => boolean = () => true): Generator<Written> {
  const [at, matrix, one] = [new THREE.Vector3(), new THREE.Matrix4(), new THREE.Matrix4()];
  for (const { mesh, isBent } of shownMeshes(scene)) {
    const map = pictureOf(mesh), paper = paperOf(map?.image);
    if (!map || !paper || paper.letterings.length === 0 || !mesh.geometry.getAttribute("uv")) continue;
    map.updateMatrix();
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const back = map.matrix.clone().invert();
    const toUv = (x: number, y: number) => new THREE.Vector2(x / paper.width, map.flipY ? 1 - y / paper.height : y / paper.height).applyMatrix3(back);
    const cells = mesh instanceof THREE.InstancedMesh ? mesh.geometry.getAttribute("aExtra") : undefined;
    for (let instance = 0; instance < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); instance++) {
      matrix.copy(mesh.matrixWorld);
      if (mesh instanceof THREE.InstancedMesh) matrix.multiply(one.fromArray(mesh.instanceMatrix.array, instance * 16));
      if (!isWanted(at.copy(mesh.geometry.boundingSphere!.center).applyMatrix4(matrix), isBent)) continue;
      if (Math.abs(matrix.determinant()) < 1e-12) continue;
      const cell = cells?.itemSize === 4 ? { left: cells.getX(instance), bottom: cells.getY(instance), wide: cells.getZ(instance), high: cells.getW(instance) } : WHOLE;
      const written = [...placedIn(paper, cell, toUv)], beside = written.map(({ text }) => text);
      for (const words of written) yield* placesOf(words, { beside, mesh: mesh as Drawn, instance, isBent, matrix, cell, toUv });
    }
  }
}
type ToUv = (x: number, y: number) => THREE.Vector2;
/** The words whose middle is in one part of a picture. */
const placedIn = (paper: Paper, cell: Cell, toUv: ToUv): Lettering[] => (cell === WHOLE ? paper.letterings : paper.letterings.filter(({ x, y }) => {
  const spot = toUv(x, y);
  return spot.x >= cell.left && spot.y >= cell.bottom && spot.x <= cell.left + cell.wide && spot.y <= cell.bottom + cell.high;
}));
function* placesOf(words: Lettering, { mesh, instance, isBent, matrix, beside, cell, toUv }: { mesh: Drawn; instance: number; isBent: boolean; matrix: THREE.Matrix4; beside: readonly string[]; cell: Cell; toUv: ToUv }): Generator<Written> {
  const [cos, sin] = [Math.cos(words.turned), Math.sin(words.turned)];
  const spotIn = (right: number, up: number) => {
    const { x, y } = toUv(words.x + cos * right + sin * up, words.y + sin * right - cos * up);
    return { u: (x - cell.left) / cell.wide, v: (y - cell.bottom) / cell.high };
  };
  const isInside = ({ u, v }: { u: number; v: number }) => u >= 0 && v >= 0 && u <= 1 && v <= 1;
  const placesAt = (right: number, up: number) => {
    const spot = spotIn(right, up);
    return isInside(spot) ? hitsOf(mesh.geometry, spot.u, spot.v) : [];
  };
  const nearest = (to: Hit, among: readonly Hit[]) => [...among].sort((one, other) => one.at.distanceToSquared(to.at) - other.at.distanceToSquared(to.at))[0];
  const tops = placesAt(0, words.pixels / 2);
  const isCutOff = cell !== WHOLE && [-1, 1].some((end) => !isInside(spotIn(words.width * end * (0.5 + SPARE), 0)));
  // A roll of tape says it more than once, and a tag on both of its sides.
  for (const middle of placesAt(0, 0)) {
    const top = nearest(middle, tops);
    if (!top) continue;
    const places = ALONG.flatMap((share) => nearest(middle, placesAt(words.width * share, 0)) ?? []);
    yield { words, mesh, instance, isBent, places: places.map(({ at }) => at.clone().applyMatrix4(matrix)), top: top.at.clone().applyMatrix4(matrix), normal: middle.normal.clone().transformDirection(matrix), isCutOff, beside };
  }
}

// ---- What it is ----

/** `mustBeRead` carries the story, and is read straight ahead. `reward` is any other joke: whoever wants it may put a finger on it. `drawn` isn't there to be read. */
export type Kind = "mustBeRead" | "reward" | "drawn";
interface Family {
  /** Of `nameOf` in ../shared/misplaced.ts. */
  fits: RegExp;
  kind: Kind;
  /** Whoever presses it stands before it for as long as they like. Some of it is so small that it is made to be read only then. */
  leansIn?: "to read it at all" | "to read it at leisure";
  /** Who can change it. */
  file: string;
}
const CLOSER: Record<Screen, number> = { computer: 1, phone: HELD };
/** By what a thing is called, so that a new tag, print or scene is in one of them by itself. The first that fits. */
const FAMILIES = {
  tag: { fits: /^tag$/, kind: "mustBeRead", leansIn: "to read it at all", file: "src/world/cards.ts" },
  "date card": { fits: /^date card$/, kind: "mustBeRead", file: "src/world/cards.ts" },
  note: { fits: /^a piece of the ride's tunnel \(plane/, kind: "mustBeRead", leansIn: "to read it at leisure", file: "src/story/notes.ts" },
  arch: { fits: /^way in /, kind: "reward", file: "src/world/tunnel.ts" },
  print: { fits: /^(sticker|peeledSticker)$/, kind: "reward", file: "src/world/prints.ts" },
  wagon: { fits: /ride's cart/, kind: "mustBeRead", file: "src/world/wagon.ts, or src/cabin/furniture.ts for a souvenir" },
  toy: { fits: /ride's lyingToys|^lying-/, kind: "reward", file: "src/toys/models" },
  scene: { fits: /ride's sights/, kind: "mustBeRead", file: "src/ride/sights" },
  end: { fits: /ride's ending|ride's setPiece/, kind: "mustBeRead", file: "src/ride/endings" },
  job: { fits: /ride's jobs|^envelope of paper:|^card #/, kind: "reward", file: "src/play/jobs, or src/world/tunnel.ts for an envelope" },
  dial: { fits: /^something without a name \(circle, #ffffff\)/, kind: "mustBeRead", file: "src/ride/set-pieces-late.ts" },
  label: { fits: /\(something without a name\)|^something without a name \(plane, #ffffff\)/, kind: "reward", file: "whoever makes a Label of it" },
} as const satisfies Record<string, Family>;
export type FamilyId = keyof typeof FAMILIES;
/** What nobody has to read, and why. */
const DRAWN: readonly { family: FamilyId; texts: readonly string[]; because: string }[] = [
  { family: "wagon", texts: ["LAMP", "SPEED", "No. 9"], because: "The needle and the switch say it, and it's on every ride." },
  { family: "wagon", texts: ["WAS IT NOTHING?", ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].flatMap((number) => ["you", "a duck"].map((by) => `Evidence number ${number}, found by ${by}`))], because: "The same stamp is on every card: what is new stands between." },
  { family: "wagon", texts: ["1", "2", "3", "4", "5"], because: "They count the steps of a job, and those that wait are pale." },
  { family: "dial", texts: [".60", ".70", ".80", ".90", "1.00"], because: "Marks on a scale: the needle that falls is the story." },
  { family: "toy", texts: ["tungsten"], because: "A stamp in the metal, for whoever takes the cube home." },
  { family: "toy", texts: ["do not wear", "size: only for", "looking at"], because: "A label in a shoe, for whoever takes the pair home." },
];
export const familyOf = (name: string): FamilyId | null => (Object.keys(FAMILIES) as FamilyId[]).find((id) => FAMILIES[id].fits.test(name)) ?? null;
export function kindOf(family: FamilyId, text: string): Kind {
  return DRAWN.some((one) => one.family === family && one.texts.includes(text)) ? "drawn" : FAMILIES[family].kind;
}
const closerFor = (family: FamilyId, screen: Screen): number => {
  const { kind, leansIn }: Family = FAMILIES[family];
  return leansIn === "to read it at all" ? WORDS : kind === "reward" ? CLOSER[screen] : 1;
};

// ---- What could be read of it ----

/** Every limit, with where it comes from. */
export const LIMITS = {
  /** See test/whole/look-limits.ts: measured on signs that could be read. */
  letters: { computer: LOOK_LIMITS.words.sign.mouse, phone: LOOK_LIMITS.words.sign.touch } satisfies Record<Screen, number>,
  /** WCAG 2.2, 1.4.3. Large is 24 pixels, on both screens. */
  contrast: { usual: 4.5, large: 3, largeFrom: 24 },
  /** A calm reader does 200 words a minute, and half a second goes into finding them. What stays before the eyes once it is pressed only has to be there until a hand is on it. */
  seconds: { finds: 0.5, wordsASecond: 3.3, pressed: 1 },
  /** The share of all lines that may be `drawn`. */
  drawn: 0.08,
};
const wordsIn = (texts: readonly string[]): number => texts.join(" ").split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
/** Seconds that whoever wants to read all of it needs. */
export const secondsFor = (family: FamilyId | null, texts: readonly string[]): number => {
  const { finds, wordsASecond, pressed } = LIMITS.seconds;
  return finds + (family && (FAMILIES[family] as Family).leansIn ? pressed : wordsIn(texts) / wordsASecond);
};

export interface TextLine {
  text: string;
  /** Height of the letters in the window at the best place from which they could be seen, straight ahead. 0 if they never could. */
  pixels: number;
  /** For how long they could be read: large enough, with nothing before them, and not from the side. With a finger on it if that is what it takes. */
  seconds: number;
  /** Null if nobody knows what they stand on. */
  contrast: number | null;
  /** Of ink and ground. */
  colors: string;
  /** They stay on their paper, with a bit to spare. */
  isOnPaper: boolean;
}
/** Everything of one kind that is written on one thing at one time. */
export interface Sign {
  ride: string;
  screen: Screen;
  hall: number;
  side: "left" | "right" | "wagon";
  name: string;
  family: FamilyId | null;
  kind: Kind | null;
  lines: TextLine[];
}
type Found = Omit<Sign, "lines"> & { lines: Map<string, TextLine & { lastRead: number }> };

/** What wax is on: a sheet of paper that is stuck on as well, or the wall itself. Null if nobody knows. */
function groundBelow({ mesh, instance }: Written, next: (skips: (mesh: THREE.Mesh, instance: number) => boolean) => Met | null): string | null {
  const gone = new Set([`${mesh.id} ${instance}`]);
  for (let met: Met | null; (met = next((one, at) => gone.has(`${one.id} ${at}`))); gone.add(`${met.mesh.id} ${met.instance}`)) {
    const { geometry } = met.mesh, map = pictureOf(met.mesh), paper = paperOf(map?.image), { uv } = geometry.attributes;
    const corners = [0, 1, 2].map((corner) => geometry.index?.getX(met!.triangle * 3 + corner) ?? met!.triangle * 3 + corner) as [number, number, number];
    const paint = paintAt(met.mesh, met.instance, corners[0], new THREE.Color());
    if (!map || !paper || !uv) return `#${paint.getHexString()}`;
    const [a, b, c] = corners.map((corner) => new THREE.Vector2().fromBufferAttribute(uv as THREE.BufferAttribute, corner)) as [THREE.Vector2, THREE.Vector2, THREE.Vector2];
    const spot = a.clone().multiplyScalar(1 - met.second - met.third).addScaledVector(b, met.second).addScaledVector(c, met.third);
    const cell = met.mesh instanceof THREE.InstancedMesh ? geometry.getAttribute("aExtra") : undefined;
    if (cell?.itemSize === 4) spot.set(cell.getX(met.instance) + spot.x * cell.getZ(met.instance), cell.getY(met.instance) + spot.y * cell.getW(met.instance));
    map.updateMatrix();
    spot.applyMatrix3(map.matrix);
    const up = spot.y - Math.floor(spot.y);
    const color = paper.colorAt({ x: (spot.x - Math.floor(spot.x)) * paper.width, y: (map.flipY ? 1 - up : up) * paper.height });
    if (!color) return null;
    // A hole in what is stuck on: whatever is behind it is seen.
    if (color[3] >= 0.5) return `#${new THREE.Color(hexOf(color)).multiply(paint).getHexString()}`;
  }
  return null;
}

/** Goes along on a ride, and finds out what could be read on the way. It knows nothing of the light: a dark hall counts as a lit one. */
export class Reader {
  private readonly found = new Map<string, Found>();
  private readonly names = new Map<THREE.Object3D, string>();
  private last: { z: number; second: number; way: THREE.Quaternion } | null = null;
  private readonly ride: string;
  private readonly screen: Screen;
  private readonly isThorough: boolean;
  /** Whoever is thorough goes on looking at what could be read already, for the best place of each: that takes three times as long. */
  constructor({ ride, screen, isThorough = false }: { ride: string; screen: Screen; isThorough?: boolean }) {
    [this.ride, this.screen, this.isThorough] = [ride, screen, isThorough];
  }
  get signs(): Sign[] {
    return [...this.found.values()].map((sign) => ({ ...sign, lines: [...sign.lines.values()].map(({ lastRead: _, ...one }) => one) }));
  }

  /** To be called with every picture. */
  each({ ride, second }: Pick<Moment, "ride" | "second">): void {
    const { camera } = ride.hands, way = camera.getWorldQuaternion(new THREE.Quaternion());
    const { last } = this;
    if (last && Math.abs(ride.z - last.z) < LOOKS_AFTER.metres && way.angleTo(last.way) < THREE.MathUtils.degToRad(LOOKS_AFTER.degrees) && second - last.second < LOOKS_AFTER.seconds) return;
    this.last = { z: ride.z, second, way };
    this.look(ride, last ? second - last.second : 0);
  }
  private look(ride: Ride, seconds: number): void {
    const { scene, services, hands: { camera } } = ride;
    scene.updateMatrixWorld();
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), sight = new THREE.Vector3();
    // Whatever is a lot larger than this has the wagon in it.
    const isNear = (at: THREE.Vector3, isBent: boolean) => (isBent ? line.toWorld(at, sight) : sight.copy(at)).distanceTo(eye) < FAR + 4;
    /** Where a place is in the window. Null if it isn't in it. */
    const spotOf = (place: THREE.Vector3, isBent: boolean) => {
      const { x, y, z } = (isBent ? line.toWorld(place, new THREE.Vector3()) : place.clone()).applyMatrix4(toView);
      const { width, height } = SCREENS[this.screen];
      const spot = { x: (width / 2) * (1 + (x * camera.projectionMatrix.elements[0]!) / -z), y: (height / 2) * (1 - (y * camera.projectionMatrix.elements[5]!) / -z) };
      return z < 0 && spot.x >= 0 && spot.y >= 0 && spot.x <= width && spot.y <= height ? spot : null;
    };
    const toView = camera.matrixWorld.clone().invert();
    const asked = [...writtenIn(scene, isNear)].flatMap((written) => {
      const { places, isBent, mesh } = written;
      if (places.length < ALONG.length || isIn(mesh, services.cueCard.group)) return [];
      const [middle, normal] = [places[2]!, written.normal.clone()];
      const at = isBent ? line.toWorld(middle, new THREE.Vector3()) : middle.clone();
      if (isBent) normal.applyQuaternion(line.at(middle.z).turn);
      const from = eye.clone().sub(at), metres = from.length();
      if (metres > FAR || from.normalize().dot(normal) < Math.cos(THREE.MathUtils.degToRad(FACING))) return [];
      const spots = places.map((place) => spotOf(place, isBent));
      if (spots.filter((spot) => spot !== null).length < ENOUGH * ALONG.length) return [];
      const [spot, above] = [spots[2], spotOf(written.top, isBent)];
      if (!spot || !above) return [];
      const { sign, one } = this.lineOf(ride, written);
      const isKnown = !this.isThorough && isInkSettled(one) && one.seconds >= secondsFor(sign.family, [...sign.lines.keys()]);
      return isKnown || sign.kind === "drawn" ? [] : [{ written, sign, one, spots, pixels: 2 * Math.hypot(above.x - spot.x, above.y - spot.y) }];
    });
    if (asked.length === 0) return;
    // What is stuck on is as thin as paper, and hides nothing.
    const isStuckOn = (mesh: THREE.Mesh) => mesh instanceof THREE.InstancedMesh && pictureOf(mesh) !== null && ([mesh.material].flat()[0]!.transparent || [mesh.material].flat()[0]!.alphaTest > 0);
    const sights = new SightLines(scene, eye);
    for (const { written, sign, one, spots, pixels } of asked) {
      const { words, mesh, isBent, places } = written;
      const worlds = places.map((place) => (isBent ? line.toWorld(place, new THREE.Vector3()) : place));
      const towards = sights.towards(worlds);
      const isSeen = (place: THREE.Vector3, i: number) => spots[i] !== null && (towards.first(place, { skips: isStuckOn })?.metres ?? Infinity) > place.distanceTo(eye) * (1 - ON_PAPER.share) - ON_PAPER.metres;
      // The middle is the likeliest to tell, and of five only one may be hidden.
      let hidden = 0;
      for (const i of [2, 1, 3, 0, 4]) if (hidden < 2 && !isSeen(worlds[i]!, i)) hidden++;
      if (hidden > ALONG.length * (1 - ENOUGH) + 1e-6) continue;
      if (one.contrast === null && words.isOnNothing) {
        const ground = groundBelow(written, (skips) => towards.first(worlds[2]!, { beyond: BEHIND, skips }));
        const ink = `#${paintAt(mesh, written.instance, 0, new THREE.Color()).multiply(new THREE.Color(words.color)).getHexString()}`;
        if (ground) [one.contrast, one.colors] = [contrast(ink, ground), `${ink} on ${ground}`];
      }
      one.pixels = Math.max(one.pixels, pixels);
      // What is there twice is read once.
      if (pixels * (sign.family ? closerFor(sign.family, this.screen) : 1) < LIMITS.letters[this.screen] || one.lastRead === this.last!.second) continue;
      one.lastRead = this.last!.second;
      one.seconds += seconds;
    }
  }
  private lineOf(ride: Ride, { words, mesh, places, isCutOff, beside }: Written): { sign: Found; one: TextLine & { lastRead: number } } {
    const isOneOfMany = mesh instanceof THREE.InstancedMesh, at = places[2]!;
    const name = this.names.get(mesh) ?? openMisplaced(() => ride, () => []).nameOf(mesh, isOneOfMany ? 0 : -1);
    this.names.set(mesh, name);
    const isAboard = isIn(mesh, ride.cart.wagon.group);
    const hall = isAboard ? -1 : Math.floor(-at.z / HALL_LENGTH), side = isAboard ? "wagon" : at.x < 0 ? "left" : "right";
    const family = familyOf(name), kind = family && kindOf(family, words.text);
    // Many share a sheet, so each of those is known by where it is. A tag swings out while it is read.
    const key = `${kind} ${isOneOfMany ? `${name} ${side} ${family === "tag" ? hall : at.z.toFixed(1)}` : mesh.uuid} ${beside.join("|")}`;
    const sign = this.found.get(key) ?? { ride: this.ride, screen: this.screen, hall, side, name, family, kind, lines: new Map<string, TextLine & { lastRead: number }>() };
    this.found.set(key, sign);
    const one = sign.lines.get(words.text) ?? { text: words.text, pixels: 0, seconds: 0, contrast: contrast(words.color, words.ground), colors: `${words.color} on ${words.ground}`, isOnPaper: words.room >= SPARE && !isCutOff, lastRead: -1 };
    sign.lines.set(words.text, one);
    return { sign, one };
  }
}
/** Paler ink is enough for large letters, so between the two limits it takes the best place to tell. */
const isInkSettled = ({ contrast, pixels }: TextLine): boolean => contrast !== null && (contrast >= LIMITS.contrast.usual || contrast < LIMITS.contrast.large || pixels >= LIMITS.contrast.largeFrom);
const contrast = (ink: string, ground: string | null): number | null => {
  const [upper, lower] = [colorOf(ink), colorOf(ground ?? "")];
  return upper && lower ? contrastOf(upper, lower) : null;
};

// ---- The judges of it ----

export type WordsJudgeId = "too small" | "too short a time" | "never in the picture" | "too pale" | "on nobody knows what" | "without a kind" | "over its paper";
export interface WordsFault extends Pick<Sign, "ride" | "hall" | "side" | "family"> {
  text: string;
  what: WordsJudgeId;
  /** On which of them. Null: what is wrong has nothing to do with the screen. */
  screen: Screen | null;
  number: number;
  limit: number;
  /** Of ink and ground, if they are what is wrong. */
  colors?: string;
}
const round = (value: number): number => Math.round(value * 100) / 100;
/** Seconds: a look more or less. */
const A_LOOK = 0.1;
/** What hangs in many places, a notice on every door for instance, only has to be read at one of them. */
function atItsBest(signs: readonly Sign[]): (Omit<Sign, "lines"> & TextLine & { needed: number })[] {
  const best = new Map<string, Omit<Sign, "lines"> & TextLine & { needed: number }>();
  for (const { lines, ...sign } of signs) for (const one of lines) {
    const texts = lines.map(({ text }) => text), key = [sign.ride, sign.screen, sign.name.split(" (")[0], ...texts, "", one.text].join("|"), known = best.get(key);
    if (!known || one.seconds > known.seconds || (one.seconds === known.seconds && one.pixels > known.pixels)) best.set(key, { ...sign, ...one, needed: secondsFor(sign.family, texts) });
  }
  return [...best.values()];
}
/** Everything that somebody couldn't read, of signs that have been looked at on both screens. */
export function wrongWithWords(signs: readonly Sign[]): WordsFault[] {
  const all = atItsBest(signs);
  const keyOf = ({ ride, family, text }: Pick<WordsFault, "ride" | "family" | "text">) => [ride, family, text].join("|");
  /** Whoever is large only on one screen is small on the other. */
  const least = new Map<string, number>();
  for (const one of all) least.set(keyOf(one), Math.min(least.get(keyOf(one)) ?? Infinity, one.pixels));
  const faults = new Map<string, WordsFault>();
  for (const one of all) {
    const { ride, hall, side, screen, family, kind, text, pixels, seconds, needed, contrast, colors, isOnPaper } = one;
    const tell = (what: WordsJudgeId, number: number, limit: number, more: { on?: Screen; colors?: string } = {}) => void faults.set([keyOf(one), what, more.on].join("|"), { ride, hall, side, family, text, what, screen: more.on ?? null, number: round(number), limit: round(limit), ...(more.colors !== undefined && { colors: more.colors }) });
    if (!family || !kind) tell("without a kind", 0, 1);
    if (!isOnPaper) tell("over its paper", 0, SPARE);
    if (!family || !kind || kind === "drawn") continue;
    const high = pixels * closerFor(family, screen);
    if (pixels === 0) tell("never in the picture", 0, LIMITS.letters[screen], { on: screen });
    else if (high < LIMITS.letters[screen]) tell("too small", high, LIMITS.letters[screen], { on: screen });
    else if (seconds + A_LOOK < needed) tell("too short a time", seconds, needed, { on: screen });
    // Nobody has been near enough to find out.
    if (pixels === 0) continue;
    const stands = least.get(keyOf(one))! >= LIMITS.contrast.largeFrom ? LIMITS.contrast.large : LIMITS.contrast.usual;
    if (contrast === null) tell("on nobody knows what", 0, stands, { colors });
    else if (contrast < stands) tell("too pale", contrast, stands, { colors });
  }
  return [...faults.values()];
}
/** What was known to be wrong with a text, and by how much. */
export type KnownFaults = Readonly<Record<string, number>>;
export const whatOf = ({ what, screen }: Pick<WordsFault, "what" | "screen">): string => (screen ? `${what} on a ${screen}` : what);
/** From bad to better: letters that have grown are perhaps still gone too soon. */
const LEGIBLE: readonly WordsJudgeId[] = ["never in the picture", "too small", "too short a time"];
/** A known fault isn't worse for a tenth: somebody looks a moment earlier or later. */
const NO_WORSE = 0.9;
export function isWorseThan(known: KnownFaults, { what, screen, number }: Pick<WordsFault, "what" | "screen" | "number">): boolean {
  if (LEGIBLE.slice(0, Math.max(0, LEGIBLE.indexOf(what))).some((worse) => whatOf({ what: worse, screen }) in known)) return false;
  return !(number >= (known[whatOf({ what, screen })] ?? Infinity) * NO_WORSE);
}
export const fileOf = (family: FamilyId | null): string => (family ? FAMILIES[family].file : "test/model/texts.ts");
export const toldOf = ({ ride, hall, side, family, text, what, screen, number, limit, colors }: WordsFault): string =>
  `${ride}, ${hall < 0 ? "the wagon" : `hall ${hall}, ${side}`}: "${text}" is ${what}${screen ? ` on a ${screen}` : ""}${colors ? ` (${colors})` : ""}: ${number}, and needs ${limit}. See ${fileOf(family)}`;
/** The share of all that is written that nobody has to read. What is on every ride counts once. */
export function drawnShare(signs: readonly Sign[]): number {
  const kinds = new Map(signs.flatMap(({ family, kind, lines }) => lines.map(({ text }) => [`${family} ${text}`, kind] as const)));
  return [...kinds.values()].filter((kind) => kind === "drawn").length / kinds.size;
}
/** Of `DRAWN`, whatever has no reason that somebody could argue with. */
export const drawnWithoutReason = (): string[] => DRAWN.filter(({ because }) => because.split(" ").length < 5).map(({ texts }) => texts.join(", "));

/** Plays a ride and tells everything that is written on it. */
export async function readRide(world: World, ride: string, screen: Screen, { isThorough = false, put }: { isThorough?: boolean; put?: Recorder["put"] } = {}): Promise<Sign[]> {
  const reader = new Reader({ ride, screen, isThorough });
  await recordRide(world, { ride, screen, player: "does it", ...(put && { put }), each: (now) => reader.each(now) });
  return reader.signs;
}
