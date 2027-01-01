import { createHash } from "node:crypto";
import * as THREE from "three";
import { partsOf } from "../../src/engine/count-costs.ts";
import type { Grip } from "../../src/play/hands.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Line, RideLines } from "../../src/story/script.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { nameOf, Picture } from "./eye.ts";
import { SEEN_ENOUGH, SEES_FOR } from "./judges.ts";
import { type Hand, keysOf, pointerOf } from "./hands-of.ts";
import { play, type Played, type Player } from "./play.ts";
import { PICTURE, SCREENS, type World } from "./world.ts";

/** What is written down of every picture, 30 a second. Lengths are metres and angles degrees. */
export const CHANNELS = [
  "second", "z", "speed", "hall",
  /** Of the eyes, in the world, so that a bend of the line turns them too. */
  "yaw", "pitch", "fov",
  /** How far the eyes are turned away from where the line goes. */
  "aside",
  /** 1 while the finger or the mouse is down, and what the pointer has gone since the last picture, in halves of the picture. */
  "isDown", "pointed",
  /** Which of `steps` is asked for and which of `lines` is being said, or -1. */
  "step", "line",
  /** How many things are lit to be used. */
  "lit",
  "isHeld",
  /** All that lamps have done by themselves to the light at the eyes so far, up and down, as shares of it. Riding past a lamp changes nothing here. */
  "wavers",
  /** The share of its speed that somebody or something leaves the wagon, 0 to 1. */
  "brakes",
  /** 1 while a wheel comes off, and while something else has the hands or the eyes for itself: a visit, a board or a page before them. */
  "falls", "happens",
] as const;
export type Channel = (typeof CHANNELS)[number];

export type Screen = keyof typeof SCREENS;
/** How a ride is played: by whom, on what, and with which hand. */
export interface Playing {
  player: Player;
  screen: Screen;
  isStill?: boolean;
  isByKeys?: boolean;
}
/** Something that shines, picture by picture. */
export interface Glow {
  name: string;
  kind: "lamp" | "face";
  /** How bright it is by itself. NaN while it can't be seen from the wagon. */
  levels: Float32Array;
  /** 0 to 1 each, for every picture. Only for lamps. */
  colors: Float32Array | null;
}
export interface SaidLine {
  who: string;
  text: string;
  /** Lines that were said in one go have the same. */
  piece: number;
  /** `story` is told by itself. A `remark` is about what somebody has turned to or touched, and gives way. The rest belongs to a job or an ending. */
  kind: "story" | "remark" | "other";
  from: number;
  /** What the recording of the voice lasts. */
  seconds: number;
  stoppedAt: number | null;
  hall: number;
}
export interface Heard {
  name: string;
  second: number;
}
/** Something was touched, by a hand or by its own key, or that was done for somebody. */
export interface Touched {
  id: string;
  second: number;
  hall: number;
  /** Whose it is. Null is for a job. */
  owner: "wagon" | "nobody" | null;
  /** What was heard within a second, besides the click of a button and what is heard all the time. */
  sounds: string[];
  /** Seconds until something about it looks different, or null if nothing did. */
  showsAfter: number | null;
}
/** Something that was to be told of, looked at once a second for as long as it was. */
export interface Telling {
  hall: number;
  thing: string;
  /** 0 to 1: how much of it is seen from where the eyes are, and how much of it the wagon and whoever rides along hide. */
  looks: { second: number; seen: number; byWagon: number }[];
}
/** With less motion: something beside the line has gone further from one picture to the next than anybody would call still. */
export interface Moved {
  thing: string;
  second: number;
  hall: number;
  metres: number;
  degrees: number;
}
export interface Recording extends Playing {
  ride: string;
  seed: number;
  pictures: number;
  /** It came to its end. */
  isOver: boolean;
  channels: Record<Channel, Float32Array>;
  steps: string[];
  jobs: Played["done"];
  longestStand: Played["longestStand"];
  glows: Glow[];
  lines: SaidLine[];
  sounds: Heard[];
  touched: Touched[];
  moved: Moved[];
  /** Whatever was aimed at with nothing but keys, and couldn't be taken hold of. */
  missed: { id: string; second: number; hall: number }[];
  /** Only for a ride that has been looked at. */
  tellings: Telling[] | null;
  /** The most there was to draw in one picture. */
  costs: { drawCalls: number; triangles: number };
  /** What was made for this ride and is still there after it, by its name and kind. The first ride of a kind may keep things for the next ones. */
  left: string[];
  /** One of its own for where the wagon was, what was seen, said and heard, and all of it. The same ride has the same ones. */
  hashes: Record<"place" | "view" | "lines" | "sounds" | "lights" | "all", string>;
}
export interface Recorder extends Playing {
  ride: string;
  seed?: number;
  /** Draws what is told of, which takes about as long again. */
  isLookedAt?: boolean;
  /** Changes something about the ride once it is there. */
  put?: (world: World, ride: Ride) => void;
  /** Is told after every picture, while everything stands as it is drawn. */
  each?: (now: Moment) => void;
  /** Seconds after which nobody plays on. */
  until?: number;
  /** Starts there, with everything before it left out. */
  fromHall?: number;
}
export interface Moment {
  world: World;
  ride: Ride;
  second: number;
  hall: number;
  /** What is being said, and since when. */
  line: SaidLine | null;
}

/** What a ride keeps to itself and a recorder writes down. */
interface RideInside {
  brakes: ReadonlyMap<string, number>;
  isHolding: boolean;
  isStuck: boolean;
  view: { look: { yaw: number } };
  told: { say: (lines: Line[], isAboutThing: boolean) => void; waiting: readonly (RideLines & { kind: string })[] };
  people: { group: THREE.Group };
  temptations: readonly { isFalling: boolean }[];
  sights: readonly { hall: number; group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[];
  littleThing: { group: THREE.Group } | null;
  ending: { made?: { giant?: { isPlaying: boolean } } };
}
const insideOf = (ride: Ride) => ride as unknown as RideInside;

/** Metres from which the smallest lit thing can still be made out. */
const SHINES_WITHIN = 24;
const LOOKS_FOR_NEW_EVERY = 1;
const DEGREES = 180 / Math.PI;
/** Played for as long as the wagon rolls or somebody works: they say nothing about one touch. */
const ALWAYS_HEARD = /^(set|update|hum|cryo|gate|play|music|hush|key$|tock$|hit$|brake$)/;
const SOUNDS_WITHIN = 1;
/** Seconds within which something has to look different after a touch. The button itself goes in for the first of them. */
const SHOWS = { from: 0.2, until: 2, near: 1.6 };

/** The list of numbers grows by itself. */
class Growing {
  private values = new Float32Array(4096);
  length = 0;
  push(value: number): void {
    if (this.length === this.values.length) {
      const larger = new Float32Array(this.length * 2);
      larger.set(this.values);
      this.values = larger;
    }
    this.values[this.length++] = value;
  }
  fillTo(length: number, value: number): void {
    while (this.length < length) this.push(value);
  }
  done(): Float32Array {
    return this.values.slice(0, this.length);
  }
}
const isSeen = (object: THREE.Object3D): boolean => {
  for (let at: THREE.Object3D | null = object; at; at = at.parent) if (!at.visible) return false;
  return true;
};
const brightness = ({ r, g, b }: THREE.Color): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const materialsOf = (node: THREE.Object3D): THREE.Material[] => (node instanceof THREE.Mesh ? ([node.material].flat() as THREE.Material[]) : []);

/** Everything beside the line that shines: found once a second, and looked at in each picture. */
class Glows {
  private readonly found = new Map<THREE.Light | THREE.Material, { name: string; owner: THREE.Object3D; levels: Growing; colors: Growing | null }>();
  private readonly at = new THREE.Vector3();
  private readonly were = new Map<THREE.Light, number>();
  wavers = 0;
  private readonly ride: Ride;
  constructor(ride: Ride) {
    this.ride = ride;
  }
  look(pictures: number): void {
    this.ride.scene.traverse((node) => {
      if (node instanceof THREE.Light) this.add(node, node, pictures);
      for (const material of materialsOf(node)) if ((material as THREE.MeshStandardMaterial).emissive || material instanceof THREE.MeshBasicMaterial) this.add(material, node, pictures);
    });
  }
  private add(of: THREE.Light | THREE.Material, owner: THREE.Object3D, pictures: number): void {
    if (this.found.has(of)) return;
    const [levels, colors] = [new Growing(), of instanceof THREE.Light ? new Growing() : null];
    levels.fillTo(pictures, NaN);
    colors?.fillTo(pictures * 3, 0);
    this.found.set(of, { name: owner.name || !(of instanceof THREE.Light) ? nameOf(owner) : `a ${of.type} #${of.color.getHexString()}, number ${[...this.found.keys()].filter((one) => one instanceof THREE.Light).length + 1}`, owner, levels, colors });
  }
  write(): void {
    const { cart, camera: { position: { x, y, z } } } = this.ride;
    let [light, change] = [0, 0];
    for (const [of, { owner, levels, colors }] of this.found) {
      const isAnywhere = of instanceof THREE.Light && !(of instanceof THREE.PointLight || of instanceof THREE.SpotLight);
      const away = isAnywhere ? 1 : this.at.setFromMatrixPosition(owner.matrixWorld).distanceTo(scratch.set(x, y, z));
      const isThere = isSeen(owner) && (isAnywhere || away < SHINES_WITHIN);
      if (of instanceof THREE.Light) {
        // The wagon's own lamp is turned down for whatever is near, so that it looks as bright there as further off.
        const byItself = of === cart.light ? of.intensity / (cart as unknown as { turnedDown: number }).turnedDown : of.intensity;
        const intensity = isSeen(owner) ? byItself * brightness(of.color) : 0;
        levels.push(isThere ? intensity : 0);
        const reaches = 1 / Math.max(1, away * away);
        light += intensity * reaches;
        change += (intensity - (this.were.get(of) ?? intensity)) * reaches;
        this.were.set(of, intensity);
        for (const value of of.color.toArray()) colors!.push(value);
      } else levels.push(!isThere ? NaN : of instanceof THREE.MeshStandardMaterial ? of.emissiveIntensity * brightness(of.emissive) : brightness((of as THREE.MeshBasicMaterial).color));
    }
    this.wavers += change / Math.max(light, 1e-3);
  }
  /** Lamps, and those faces that didn't look the same all the time. */
  done(): Glow[] {
    return [...this.found.entries()].map(([of, { name, levels, colors }]) => ({ name, kind: of instanceof THREE.Light ? ("lamp" as const) : ("face" as const), levels: levels.done(), colors: colors?.done() ?? null })).filter(({ kind, levels }) => kind === "lamp" || changes(levels));
  }
}
const changes = (levels: Float32Array): boolean => {
  const seen = levels.filter((level) => !Number.isNaN(level));
  return seen.some((level) => Math.abs(level - seen[0]!) > 1e-3);
};
const scratch = new THREE.Vector3();

/** What each thing near a place looks like. Aboard the wagon that is in the wagon, or its rolling would look like an answer. */
type Looks = ReadonlyMap<string, string>;
interface Near {
  at: THREE.Vector3;
  isAboard: boolean;
}
function nearTo(grip: Grip, { hands, cart }: Ride): Near {
  const isAboard = grip.owner === "wagon";
  const at = hands.pointOf(grip);
  return { at: isAboard ? cart.group.worldToLocal(at) : at, isAboard };
}
function looksAbout({ at, isAboard }: Near, { scene, cart, services }: Ride): Looks {
  const looks = new Map<string, string>();
  const isNear = (matrix: THREE.Matrix4) => scratch.setFromMatrixPosition(matrix).distanceTo(at) < SHOWS.near;
  const poseOf = (matrix: THREE.Matrix4) => matrix.elements.map((value) => value.toFixed(3)).join();
  const from = isAboard ? cart.group.matrixWorld.clone().invert() : new THREE.Matrix4();
  const look = (node: THREE.Object3D): void => {
    if (!node.visible || (!isAboard && node === cart.group) || node === services.cueCard.group) return;
    node.children.forEach(look);
    if (!(node instanceof THREE.Mesh) || node.geometry.getAttribute("position") === undefined) return;
    if (node instanceof THREE.InstancedMesh) {
      for (let i = 0; i < node.count; i++) {
        node.getMatrixAt(i, one);
        if (isNear(one.premultiply(node.matrixWorld).premultiply(from))) looks.set(`${node.id} ${i}`, poseOf(one));
      }
      return;
    }
    if (!isNear(one.multiplyMatrices(from, node.matrixWorld))) return;
    const [material] = materialsOf(node) as THREE.MeshStandardMaterial[];
    looks.set(String(node.id), [poseOf(one), node.geometry.uuid, (material?.emissiveIntensity ?? 0).toFixed(2), material?.color?.getHexString(), material?.map?.version].join(" "));
  };
  look(isAboard ? cart.group : scene);
  return looks;
}
/** Which things don't look as they did. */
const differ = (before: Looks, after: Looks): string[] => [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
const one = new THREE.Matrix4();

/** Everything under the names that has moved since the last picture. */
class Movements {
  private readonly was = new Map<THREE.Object3D, THREE.Matrix4>();
  private readonly ride: Ride;
  constructor(ride: Ride) {
    this.ride = ride;
  }
  /** What stands beside the line for a laugh, by the name that it is booked under. */
  private roots(): { name: string; root: THREE.Object3D }[] {
    const { sights, littleThing } = insideOf(this.ride);
    const extras = this.ride.scene.children.filter(({ userData }) => typeof userData["extra"] === "string").map((root) => ({ name: String(root.userData["extra"]), root }));
    return [...sights.map(({ hall, group }) => ({ name: `scene ${hall}`, root: group })), ...(littleThing ? [{ name: "little thing", root: littleThing.group }] : []), ...extras];
  }
  sinceLast(): { thing: string; metres: number; degrees: number }[] {
    const { hands } = this.ride;
    const { states } = hands as unknown as { states: Map<Grip, unknown> };
    const inHand = [...states.keys()].filter((grip) => grip === hands.held || hands.isMoving(grip)).map(({ object }) => object);
    const moved: { thing: string; metres: number; degrees: number }[] = [];
    for (const { name, root } of this.roots()) {
      if (!root.visible) {
        root.traverse((node) => this.was.delete(node));
        continue;
      }
      let [metres, degrees] = [0, 0];
      const look = (node: THREE.Object3D) => {
        if (!node.visible || inHand.includes(node)) return node.traverse((below) => void this.was.delete(below));
        if (node instanceof THREE.Mesh) {
          const was = this.was.get(node);
          if (was) {
            [positionWas, positionNow].forEach((into, i) => into.setFromMatrixPosition(i === 0 ? was : node.matrixWorld));
            metres = Math.max(metres, positionWas.distanceTo(positionNow));
            degrees = Math.max(degrees, turnOf(was).angleTo(turnOf(node.matrixWorld, turnNow)) * DEGREES);
          }
          this.was.set(node, (was ?? new THREE.Matrix4()).copy(node.matrixWorld));
        }
        for (const child of node.children) look(child);
      };
      look(root);
      if (metres > 1e-3 || degrees > 0.1) moved.push({ thing: name, metres, degrees });
    }
    return moved;
  }
}
const [positionWas, positionNow] = [new THREE.Vector3(), new THREE.Vector3()] as const;
const [turnWas, turnNow, scaleOf] = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Vector3()] as const;
const turnOf = (matrix: THREE.Matrix4, into = turnWas): THREE.Quaternion => (matrix.decompose(scratch, into, scaleOf), into);

/** Lines of the pictures that are only looked at by a judge. */
const LOOKS_AT = { height: 120, every: 1 };
/** Seconds after the last word in which somebody may still find what was told of: a short line is over before the wagon is there. */
const STILL_LOOKS_FOR = 4;
/** Smaller than this share of the picture nobody finds it. */
const TOO_SMALL = 0.002;
/** Metres that something may be in front of a place that is told of and still belong to it. */
const PART_OF_IT = 0.45;
/** Somebody has seen it: there is no need to look on. */
const isFound = (looks: Telling["looks"], screen: Screen): boolean => looks.length >= SEES_FOR && looks.slice(-SEES_FOR).every(({ seen, byWagon }) => seen >= SEEN_ENOUGH && byWagon <= LOOK_LIMITS.behindWagon[screen === "phone" ? "touch" : "mouse"]);
/** Looks at whatever is told of, until it has been seen for long enough. */
class Viewer {
  readonly tellings: Telling[] = [];
  private readonly entries: { lines: Line[]; about: RideLines["about"]; hall: number }[];
  private on: { telling: Telling; at: THREE.Vector3; group: THREE.Group | null; line: SaidLine; saidAt: number } | null = null;
  private lookedAt = -Infinity;
  private readonly ride: Ride;
  private readonly screen: Screen;
  constructor(ride: Ride, screen: Screen) {
    [this.ride, this.screen] = [ride, screen];
    this.entries = insideOf(ride).told.waiting.map(({ lines, about, hall }) => ({ lines, about, hall }));
  }
  look(second: number, line: SaidLine | null): void {
    const { ride, entries } = this;
    if (this.on && line === this.on.line) this.on.saidAt = second;
    else if (line || (this.on && second - this.on.saidAt > STILL_LOOKS_FOR)) {
      const entry = line?.kind === "story" ? entries.find(({ lines }) => lines.some(([, text]) => text === line.text)) : undefined;
      if (!entry || !line) this.on = null;
      else if (entry.about === "scene" || Array.isArray(entry.about)) {
        const { about, hall } = entry;
        const sight = about === "scene" ? insideOf(ride).sights.find((one) => one.pointIn(hall)) : undefined;
        const at = sight?.pointIn(hall) ?? new THREE.Vector3(Number(about![0]), Number(about![1]), -hall * HALL_LENGTH - Number(about![2]));
        const thing = about === "scene" ? `the scene of hall ${hall}` : `what is told of at ${(about as readonly number[]).join(", ")} in hall ${hall}`;
        const before = this.tellings.find((telling) => telling.thing === thing);
        const telling = before ?? { hall, thing, looks: [] };
        if (!before) this.tellings.push(telling);
        this.on = { telling, at, group: sight?.group ?? null, line, saidAt: second };
        this.lookedAt = -Infinity;
      } else this.on = null;
    }
    if (!this.on || second - this.lookedAt < LOOKS_AT.every - 1e-6 || isFound(this.on.telling.looks, this.screen)) return;
    this.lookedAt = second;
    this.on.telling.looks.push({ second, ...this.lookAt(this.on) });
  }
  private lookAt({ at, group }: { at: THREE.Vector3; group: THREE.Group | null }): { seen: number; byWagon: number } {
    const { ride } = this;
    const camera = ride.hands.camera;
    const whole = new Picture(ride.scene, camera, LOOKS_AT);
    const ofWagon = under(ride.cart.group, ride.services.cueCard.group);
    if (!group) {
      const spot = whole.spotOf(at);
      const seen = spot && whole.sees(at, PART_OF_IT);
      const inFront = spot && !seen ? whole.at(spot.x, spot.y) : null;
      return { seen: Number(seen === true), byWagon: Number(inFront !== null && ofWagon.has(inFront.mesh)) };
    }
    const alone = new Picture(group, camera, LOOKS_AT);
    const ofScene = under(group, insideOf(ride).people.group);
    let [all, seen, byWagon] = [0, 0, 0];
    for (const { x, y, seen: there } of alone.pixels()) {
      if (!there) continue;
      all++;
      const mesh = whole.at(x, y)?.mesh;
      if (!mesh || ofScene.has(mesh)) seen++;
      else if (ofWagon.has(mesh)) byWagon++;
    }
    return all < alone.width * alone.height * TOO_SMALL ? { seen: 0, byWagon: 0 } : { seen: seen / all, byWagon: byWagon / all };
  }
}
/** What a graphics card would be asked for if it drew everything that is solid once, without its shadow. */
function costsOf(scene: THREE.Object3D): Recording["costs"] {
  const costs = { drawCalls: 0, triangles: 0 };
  for (const { mesh, triangles, many } of partsOf(scene)) {
    const solid = materialsOf(mesh).filter(isSolid);
    if (solid.length === 0) continue;
    costs.drawCalls += solid.length;
    costs.triangles += Math.round(triangles) * many;
  }
  return costs;
}
const isSolid = (material: THREE.Material): boolean => material.visible && !(material instanceof THREE.ShaderMaterial) && !material.transparent && material.colorWrite;
const under = (...roots: THREE.Object3D[]): Set<THREE.Object3D> => {
  const all = new Set<THREE.Object3D>();
  for (const root of roots) root.traverse((node) => void all.add(node));
  return all;
};

/** Whatever of a ride a graphics card would keep, without what is only `lent` to it. */
function keptOnCard(root: THREE.Object3D, lent: THREE.Object3D): { thing: THREE.BufferGeometry | THREE.Texture; name: string }[] {
  const found: { thing: THREE.BufferGeometry | THREE.Texture; name: string }[] = [];
  const look = (node: THREE.Object3D): void => {
    if (node === lent) return;
    const { geometry } = node as Partial<THREE.Mesh>;
    if (geometry) found.push({ thing: geometry, name: `shape of ${nameOf(node)}` });
    for (const material of materialsOf(node)) for (const value of Object.values(material)) if (value instanceof THREE.Texture) found.push({ thing: value, name: `picture on ${nameOf(node)}` });
    node.children.forEach(look);
  };
  look(root);
  return found;
}
/** Tells which of the things that a ride has shown are still there when it is over. What was there before it doesn't count. */
class Leftovers {
  private readonly there = new Map<THREE.BufferGeometry | THREE.Texture, string>();
  private readonly gone = new WeakSet<object>();
  look(scene: THREE.Object3D, lent: THREE.Object3D): void {
    for (const { thing, name } of keptOnCard(scene, lent)) {
      if (this.there.has(thing) || keptForGood.has(thing)) continue;
      this.there.set(thing, name);
      thing.addEventListener("dispose", () => void this.gone.add(thing));
    }
  }
  /** Once the ride is gone. */
  get left(): string[] {
    const left = [...this.there].filter(([thing]) => !this.gone.has(thing));
    for (const [thing] of left) keptForGood.add(thing);
    return left.map(([, name]) => name).sort();
  }
}
/** Was still there after an earlier ride. */
const keptForGood = new WeakSet<object>();

/** Looks without being noticed: whatever three.js makes asks for a name by chance, and the ride would have another one from then on. */
function unnoticed(look: () => void): void {
  const { random } = Math;
  let names = 0;
  Math.random = () => (names = (names + 0.6180339887) % 1);
  try {
    look();
  } finally {
    Math.random = random;
  }
}

const sha = (...parts: (string | Float32Array)[]): string => {
  const hash = createHash("sha1");
  for (const part of parts) hash.update(typeof part === "string" ? part : new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  return hash.digest("hex");
};

/** Plays one ride from its start to its end, in a world as if it had only just been opened, and writes everything down that can be known without a picture. */
export async function recordRide(world: World, { ride: id, player, screen, isStill = false, isByKeys = false, isLookedAt = false, seed = 1, put, each, until, fromHall }: Recorder): Promise<Recording> {
  world.startAgain({ seed, size: { ...SCREENS[screen], isStill } });
  const ride = await world.ride(id);
  world.reseed(seed);
  const inside = insideOf(ride);
  const { services } = world;
  const { talk, input, gfx } = services;
  if (fromHall !== undefined) ride.skipTo(fromHall);

  const channels = Object.fromEntries(CHANNELS.map((name) => [name, new Growing()])) as Record<Channel, Growing>;
  const steps: string[] = [];
  const lines: SaidLine[] = [];
  const touched: (Touched & { near: Near; looked: Looks; movesByItself: ReadonlySet<string> })[] = [];
  const moved: Moved[] = [];
  const glows = new Glows(ride);
  const leftovers = new Leftovers();
  const viewer = isLookedAt ? new Viewer(ride, screen) : null;
  const missed: Recording["missed"] = [];
  const movements = isStill ? new Movements(ride) : null;

  // Who asked for a line is only known to whoever asks for it.
  const asked = new Map<Line, { piece: number; kind: SaidLine["kind"] }>();
  let pieces = 0;
  let isTold: SaidLine["kind"] | null = null;
  const { say } = talk;
  talk.say = (said, options) => {
    const piece = pieces++;
    for (const line of said) asked.set(line, { piece, kind: isTold ?? (options?.isAboutThing ? "remark" : "other") });
    return say.call(talk, said, options);
  };
  const tell = inside.told.say;
  inside.told.say = (said, isAboutThing) => {
    isTold = isAboutThing ? "remark" : "story";
    tell(said, isAboutThing);
    isTold = null;
  };
  let hoveredWas: Grip | null = null;
  /** What is round a thing looked like as a pointer came onto it, and one picture ago. Null where no pointer is on anything. */
  let looked: { first: Looks; last: Looks } | null = null;
  const hands = ride.hands as unknown as { take(grip: Grip): void };
  const { take } = hands, { help } = ride.hands;
  const note = (grip: Grip) => {
    const near = nearTo(grip, ride);
    const now = looksAbout(near, ride);
    // What has settled since the pointer came onto it no longer moves by itself.
    const stillMoves = new Set(looked ? differ(looked.last, now) : []);
    touched.push({ id: grip.id, second: world.second, hall: ride.hallIndex, owner: grip.owner ?? null, sounds: [], showsAfter: null, near, looked: now, movesByItself: new Set(looked ? differ(looked.first, now).filter((thing) => stillMoves.has(thing)) : []) });
  };
  hands.take = (grip) => {
    note(grip);
    take.call(ride.hands, grip);
  };
  // Something of a job is done for whoever can't.
  ride.hands.help = (task) => {
    if (!task.grip.owner) note(task.grip);
    help.call(ride.hands, task);
  };
  put?.(world, ride);

  let lookedFor = -Infinity;
  let costs: Recording["costs"] = { drawCalls: 0, triangles: 0 };
  const pointerWas = { ...input.finger };
  const eyes = new THREE.Euler();
  const write = () => {
    const { second } = world;
    const pictures = channels.second.length;
    if (second - lookedFor >= LOOKS_FOR_NEW_EVERY - 1e-6) {
      lookedFor = second;
      glows.look(pictures);
      leftovers.look(ride.scene, services.cueCard.group);
      const { drawCalls, triangles } = costsOf(ride.scene);
      costs = { drawCalls: Math.max(costs.drawCalls, drawCalls), triangles: Math.max(costs.triangles, triangles) };
    }
    for (; lines.length < world.spoken.length; ) {
      const { line, second: from, seconds } = world.spoken[lines.length]!;
      const { piece, kind } = asked.get(line) ?? { piece: -1, kind: "other" as const };
      lines.push({ who: line[0], text: line[1], piece, kind, from, seconds, stoppedAt: null, hall: ride.hallIndex });
    }
    const { current } = ride.quests;
    const step = current && `${current.job.id} ${current.step.id}`;
    if (step && steps.at(-1) !== step) steps.push(step);
    glows.write();
    eyes.setFromQuaternion(gfx.camera.quaternion, "YXZ");
    const isSaying = talk.line !== null;
    const now: Record<Channel, number> = {
      second, z: ride.z, speed: ride.speed, hall: ride.hallIndex,
      yaw: eyes.y * DEGREES, pitch: eyes.x * DEGREES, fov: gfx.camera.fov, aside: Math.abs(THREE.MathUtils.euclideanModulo(inside.view.look.yaw * DEGREES + 180, 360) - 180),
      isDown: Number(input.held.has("press")), pointed: Math.hypot(input.finger.x - pointerWas.x, input.finger.y - pointerWas.y),
      step: step ? steps.length - 1 : -1, line: isSaying ? lines.length - 1 : -1,
      lit: ride.hands.breathing.length, isHeld: Number(ride.hands.held !== null),
      wavers: glows.wavers,
      brakes: Math.min(1, ...inside.brakes.values()),
      falls: Number(inside.temptations.some(({ isFalling }) => isFalling)),
      happens: Number(inside.isHolding || inside.ending.made?.giant?.isPlaying === true),
    };
    Object.assign(pointerWas, input.finger);
    for (const name of CHANNELS) channels[name].push(now[name]);
    for (const touch of touched) {
      const after = second - touch.second;
      if (touch.showsAfter === null && after >= SHOWS.from && after < SHOWS.until && differ(touch.looked, looksAbout(touch.near, ride)).some((thing) => !touch.movesByItself.has(thing))) touch.showsAfter = after;
    }
    for (const { thing, metres, degrees } of movements?.sinceLast() ?? []) moved.push({ thing, second, hall: ride.hallIndex, metres, degrees });
    const under = ride.hands.hovered;
    const last = under && under === hoveredWas ? looksAbout(nearTo(under, ride), ride) : null;
    looked = last && { first: looked?.first ?? last, last };
    hoveredWas = under;
    viewer?.look(second, isSaying ? lines.at(-1)! : null);
    each?.({ world, ride, second, hall: ride.hallIndex, line: isSaying ? lines.at(-1)! : null });
  };
  const hand: Hand = isByKeys ? keysOf(world) : pointerOf(world);
  const played = await play(world, ride, player, { each: () => unnoticed(write), hand, onMissed: ({ id }) => void missed.push({ id, second: world.second, hall: ride.hallIndex }), ...(until !== undefined && { seconds: until }) });
  leftovers.look(ride.scene, services.cueCard.group);
  for (const [i, { stoppedAt }] of world.spoken.entries()) if (lines[i]) lines[i].stoppedAt = stoppedAt;
  hand.lookAhead();
  ride.dispose();
  // Whoever still waits for something lets go of it in the next moment.
  await world.pass(PICTURE);
  const sounds = world.sounds.map(({ name, second }) => ({ name, second }));
  const recorded = Object.fromEntries(CHANNELS.map((name) => [name, channels[name].done()])) as Record<Channel, Float32Array>;
  const shone = glows.done();
  const hashes = {
    place: sha(recorded.second, recorded.z, recorded.speed, recorded.hall),
    view: sha(recorded.yaw, recorded.pitch, recorded.fov),
    lines: sha(JSON.stringify(lines)),
    sounds: sha(JSON.stringify(world.sounds.map(({ name, second, given }) => [name, second, given.filter((value) => typeof value !== "object")]))),
    lights: sha(...shone.flatMap(({ name, levels, colors }) => [name, levels, ...(colors ? [colors] : [])])),
  };
  return {
    ride: id, player, screen, isStill, isByKeys, seed,
    pictures: recorded.second.length, isOver: played.seconds !== null,
    channels: recorded, steps, jobs: played.done, longestStand: played.longestStand, glows: shone, lines, sounds,
    touched: touched.map(({ near: _near, looked: _looked, movesByItself: _moves, ...touch }) => ({ ...touch, sounds: [...new Set(sounds.filter(({ name, second }) => second >= touch.second && second <= touch.second + SOUNDS_WITHIN && !ALWAYS_HEARD.test(name)).map(({ name }) => name))] })),
    moved, missed, tellings: viewer?.tellings ?? null, costs, left: leftovers.left,
    hashes: { ...hashes, all: sha(Object.values(hashes).join(), ...CHANNELS.map((name) => recorded[name]), JSON.stringify([steps, moved])) },
  };
}
