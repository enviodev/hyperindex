import * as THREE from "three";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { type BodyId, type Looks, posed, Troupe, WOODS } from "../life/bodies.ts";
import { type HatId, KINDS } from "../life/kinds.ts";
import { type Point, Toy } from "../life/moves.ts";
import { line } from "../world/line.ts";
import { type Cell, Quads } from "./den-pages.ts";
import { ANSWERS } from "./good-ending/asked-and-answered.ts";
import { SamePage } from "./same-page.ts";
import type { Ride } from "./ride.ts";
import { otherColor } from "./visitors.ts";

interface Person {
  /** Metres from the middle of the line, above the floor, and into the den. */
  at: readonly [x: number, y: number, z: number];
  color: string;
  hat?: HatId;
  /** What they have from their own ride. */
  keeps: { body: BodyId; size: number; color?: string; up?: number };
  /** What it does when they hold it up, after so many seconds. */
  does: (seconds: number) => Doing;
}
/** Where a thing is and how it looks, measured from where they hold it up. */
interface Doing {
  /** Metres to their own left, up, and towards whoever looks. */
  out?: number;
  up?: number;
  front?: number;
  tilt?: number;
  turn?: number;
  lean?: number;
  size?: number | readonly [x: number, y: number, z: number];
  /** 0 to 1, where it is a lamp. */
  glow?: number;
  /** How many more there are of it, side by side. */
  copies?: number;
  /** How far it is on its way to somebody else, 0 to 1. */
  passed?: number;
}
/** Whoever sits next to the one with the letter. */
const PASSES_TO = 8;
/** 0, then 1 between two moments, then 0. */
const between = (seconds: number, from: number, to: number) => smoothstep(from, from + 0.3, seconds) * (1 - smoothstep(to, to + 0.3, seconds));
/** On a cushion they sink in a little. */
const ON_CUSHION = 0.5;
/** One from each ride, in the order of the rides, and in a ring: whoever is next to somebody here sits next to them. */
export const PEOPLE: readonly Person[] = [
  // So heavy that it goes down again.
  { at: [-1.2, 0, -19.6], color: "#efb52f", keeps: { body: "case", size: 1.2, up: 0.5 }, does: (t) => ({ up: -0.55 * between(t, 0.7, 1.2) - 0.35 * between(t, 1.8, 2.3), lean: Math.sin(t * 9) * 0.12 }) },
  { at: [-4.9, ON_CUSHION, -18.9], color: "#d2452f", hat: "cap", keeps: { body: "marble", size: 1.1 }, does: (t) => ({ out: Math.sin(t * 4.8) * 0.62, front: Math.cos(t * 4.8) * 0.62, up: 0.05, turn: t * 4 }) },
  // Drinks up.
  { at: [-2.15, 0, -16.15], color: "#e79aa2", keeps: { body: "mug", size: 1.3, color: "#e27a34", up: 0.17 }, does: (t) => ({ front: 0.34, up: -0.42 + 0.1 * between(t, 0.7, 1.9), tilt: -1.15 * between(t, 0.7, 1.9) }) },
  { at: [-3.45, ON_CUSHION, -15.95], color: "#57995a", hat: "cap", keeps: { body: "yam", size: 3.2, up: 0.12 }, does: (t) => ({ size: 1.2 + Math.sin(t * 5) * 0.75 }) },
  { at: [-4.25, ON_CUSHION, -14.95], color: "#3b5a94", keeps: { body: "frame", size: 0.8, up: 0.3 }, does: (t) => ({ copies: Math.min(3, Math.floor(t / 0.55)) }) },
  { at: [-4.6, ON_CUSHION, -13.2], color: "#2f8a8c", keeps: { body: "parcel", size: 0.6 }, does: (t) => ({ up: -0.12 * smoothstep(1.4, 1.65, t), size: [1 + 0.5 * smoothstep(0, 1.3, t), 1 + 0.9 * smoothstep(0, 1.3, t) - 1.7 * smoothstep(1.4, 1.65, t), 1 + 0.5 * smoothstep(0, 1.3, t)] }) },
  { at: [4.6, ON_CUSHION, -13.2], color: "#f3e2bf", hat: "cap", keeps: { body: "bulb", size: 1.2, up: 0.05 }, does: (t) => ({ glow: between(t, 0.5, 2.3), size: 1 + 0.35 * between(t, 0.5, 2.3) }) },
  { at: [4.25, ON_CUSHION, -14.95], color: "#4a82bd", keeps: { body: "sheet", size: 1, up: 0.2 }, does: (t) => ({ out: Math.sin(t * 3.6) * 0.3, lean: Math.cos(t * 3.6) * 0.45, size: 1.4 }) },
  { at: [3.45, ON_CUSHION, -15.95], color: "#e79aa2", hat: "cap", keeps: { body: "tin", size: 1.2, up: 0.42 }, does: (t) => ({ turn: 1.2, lean: Math.sin(t * 11) * 0.35 * (between(t, 0.4, 1) + between(t, 1.5, 2)) }) },
  { at: [2.2, 0, -16.1], color: "#d2452f", hat: "cap", keeps: { body: "envelope", size: 1.1, up: 0.2 }, does: (t) => ({ passed: between(t, 0.6, 1.6) }) },
  { at: [3.05, 0, -17.35], color: "#e27a34", hat: "hardHat", keeps: { body: "shovel", size: 0.8, up: 0.55 }, does: (t) => ({ tilt: Math.sin(t * 5) * 0.6, front: 0.25 + Math.cos(t * 5) * 0.2, up: -0.2 }) },
  { at: [-0.35, 0, -21.6], color: "#57995a", keeps: { body: "key", size: 1, up: 0.25 }, does: (t) => ({ lean: (Math.PI / 2) * (smoothstep(0.6, 0.9, t) + smoothstep(1.5, 1.8, t)), size: 1.25 }) },
];

/** Seconds that somebody shows what they have, and that the pointer has to be on them first. */
const SHOWS_FOR = 3.2;
const NOTICES_AFTER = 0.18;
/** Metres from the middle of somebody. */
const WITHIN = 0.5;
const TURNS_PAGE_IN = 0.45;
const PAGE = new THREE.Vector3(0.56, 0.42, 1);
const FLAME = new THREE.Color(5.2, 3.1, 1.1);
/** What they do with it, for somebody who would rather have nothing move: the middle of it. */
const HALFWAY = 1.2;

interface Sitter {
  person: Person;
  toy: Toy;
  looks: Looks;
  lit: number;
  /** Seconds since they were pointed at. */
  showing: number;
  /** What was on the page before, and seconds since it was turned. */
  before: number;
  turned: number;
  lamp: number;
  isLit: boolean;
}

/** Everybody who was helped on the way, with nobody in charge of them. */
export class DenPeople {
  readonly group = new THREE.Group();
  private readonly troupe: Troupe;
  private readonly pages: Quads;
  private readonly drawings: readonly Cell[];
  private readonly backs: readonly Cell[];
  private readonly isStill: boolean;
  private readonly sitters: Sitter[];
  private readonly same = new SamePage(PEOPLE.length);
  private readonly matrix = new THREE.Matrix4();
  private readonly spare = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly ray = new THREE.Raycaster();
  /** How many copies there have been since the player last pointed at somebody. */
  private copies = Infinity;
  private here = 0;
  /** Seconds since somebody blew the whistle, once they have been asked whether anybody came. */
  private answered = -1;

  static load(): Promise<Troupe> {
    return Troupe.load(["body", "head", "cap", "hardHat", "contact", "lamp", "flame", ...PEOPLE.map(({ keeps }) => keeps.body)], false);
  }
  constructor(troupe: Troupe, { drawings, backs, paper, mouth, isPlain, isStill }: { drawings: readonly Cell[]; backs: readonly Cell[]; paper: THREE.MeshStandardMaterial; mouth: number; isPlain: boolean; isStill: boolean }) {
    [this.troupe, this.drawings, this.backs, this.isStill] = [troupe, drawings, backs, isStill];
    if (isPlain) troupe.group.traverse((mesh) => (mesh.castShadow = false));
    this.pages = new Quads(PEOPLE.length, paper);
    this.group.add(troupe.group, this.pages.mesh);
    this.sitters = PEOPLE.map((person, i) => {
      const { at: [x, y, z], color, hat = null } = person;
      const toy = new Toy({ data: { ...KINDS.sitter, colors: [color] }, side: x < 0 ? -1 : 1, z: mouth + z, lane: Math.abs(x), behindDoor: 0, head: i * 1.7, perch: y, prop: null });
      toy.orders = { goal: null, pace: "stroll", as: "stand", look: null };
      return { person, toy, looks: { color: new THREE.Color(color), wood: new THREE.Color(WOODS[(i * 2) % WOODS.length]!), hat, hatColor: new THREE.Color(otherColor(i)), propColor: new THREE.Color(person.keeps.color ?? "#fff"), size: 0.96 + ((i * 3) % 5) * 0.03 }, lit: 0, showing: Infinity, before: 0, turned: Infinity, lamp: 0, isLit: false };
    });
  }

  /** Somebody came. One after the other says so, each with a lamp of their own. */
  greet(): void {
    this.answered = 0;
  }
  /** They have said so before. */
  lightAll(): void {
    for (const sitter of this.sitters) sitter.isLit = true;
  }
  private sinceAnswer(i: number): number {
    return this.answered < 0 ? -1 : this.answered - ANSWERS.first - i * ANSWERS.apart;
  }
  update(ride: Ride, dt: number, isHere: boolean): void {
    if (isHere) this.here += dt;
    if (this.answered >= 0) this.answered += dt;
    const { audio, talk } = ride.services;
    const eye = ride.camera.position;
    const wereShown = this.same.readers.map((_, i) => this.onPage(i));
    this.same.update(dt, () => {
      if (this.copies >= PEOPLE.length || talk.busy) return;
      audio.tock(this.copies++);
    });
    const pointedAt = isHere ? this.pointedAt(ride) : null;
    for (const [i, sitter] of this.sitters.entries()) this.answer(ride, i, sitter, dt, sitter === pointedAt);
    for (const i of this.same.readers.keys()) if (this.onPage(i) !== wereShown[i]) Object.assign(this.sitters[i]!, { before: wereShown[i], turned: 0 });

    this.troupe.begin();
    for (const [i, sitter] of this.sitters.entries()) {
      const { toy } = sitter;
      const reader = this.same.readers[i]!;
      const since = this.sinceAnswer(i);
      const looksUp = isHere && (since > 0 && since < 3.4 + (i % 4) * 0.5 || sitter.showing < SHOWS_FOR + 0.4);
      const friend = this.sitters[reader.sees[reader.next % reader.sees.length]!]!.toy;
      const page: Point = { x: friend.x, y: friend.y + 0.5, z: friend.z };
      const greets = !this.isStill && since > 0 && since < 2.4;
      toy.orders!.as = greets ? "wave" : "stand";
      toy.step(dt, { wagonZ: ride.z, speed: 0, light: 0, whistled: false, hit: false, calm: 0 }, eye);
      this.troupe.draw(toy, sitter.looks, { gazeAt: looksUp ? eye : page, attention: 1, dt });
      this.drawPage(i, sitter, dt);
      this.drawThings(i, sitter, dt);
    }
    this.troupe.end();
    this.pages.done();
  }

  /** Whoever the pointer is on. The torch stops at the walls of a tunnel, and most of them sit further out than that. */
  private pointedAt({ services: { input, gfx } }: Ride): Sitter | null {
    this.ray.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), gfx.camera);
    const away = this.sitters.map(({ toy }) => this.ray.ray.distanceToPoint(line.toWorld(this.point.set(toy.x, toy.y + 0.5, toy.z))));
    const least = Math.min(...away);
    return least < WITHIN ? this.sitters[away.indexOf(least)]! : null;
  }
  private answer(ride: Ride, i: number, sitter: Sitter, dt: number, isPointedAt: boolean): void {
    const { toy } = sitter;
    const before = sitter.showing;
    sitter.showing += dt;
    // Once, until the pointer has been somewhere else.
    sitter.lit = isPointedAt ? sitter.lit + dt : 0;
    if (isPointedAt && sitter.lit >= NOTICES_AFTER && sitter.lit - dt < NOTICES_AFTER && sitter.showing > SHOWS_FOR) {
      sitter.showing = 0;
      if (!this.isStill) toy.cheerIn = 0.1;
      this.same.readers[i]!.isAway = true;
      ride.services.audio.pop(0.8 + (i % 5) * 0.1);
    }
    if (before < SHOWS_FOR && sitter.showing >= SHOWS_FOR) {
      this.same.readers[i]!.isAway = false;
      this.same.draw(i);
      this.copies = 0;
    }
  }
  /** Which drawing is to be seen, or, past the last of them, whose back of the page. */
  private onPage(i: number): number {
    const { isAway, shows } = this.same.readers[i]!;
    return isAway ? PEOPLE.length + i : shows;
  }
  private drawPage(i: number, sitter: Sitter, dt: number): void {
    const { toy } = sitter;
    sitter.turned += dt;
    const part = this.isStill ? 1 : clamp(sitter.turned / TURNS_PAGE_IN, 0, 1);
    const shows = part < 0.5 ? sitter.before : this.onPage(i);
    const turn = (part < 0.5 ? part : part - 1) * Math.PI;
    posed(this.matrix, toy.x, toy.y, toy.z, { turn: toy.yaw });
    this.matrix.multiply(posed(this.spare, 0, 0.3, 0.36, { tilt: -0.3, turn }));
    this.pages.set(i, { cell: this.drawings[shows] ?? this.backs[shows - PEOPLE.length]!, matrix: this.matrix.scale(PAGE) });
  }
  /** A lamp on one side, and on the other what they brought. */
  private drawThings(i: number, sitter: Sitter, dt: number): void {
    const { person: { keeps, does }, toy } = sitter;
    if (this.sinceAnswer(i) > 0) sitter.isLit = true;
    sitter.lamp = approach(sitter.lamp, sitter.isLit ? 1 : 0, 6, dt);
    const [c, s] = [Math.cos(toy.yaw), Math.sin(toy.yaw)];
    const beside = (out: number, front: number) => ({ x: toy.x + c * out + s * front, z: toy.z - s * out + c * front });
    const lamp = beside(0.42, 0.12);
    this.troupe.add("lamp", posed(this.matrix, lamp.x, toy.y + 0.38, lamp.z, { turn: toy.yaw }));
    this.troupe.add("flame", posed(this.matrix, lamp.x, toy.y + 0.14, lamp.z, { size: 0.45 * sitter.lamp + 0.001 }), FLAME);
    const up = smoothstep(0, 0.35, sitter.showing) * (1 - smoothstep(SHOWS_FOR - 0.4, SHOWS_FOR, sitter.showing));
    const now = up > 0 ? does(this.isStill ? HALFWAY : sitter.showing) : {};
    const [part, low] = [now.passed ?? 0, keeps.up ?? 0];
    const next = this.sitters[PASSES_TO]!.toy;
    const size = typeof now.size === "object" ? now.size : ([now.size ?? 1, now.size ?? 1, now.size ?? 1] as const);
    for (let copy = 0; copy <= (now.copies ?? 0); copy++) {
      // One to either side in turn, each a little further out.
      const aside = Math.ceil(copy / 2) * (copy % 2 ? 0.5 : -0.5);
      const { x, z } = beside(-0.44 * (1 - up) + ((now.out ?? 0) + aside) * up, 0.14 * (1 - up) + (now.front ?? 0) * up);
      const high = toy.y + low + up * (1.18 + (now.up ?? 0)) + Math.sin(part * Math.PI) * 0.3;
      posed(this.matrix, x + (next.x - x) * part, high + (next.y - toy.y) * part, z + (next.z - z) * part, {
        tilt: (now.tilt ?? 0) * up, turn: toy.yaw + 0.3 * (1 - up) + (now.turn ?? 0) * up, lean: (now.lean ?? 0) * up,
        size: size.map((share) => keeps.size * (1 + (share - 1) * up)) as [number, number, number],
      });
      this.troupe.add(keeps.body, this.matrix, sitter.looks.propColor);
      if (now.glow) this.troupe.add("flame", this.matrix.multiply(posed(this.spare, 0, 0.24, 0, { size: 1.2 * now.glow })), FLAME);
    }
  }
  dispose(): void {
    this.troupe.dispose();
  }
}
