import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { eggFront, face } from "../../world/face.ts";
import { board, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Task } from "../hands.ts";
import { Jury } from "./jury.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** What it has to begin with. The two numbers multiplied together never shrink, and that is its only rule. */
const START = { yams: 2, lemons: 12 };
const lemonsWith = (yams: number) => Math.ceil((START.yams * START.lemons) / yams);
/** How many lemons jump out for one more yam, when this many have been hit already. */
const lemonsFor = (yamsHit: number): number => lemonsWith(START.yams + yamsHit) - lemonsWith(START.yams + yamsHit + 1);

const MIDDLE = -0.09;
const YAMS_AT = [-0.52, 0, 0.52].map((x) => x + MIDDLE);
const YAM = { across: 0.095, high: 0.3 };
const LEMON = { across: 0.057, high: 0.17 };
const CASE = { width: 1.66, depth: 0.28, z: -0.13, plank: 0.55, back: 0.94 };
/** They stand between the yams, or a yam would come down on somebody's head. */
const SHELVES = [0.11, 0.315];
const ON_A_SHELF = [-0.69, -0.35, -0.17, 0.17, 0.35, 0.69].map((x) => x + MIDDLE);
/** In front of each yam, with a hollow for every lemon that the first one buys. */
const TROUGH = { width: 0.48, floor: 0.05, z: 0.2, hollows: lemonsFor(0), apart: 0.113 };
const YAM_IS = { up: CASE.plank + YAM.high / 2 - 0.01, down: CASE.plank - YAM.high / 2 + 0.115, z: -0.14 };
const JURY = [-0.42, -0.09, 0.24].map((x) => new THREE.Vector3(x, CASE.back, CASE.z - CASE.depth / 2 + 0.01));

/** The middle of its striking face is the origin, and it strikes along -y. The handle points along x. */
const HAMMER = { radius: 0.085, high: 0.19, handle: 0.44 };
const REST = { at: new THREE.Vector3(0.98, 0.088, 0.07), turn: turned(0, -0.35, Math.PI / 2 - 0.09) };
/** Whatever is on a shelf is hit from the front. */
const DOWN = turned(0);
const INWARDS = turned(Math.PI / 2);
const RAISED = 1;
/** Seconds of one blow. */
const BLOW = { raised: 0.13, lands: 0.21, over: 0.32 };
const GOES_BACK = 0.4;
/** Seconds after a yam has been hit. */
const LEMONS = { first: 0.16, next: 0.13, flies: 0.42 };
/** Seconds after the last lemon has landed. */
const COUNTS = { first: 0.45, next: 0.36, over: 1.75 };

const yamIsAt = (i: number, y: number) => new THREE.Vector3(YAMS_AT[i]!, y, YAM_IS.z);
const onShelf = (i: number) => new THREE.Vector3(ON_A_SHELF[i % ON_A_SHELF.length]!, SHELVES[Math.floor(i / ON_A_SHELF.length)]! + LEMON.high / 2, CASE.z + 0.075);
const inTrough = (yam: number, i: number) => new THREE.Vector3(YAMS_AT[yam]! + (i - (TROUGH.hollows - 1) / 2) * TROUGH.apart, TROUGH.floor + LEMON.high / 2 - 0.006, TROUGH.z);

function lemonShape(): Promise<THREE.Group> {
  const { across, high } = LEMON;
  const outline = [[0, -0.5], [0.16, -0.49], [0.24, -0.44], [0.62, -0.34], [0.92, -0.17], [1, 0], [0.92, 0.17], [0.62, 0.34], [0.24, 0.44], [0.16, 0.49], [0, 0.5]].map(([x, y]) => new THREE.Vector2(x! * across, y! * high));
  const bench = new Workbench("lemon peg").add("gloss", plain(new THREE.LatheGeometry(new THREE.SplineCurve(outline).getPoints(24).map(({ x, y }) => new THREE.Vector2(Math.max(0, x), y)), 22)), "#f9cf34");
  return face(bench, "gloss", { at: [0, 0, 0], width: across * 1.9, front: eggFront(across, high * 0.5, across), isPlain: true }).glue();
}
/** Its eyes are so far up that it still looks over the edge when it has been hit. */
function yamPeg(): Promise<THREE.Group> {
  const { across, high } = YAM;
  const bench = new Workbench("yam peg").add("gloss", plain(new THREE.SphereGeometry(1, 28, 20).scale(across, high / 2, across)), "#ef8f4c");
  for (const [x, y] of [[-0.03, -0.075], [0.035, -0.04], [0.01, -0.105]] as const) bench.add("gloss", put(board(0.034, 0.007, 0.008, 0.003), x, y, across * 0.86), "#cf6b36");
  return face(bench, "gloss", { at: [0, 0.062, 0], width: across * 1.75, front: eggFront(across * 0.93, 0.095, across * 0.95), isPlain: true }).glue();
}
function hammerShape(): Promise<THREE.Group> {
  const { radius, high, handle } = HAMMER;
  const bench = new Workbench("hammer").add("paint", put(lathed(radius, radius, high, 32, 0.022), 0, high / 2, 0), PAINT.red, 0.5);
  for (const y of [0.034, high - 0.034]) bench.add("paint", put(lathed(radius + 0.004, radius + 0.004, 0.024, 32, 0.008), 0, y, 0), PAINT.cream, 0.4);
  bench.add("wood", put(lathed(0.026, 0.022, handle, 16, 0.008), handle / 2, high / 2, 0, { lean: -Math.PI / 2 }));
  return bench.add("paint", put(plain(new THREE.SphereGeometry(0.036, 18, 12)), handle, high / 2, 0), PAINT.yellow, 0.4).glue();
}
function benchShape(): Promise<THREE.Group> {
  const { width, depth, z, plank, back } = CASE;
  const bench = new Workbench("hammer bench");
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.07, back, depth + 0.03, 0.024), MIDDLE + side * (width / 2 + 0.02), back / 2, z), PAINT.blue, 0.5);
    bench.add("paint", put(board(0.11, 0.06, 0.62, 0.022), MIDDLE + side * (width / 2 + 0.02), 0.03, z + 0.13), PAINT.blue, 0.5);
  }
  bench.add("paint", put(board(width, back - 0.02, 0.024, 0.01), MIDDLE, back / 2, z - depth / 2), PAINT.cream, 0.4);
  bench.add("paint", put(board(width + 0.14, 0.035, 0.12, 0.014), MIDDLE, back - 0.015, z - depth / 2), PAINT.blue, 0.5);
  bench.add("paint", put(board(width, 0.058, depth, 0.016), MIDDLE, plank - 0.029, z), PAINT.green, 0.5);
  for (const y of SHELVES) bench.add("paint", put(board(width, 0.022, depth, 0.008), MIDDLE, y - 0.011, z), PAINT.teal, 0.5);
  for (const x of YAMS_AT) {
    bench.add("paint", put(plain(new THREE.TorusGeometry(YAM.across + 0.012, 0.016, 10, 40)), x, plank + 0.004, YAM_IS.z, { tilt: Math.PI / 2 }), PAINT.yellow, 0.3);
    bench.add("matt", put(lathed(YAM.across + 0.008, YAM.across + 0.008, 0.003, 32, 0.001), x, plank + 0.001, YAM_IS.z), "#5b3a2c");
    bench.add("paint", put(board(TROUGH.width, TROUGH.floor, 0.17, 0.018), x, TROUGH.floor / 2, TROUGH.z), PAINT.orange, 0.5);
    for (let i = 0; i < TROUGH.hollows; i++) bench.add("matt", put(lathed(0.043, 0.043, 0.003, 26, 0.001), inTrough(YAMS_AT.indexOf(x), i).x, TROUGH.floor + 0.001, TROUGH.z), "#9c4a20");
  }
  return bench.glue();
}

type Target = { is: "yam" | "lemon"; i: number } | { is: "bench" };
interface Lemon {
  object: THREE.Object3D;
  grip: Grip;
  /** Which yam bought it, and its place in the trough there. */
  bought: { yam: number; place: number } | null;
}

/** Three yams above and a dozen lemons below. Every yam is the same, and fewer lemons jump out for each. */
export class HammerBench extends Machine {
  /** How many yams have been hit. */
  goes = 0;
  private readonly body: THREE.Object3D;
  private readonly hammer: THREE.Object3D;
  private readonly yams: { object: THREE.Object3D; grip: Grip; hitFor: number | null }[];
  private readonly lemons: Lemon[];
  private readonly jury: Jury;
  private readonly bench: Grip;
  private readonly mallet: Grip;
  /** In the order in which they were hit. */
  private readonly hits: number[] = [];
  private blow: { target: Target; since: number; from: THREE.Vector3; fromTurn: THREE.Quaternion } | null = null;
  private waiting: Target[] = [];
  /** Seconds since each lemon was squashed, for as long as it shows. */
  private readonly squashed = new Map<Lemon, number>();
  private jolted = 9;
  private isOpen = false;
  private landed = 0;
  /** Seconds since the last lemon landed. Null before that. */
  private counted: number | null = null;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<HammerBench> {
    const [body, hammer, yam, lemon, jury] = await Promise.all([benchShape(), hammerShape(), yamPeg(), lemonShape(), Jury.load(JURY, isCalm)]);
    return new HammerBench(sounds, isCalm, { body, hammer, yam, lemon, jury });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, { body, hammer, yam, lemon, jury }: Record<"body" | "hammer" | "yam" | "lemon", THREE.Group> & { jury: Jury }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.jury = jury;
    this.group.add(jury.group);
    this.body = this.moving(body);
    this.hammer = this.moving(hammer, ...REST.at.toArray());
    this.hammer.quaternion.copy(REST.turn);
    const pressed = (id: string, object: THREE.Object3D, radius: number, hits: () => Target | null): Grip => {
      const grip: Grip = { id, on: this.group, object, radius, enabled: false, verb: "press", onPress: () => {
        const target = hits();
        if (target) this.strike(target);
      } };
      this.grips.push(grip);
      return grip;
    };
    this.yams = YAMS_AT.map((_, i) => {
      const object = this.moving(yam.clone(), ...yamIsAt(i, YAM_IS.up).toArray());
      return { object, grip: pressed(`yam-${i}`, object, 0.16, () => ({ is: "yam", i })), hitFor: null };
    });
    this.lemons = Array.from({ length: START.lemons }, (_, i) => {
      const object = this.moving(lemon.clone(), ...onShelf(i).toArray());
      return { object, grip: pressed(`lemon-${i}`, object, 0.08, () => ({ is: "lemon", i })), bought: null };
    });
    // Whoever takes hold of the hammer means what it is for.
    this.mallet = pressed("hammer", hammer, 0.2, () => (this.nextYam === null ? null : { is: "yam", i: this.nextYam }));
    this.bench = pressed("bench", this.body, 0.05, () => ({ is: "bench" }));
    this.bench.isWhole = true;
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.offer();
  }
  private get nextYam(): number | null {
    const i = this.yams.findIndex((_, yam) => !this.hits.includes(yam));
    return i < 0 ? null : i;
  }
  private offer(): void {
    const mayHit = this.isOpen && this.nextYam !== null;
    for (const [i, { grip }] of this.yams.entries()) grip.enabled = mayHit && !this.hits.includes(i);
    for (const { grip, bought } of this.lemons) grip.enabled = mayHit && !bought;
    this.mallet.enabled = this.bench.enabled = mayHit;
  }
  get next(): Task | null {
    const { nextYam } = this;
    const grip = nextYam === null ? null : this.yams[nextYam]!.grip;
    return grip?.enabled ? { do: "press", grip } : null;
  }
  get isOver(): boolean {
    return this.counted !== null && this.counted >= COUNTS.over;
  }
  applaud(): void {
    this.jury.clap();
  }

  private strike(target: Target): void {
    if (target.is === "yam") this.hits.push(target.i);
    this.offer();
    // Every yam gets its blow, however quick somebody is. Anything else isn't waited for.
    if (this.blow) {
      if (target.is === "yam") this.waiting.push(target);
      return;
    }
    this.swingAt(target);
  }
  private swingAt(target: Target): void {
    this.stop(this.hammer);
    this.blow = { target, since: 0, from: this.hammer.position.clone(), fromTurn: this.hammer.quaternion.clone() };
  }
  /** Where the striking face lands, and how it comes there. */
  private contactOf(target: Target): { at: THREE.Vector3; turn: THREE.Quaternion } {
    if (target.is === "yam") return { at: yamIsAt(target.i, YAM_IS.up + YAM.high / 2 - 0.004), turn: DOWN };
    if (target.is === "lemon") return { at: onShelf(target.i).add(new THREE.Vector3(0, 0, LEMON.across)), turn: INWARDS };
    return { at: new THREE.Vector3(MIDDLE + 0.26, CASE.plank, YAM_IS.z + 0.02), turn: DOWN };
  }
  private swing(dt: number): void {
    const { blow, hammer } = this;
    if (!blow) return;
    const before = blow.since;
    blow.since += dt;
    const { since, from, fromTurn, target } = blow;
    const { at, turn } = this.contactOf(target);
    const comes = smoothstep(0, BLOW.raised, since);
    const lands = clamp((since - BLOW.raised) / (BLOW.lands - BLOW.raised), 0, 1) ** 2;
    const lifted = turn.clone().multiply(turned(0, 0, -RAISED * (1 - lands)));
    // It turns about the end of its handle, where the hand would be.
    const hand = new THREE.Vector3(HAMMER.handle, HAMMER.high / 2, 0);
    const place = hand.clone().applyQuaternion(turn).sub(hand.applyQuaternion(lifted)).add(at);
    if (since > BLOW.lands && target.is === "yam") place.y = this.yams[target.i]!.object.position.y + YAM.high / 2;
    hammer.position.lerpVectors(from, place, comes).y += Math.sin(comes * Math.PI) * 0.12;
    hammer.quaternion.slerpQuaternions(fromTurn, lifted, comes);
    if (before < BLOW.lands && since >= BLOW.lands) this.hit(target);
    if (since < BLOW.over) return;
    this.blow = null;
    const waiting = this.waiting.shift();
    if (waiting) this.swingAt(waiting);
    else this.send(hammer, REST.at, { seconds: GOES_BACK, hop: 0.16, turn: REST.turn, then: () => this.sounds.tock(0, 0.4) });
  }
  private hit(target: Target): void {
    this.jolted = 0;
    if (target.is === "yam") return this.sell(target.i);
    if (target.is === "lemon") {
      this.squashed.set(this.lemons[target.i]!, 0);
      this.sounds.squeak(0.45, 1.3);
      this.sounds.boing(0.7, 1.4);
      this.jury.isPuzzled = true;
      return;
    }
    this.sounds.thump();
    this.sounds.rattle(9, 0.35, "wood");
    this.jury.jump();
    for (const { object, bought } of this.lemons) if (!bought && !this.isMoving(object)) this.send(object, object.position.clone(), { seconds: 0.26, hop: 0.03 * this.sway });
  }
  /** Down it goes, and the lemons that it buys jump out. */
  private sell(i: number): void {
    const yam = this.yams[i]!;
    if (yam.hitFor !== null) return;
    yam.hitFor = 0;
    this.jury.isPuzzled = false;
    this.sounds.impact(2.4, 6);
    this.sounds.thump(0.8);
    const count = lemonsFor(this.goes++);
    // The lower shelf first, or those that are left would stand right behind those that were bought.
    const left = this.lemons.filter(({ bought }) => !bought);
    for (const [place, lemon] of left.slice(0, count).entries()) {
      lemon.bought = { yam: i, place };
      lemon.object.scale.setScalar(1);
      this.squashed.delete(lemon);
      this.send(lemon.object, inTrough(i, place), {
        wait: LEMONS.first + place * LEMONS.next, seconds: LEMONS.flies, hop: 0.34,
        then: () => {
          this.squashed.set(lemon, 0);
          this.sounds.pop(1.3 - place * 0.08);
          this.sounds.impact(0.12, 2.4);
          if (++this.landed === soldInAll) this.counted = 0;
        },
      });
    }
    this.offer();
  }
  /** All three are down, and what they bought stands in front of them, whoever did it. */
  finish(): void {
    for (const i of [0, 1, 2]) if (!this.hits.includes(i)) this.hits.push(i);
    this.goes = 0;
    for (const { object } of this.lemons) this.stop(object);
    for (const lemon of this.lemons) lemon.bought = null;
    let sold = 0;
    for (const i of this.hits) {
      this.yams[i]!.hitFor = 9;
      for (let place = 0, count = lemonsFor(this.goes++); place < count; place++) {
        const lemon = this.lemons[sold++]!;
        lemon.bought = { yam: i, place };
      }
    }
    for (const [i, { object, bought }] of this.lemons.entries()) {
      object.position.copy(bought ? inTrough(bought.yam, bought.place) : onShelf(i));
      object.scale.setScalar(1);
    }
    this.squashed.clear();
    this.landed = soldInAll;
    this.counted = COUNTS.over;
    this.blow = null;
    this.waiting = [];
    this.stop(this.hammer);
    this.hammer.position.copy(REST.at);
    this.hammer.quaternion.copy(REST.turn);
    this.jury.isPuzzled = false;
    this.offer();
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.counted;
    if (this.counted !== null) this.counted += dt;
    this.jolted += dt;
    this.swing(dt);
    for (const [i, yam] of this.yams.entries()) {
      if (yam.hitFor !== null) yam.hitFor += dt;
      const since = yam.hitFor ?? 0;
      const flat = yam.hitFor === null ? 0 : Math.exp(-since * 11) * Math.cos(since * 24) * this.sway;
      const hop = yam.hitFor === null ? Math.sin(clamp(this.jolted / 0.24, 0, 1) * Math.PI) * 0.035 * this.sway : 0;
      const down = smoothstep(0, 0.09, since);
      yam.object.position.copy(yamIsAt(i, YAM_IS.up + (YAM_IS.down - YAM_IS.up) * down + hop));
      yam.object.scale.set(1 + flat * 0.14, 1 - flat * 0.22, 1 + flat * 0.14);
    }
    for (const [lemon, age] of this.squashed) {
      const flat = Math.exp(-8 * age) * Math.cos(age * 27) * 0.42 * this.sway;
      lemon.object.scale.set(1 + flat * 0.5, 1 - flat, 1 + flat * 0.4);
      this.squashed.set(lemon, age + dt);
      if (age < 0.7) continue;
      lemon.object.scale.setScalar(1);
      this.squashed.delete(lemon);
      if (!lemon.bought) this.jury.isPuzzled = false;
    }
    this.body.position.y = -Math.exp(-this.jolted * 14) * Math.sin(this.jolted * 40) * 0.008 * this.sway;
    if (before !== null) this.countUp((moment) => before < moment && this.counted! >= moment);
    this.jury.watching = this.blow ? this.hammer.position : null;
    this.jury.update(dt);
  }
  /** What each yam has bought jumps, the first one first: that many, then fewer, then fewer. */
  private countUp(at: (moment: number) => boolean): void {
    for (const [go, yam] of this.hits.entries()) {
      if (!at(COUNTS.first + go * COUNTS.next)) continue;
      this.sounds.tock(4 - go * 2);
      for (const { object, bought } of this.lemons) if (bought?.yam === yam) this.send(object, inTrough(yam, bought.place), { seconds: 0.32, hop: 0.1 });
    }
  }
  override dispose(): void {
    super.dispose();
    this.jury.dispose();
  }
}
const soldInAll = [0, 1, 2].reduce((sum, go) => sum + lemonsFor(go), 0);
