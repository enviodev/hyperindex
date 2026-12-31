import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import { HEAD, NECK, posed, Troupe } from "../../life/bodies.ts";
import { duckSkin } from "../../life/ducks.ts";
import { DuckLayer, duckKey, type Extra, NECK_TURNS } from "../../life/duck-layer.ts";
import { keepsItsColors } from "../../world/hall-light.ts";
import { line } from "../../world/line.ts";

export type At = readonly [x: number, y: number, z: number];
/** Where an arm points, in radians away from hanging down: `out` to its own side, and past the shoulder up, and `fore` to the front. */
export interface Arm {
  out?: number;
  fore?: number;
  /** What it lies on instead, for a duck a metre tall. The duck leans to what is a little too far, and what is further it only points at. */
  to?: At;
  /** 0 to 1: how much of the way there it has gone. All of it, if it doesn't say. */
  reaches?: number;
}
export interface Person {
  x: number;
  y?: number;
  z: number;
  size: number;
  /** 0 faces whoever is coming. */
  turn?: number;
  tilt?: number;
  lean?: number;
  /** Below 0 it is flatter, and as much wider. */
  stretch?: number;
  /** The head by itself: round, and down. */
  looks?: number;
  nods?: number;
  /** The one at -x first. Only of those who were loaded with arms that move. */
  arms?: readonly [Arm, Arm];
  color: THREE.Color;
  /** Which one of its scene it is, if that isn't told by the order in which they are drawn. */
  place?: number;
  /** What it does now is what the scene is about, so nothing from outside moves it but a finger. */
  isBusy?: boolean;
}
/** Somebody in this picture, and how they stand in it. */
export interface Drawn {
  /** The same in every picture, whatever else is in sight: see `duckKey`. */
  key: string;
  duck: Troupe["duck"];
  root: THREE.Matrix4;
  head: THREE.Matrix4;
  /** From where the scene has the head to where it is, for a duck that stands at the origin. */
  moved: THREE.Matrix4;
  size: number;
  /** Which way the scene has it face, whatever else moves it. */
  turn: number;
  /** Radians from straight ahead to the driver's eyes, without what the neck can't do. */
  toEyes: number;
  isBusy: boolean;
  /** As they were in the end. `to` is where it was asked to be, once the duck has leant to it. */
  arms: readonly Arm[];
}

/** For a duck a metre tall: where an arm hangs from, and how far from there it ends. */
export const SHOULDER = new THREE.Vector3(0.27, 0.4, 0.05);
export const ARM = 0.25;
/** The shares of its length that an arm can have, and the least and most of `ARM`. */
const LENGTHS = { least: 0.85, most: 1.2 };
/** Radians that a duck leans for something that its arm doesn't get to, at most, and for each metre that is missing. Its shoulder is about 0.4 m from its base. */
const LEANS = { most: 0.18, each: 2.5 };
const DOWN = new THREE.Vector3(0, -1, 0);
const spare = new THREE.Matrix4();
const shoulderOf = (hand: number, into = new THREE.Vector3()): THREE.Vector3 => into.set(hand ? SHOULDER.x : -SHOULDER.x, SHOULDER.y, SHOULDER.z);

/** An arm of a duck a metre tall: where the wing goes that hangs down from the origin, and where it ends. */
export function armOf({ out = 0, fore = 0, to, reaches = 1 }: Arm, hand: 0 | 1): { wing: THREE.Matrix4; end: THREE.Vector3 } {
  const shoulder = shoulderOf(hand);
  const wing = posed(new THREE.Matrix4(), ...shoulder.toArray(), { lean: hand ? out : -out, tilt: -fore });
  const end = new THREE.Vector3(0, -ARM, 0).applyMatrix4(wing);
  if (!to || reaches <= 0) return { wing, end };
  return wingTo(shoulder, end.lerp(new THREE.Vector3(...to), reaches), ARM);
}
/** Any wing that hangs down from its origin and is so many metres long, on its way from a shoulder to a place. It gives a little, and no more than that. */
export function wingTo(shoulder: THREE.Vector3, to: THREE.Vector3, metres: number): { wing: THREE.Matrix4; end: THREE.Vector3 } {
  const way = to.clone().sub(shoulder);
  const long = clamp(way.length() / metres, LENGTHS.least, LENGTHS.most);
  way.normalize();
  // Straight up there is no shortest way: then it goes over the front.
  const turn = way.y > 0.9999 ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI) : new THREE.Quaternion().setFromUnitVectors(DOWN, way);
  const wide = 1 / Math.sqrt(long);
  return { wing: new THREE.Matrix4().compose(shoulder, turn, new THREE.Vector3(wide, long, wide)), end: shoulder.clone().addScaledVector(way, metres * long) };
}
/** How a duck turns about its base to come nearer to what its arms are to lie on. Null if they get there. */
function leansTo(arms: readonly Arm[]): THREE.Quaternion | null {
  let most = 0;
  const way = new THREE.Vector3();
  for (const [hand, { to, reaches = 1 }] of arms.entries()) {
    if (!to) continue;
    const from = shoulderOf(hand, new THREE.Vector3()).negate().add(new THREE.Vector3(...to));
    const missing = (from.length() - ARM * LENGTHS.most) * reaches;
    if (missing > most) [most, way.x, way.z] = [missing, from.x, from.z];
  }
  return most ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(way.z, 0, -way.x).normalize(), Math.min(LEANS.most, most * LEANS.each)) : null;
}

/** How flat and how wide a duck is. */
function shapeOf({ stretch = 0 }: Person, extra: Readonly<Extra>): THREE.Vector3 {
  const tall = 1 + stretch + extra.stretch;
  return new THREE.Vector3(1 / Math.sqrt(tall), tall, 1 / Math.sqrt(tall));
}
/** Radians over which a wing lets go of what it lay on, and hangs down. From the first of them on one sees what is under a duck. */
const LETS_GO = { from: 0.3, to: 0.6 };
/** What the wings of a duck do that is so far from upright. */
function relaxed(arms: readonly [Arm, Arm], topples: number): readonly [Arm, Arm] {
  const holds = 1 - smoothstep(LETS_GO.from, LETS_GO.to, topples);
  if (holds === 1) return arms;
  return arms.map(({ out = 0, fore = 0, to, reaches = 1 }): Arm => ({ out: out * holds, fore: fore * holds, ...(to && { to, reaches: reaches * holds }) })) as [Arm, Arm];
}
const skin = duckSkin(NECK, SHOULDER.toArray());
/** How high the lowest point of a duck is who stands like that. */
function lowestOf({ elements: { 1: x, 5: y, 9: z, 13: up } }: THREE.Matrix4): number {
  let least = Infinity;
  for (const at of skin) least = Math.min(least, at.x * x + at.y * y + at.z * z);
  return least + up;
}
/** About its base, however flat it is. */
function turnBody(root: THREE.Matrix4, shape: THREE.Vector3, by: THREE.Quaternion): THREE.Matrix4 {
  return root.scale(new THREE.Vector3(1 / shape.x, 1 / shape.y, 1 / shape.z)).multiply(spare.makeRotationFromQuaternion(by)).scale(shape);
}

/** The people of a room, who only do what it tells them. It draws them itself, for nobody else moves like this. */
export class People {
  readonly group: THREE.Group;
  /** What moves them from outside of their scenes. */
  readonly layer = new DuckLayer();
  /** The driver's, in line space. */
  readonly eyes = new THREE.Vector3(0, 1.72, 0);
  /** Everybody in this picture so far. */
  drawn: Drawn[] = [];
  private scene = "room";
  private begunAt = 0;
  private readonly troupe: Troupe;
  private readonly root = new THREE.Matrix4();
  private readonly head = new THREE.Matrix4();
  private constructor(troupe: Troupe) {
    this.troupe = troupe;
    this.group = troupe.group;
  }
  /** `inTheirOwnColors`: no paint gets on them. */
  static async load({ isPlain, areAllYellow = false, inTheirOwnColors = false, moveTheirArms = false }: { isPlain: boolean; areAllYellow?: boolean; inTheirOwnColors?: boolean; moveTheirArms?: boolean }): Promise<People> {
    const troupe = await Troupe.load([...(moveTheirArms ? (["bodyNoArms", "arm"] as const) : (["body"] as const)), "head", "contact", "underside"], isPlain);
    troupe.areAllYellow = areAllYellow;
    if (inTheirOwnColors) keepColors(troupe.group);
    return new People(troupe);
  }
  begin(): void {
    this.drawn = [];
    this.enter("room");
    this.troupe.begin();
  }
  end(): void {
    this.troupe.end();
  }
  /** Whoever is drawn from now on belongs to this scene. Each of them has to have a name of its own, or its ducks take each other for themselves. */
  enter(scene: string): void {
    [this.scene, this.begunAt] = [scene, this.drawn.length];
  }
  /** Everybody of the scene that was entered last. */
  get here(): readonly Drawn[] {
    return this.drawn.slice(this.begunAt);
  }
  private keyOf({ place = this.drawn.length - this.begunAt }: Person): string {
    return duckKey(this.scene, place);
  }
  /** How the next one to be drawn stands, with everything that moves them from outside, before they lean to anything. */
  stands(person: Person): THREE.Matrix4 {
    const { x, y = 0, z, size, turn = 0, tilt = 0, lean = 0 } = person;
    const extra = this.layer.of(this.keyOf(person));
    const shape = shapeOf(person, extra);
    const root = posed(new THREE.Matrix4(), x, y, z, { tilt, turn, lean, size: shape.clone().multiplyScalar(size).toArray() });
    const topples = Math.hypot(extra.topple, extra.toppleAside);
    if (!topples) return root;
    const stood = lowestOf(root);
    turnBody(root, shape, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(extra.topple / topples, 0, -extra.toppleAside / topples), topples));
    // Whatever side she is on, she lies on what she stood on.
    root.elements[13] += stood - lowestOf(root);
    return root;
  }
  /** Returns where the head is, for what is put on it. */
  draw(person: Person): THREE.Matrix4 {
    const { x, y = 0, z, size, turn = 0, looks = 0, nods = 0, color, isBusy = false } = person;
    const key = this.keyOf(person);
    if (isBusy) this.layer.wants(key, "story", {});
    const extra = this.layer.of(key);
    const topples = Math.hypot(extra.topple, extra.toppleAside);
    const arms = person.arms && relaxed(person.arms, topples);
    this.root.copy(this.stands(person));
    const shape = shapeOf(person, extra);
    const bend = arms && leansTo(arms);
    if (bend) turnBody(this.root, shape, bend);
    const bentBack = bend?.invert();
    const reach = (arms ?? []).map((arm): Arm => (arm.to && bentBack ? { ...arm, to: new THREE.Vector3(...arm.to).multiply(shape).applyQuaternion(bentBack).divide(shape).toArray() } : arm));

    this.troupe.add(arms ? "bodyNoArms" : "body", this.root, color);
    const { duck } = this.troupe;
    for (const [i, arm] of reach.entries()) this.troupe.add("arm", armOf(arm, i as 0 | 1).wing.premultiply(this.root), color);
    const toEyes = this.toEyes(z);
    const own = posed(new THREE.Matrix4(), 0, NECK, 0, this.headOf(toEyes, looks, nods, extra));
    this.head.multiplyMatrices(this.root, own);
    this.troupe.add("head", this.head, color);
    if (topples > LETS_GO.from) this.troupe.add("underside", this.root, color);
    if (y < 0.1) this.troupe.addContact(x, z, 0.78 * size);
    this.drawn.push({ key, duck, root: this.root.clone(), head: this.head.clone(), moved: own.multiply(posed(spare, 0, NECK, 0, { turn: looks, tilt: nods }).invert()), size, turn, toEyes: toEyes.turn, isBusy, arms: reach });
    return this.head;
  }
  /** Round and down to the driver's eyes, as they are seen from there: the line may bend between the two. */
  private toEyes(z: number): { turn: number; down: number } {
    const from = new THREE.Vector3(0, NECK + HEAD.y, 0).applyMatrix4(this.root);
    const eyes = line.toWorld(this.eyes).applyMatrix4(line.frame(z, new THREE.Matrix4()).invert());
    eyes.z += z;
    const way = eyes.sub(from).applyMatrix4(spare.extractRotation(this.root).transpose());
    return { turn: Math.atan2(way.x, way.z), down: -Math.atan2(way.y, Math.hypot(way.x, way.z)) };
  }
  private headOf({ turn, down }: { turn: number; down: number }, looks: number, nods: number, extra: Readonly<Extra>): { turn: number; tilt: number; lean: number } {
    const { most, up, down: deepest } = NECK_TURNS;
    const { sees } = extra;
    return { turn: lerp(looks, clamp(turn, -most, most), sees) + extra.looks, tilt: lerp(nods, clamp(down, -up, deepest), sees) + extra.nods, lean: extra.tip };
  }
  dispose(): void {
    this.troupe.dispose();
  }
}

export function keepColors(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) node.material = keepsItsColors(node.material);
  });
}
/** Seconds from 0 to 1 and what comes of it: up a little too far, and back. */
export const springs = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.cos(t * Math.PI * 2.5) * (1 - t) ** 2);
export const colors = (list: readonly string[]): THREE.Color[] => list.map((color) => new THREE.Color(color));
