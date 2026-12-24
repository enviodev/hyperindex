import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, buttonShape, cutOut, glassMaterial, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** How many times the bell can be rung, and how many marbles are owed. */
const RINGS = 3;
const OWED = 1;

const MARBLE = 0.066;
const COLORS = [PAINT.red, PAINT.blue, PAINT.yellow, PAINT.green, PAINT.orange, "#8a5fb0"] as const;
const BODY = { width: 0.62, height: 0.42, depth: 0.32, z: -0.11, bottom: 0.03 };
const FACE = BODY.z + BODY.depth / 2;
const GLOBE = { radius: 0.265, y: 0.72, count: 25 };
const EYES = { y: 0.345, apart: 0.1, white: 0.062, black: 0.03 };
const MOUTH = { y: 0.16, width: 0.2, height: 0.165 };
const GROOVE = { y: 0.03, z: 0.2, width: 0.94 };
/** Where the marbles come to rest, in the order they come out in: left, right, and one between them. */
const RESTS = [-0.28, 0.28, 0] as const;
const BELL = new THREE.Vector3(-0.77, 0.13, 0.06);
const PAGE = new THREE.Vector3(0.84, 0.41, -0.06);
/** From the middle of the page to the top of the 1 that is written on it. */
const DIGIT = { x: 0.1, y: -0.045, high: 0.13 };
const SHOULDER = new THREE.Vector3(BODY.width / 2 + 0.01, 0.3, 0.02);
const ARM = 0.31;
/** Where the hand with the pencil is when it isn't writing. */
const HAND = { idle: new THREE.Vector3(0.44, 0.66, 0.1), nearly: new THREE.Vector3(0.66, 0.42, 0.13), page: new THREE.Vector3(PAGE.x + DIGIT.x, PAGE.y + DIGIT.y, PAGE.z + 0.075) };
/** Seconds from the ring to the marble in the mouth, down the tongue, and along the groove. */
const GIVES = { gulp: 0.1, tongue: 0.24, rolls: 0.42, apart: 0.34 };
/** Seconds after the last marble has come to rest. It holds still, counts, holds still again, and only then writes. */
const COUNTS = { from: 0.45, each: 0.42, page: 1.85, writes: 2.25, written: 2.65, proud: 2.95, over: 4 };
const BLINKS = [1.71, 3.1, 3.35];

/** Metres above the ground, for something that hops `high` once in `seconds`. */
const hop = (since: number, seconds: number, high: number) => (since < 0 || since > seconds ? 0 : Math.sin((since / seconds) * Math.PI) * high);

interface Loose {
  object: THREE.Object3D;
  /** Seconds since it was asked for. Null: it is still inside. */
  age: number | null;
  hasLanded: boolean;
}

/**
 * A marble machine with two rules. A ring of the bell gives a marble, and then it writes down that it has. The
 * bell always comes first, so whoever rings again is given another one before anything has been written.
 */
export class MarbleMachine extends Machine {
  /** How many times the bell was rung. */
  rung = 0;
  /** What stands behind "paid" on its page. */
  paid = 0;
  private readonly body: THREE.Object3D;
  private readonly eyes: THREE.Object3D;
  private readonly pupils: THREE.Object3D;
  private readonly bell: THREE.Object3D;
  private readonly arm: { upper: THREE.Object3D; lower: THREE.Object3D; hand: THREE.Object3D };
  private readonly digit: THREE.Object3D;
  private readonly marbles: Loose[];
  private readonly heap: Heap;
  private readonly labels: Label[];
  private readonly glance = new THREE.Vector2();
  private readonly reach = HAND.idle.clone();
  private isOpen = false;
  private time = 0;
  private sinceRing = 9;
  private sinceLanded = 0;

  /** How far things shake, squash and swing: 0 for whoever asked for less of that. */
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<MarbleMachine> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const still = new Workbench("marble machine");
    // A groove for what comes out, with a lip so that nothing rolls off.
    still.add("paint", put(board(GROOVE.width, 0.03, 0.17, 0.01), 0, GROOVE.y - 0.015, GROOVE.z), PAINT.navy, 0.5);
    for (const side of [-1, 1]) {
      still.add("paint", put(board(GROOVE.width, side > 0 ? 0.05 : 0.06, 0.02, 0.008), 0, GROOVE.y + 0.005, GROOVE.z + side * 0.088), PAINT.teal, 0.6);
      still.add("paint", put(board(0.025, 0.08, 0.17, 0.01), side * (GROOVE.width / 2), GROOVE.y + 0.01, GROOVE.z), PAINT.teal, 0.6);
    }
    still.add("paint", put(lathed(0.15, 0.17, 0.05, 36, 0.012), BELL.x, 0.025, BELL.z), PAINT.teal, 0.6).add("paint", put(lathed(0.125, 0.14, 0.08, 36, 0.012), BELL.x, 0.09, BELL.z), PAINT.cream, 0.5);
    // The two rules stand on posts, one on each side: the bell on the left, the page on the right.
    still.add("wood", put(board(0.035, 0.7, 0.03, 0.008), BELL.x, 0.35, -0.16)).add("paint", put(board(0.56, 0.34, 0.03, 0.012), BELL.x, 0.62, -0.135), PAINT.yellow, 0.5);
    for (const side of [-1, 1]) still.add("wood", put(board(0.035, 0.7, 0.03, 0.008), PAGE.x + side * 0.17, 0.34, -0.14, { lean: side * 0.06 }));
    still.add("wood", put(board(0.56, 0.74, 0.025, 0.012), PAGE.x, 0.47, PAGE.z - 0.02));
    const body = new Workbench("obedient");
    const { width, height, depth, z, bottom } = BODY;
    body.add("paint", put(board(width, height, depth, 0.035), 0, bottom + height / 2, z), PAINT.red, 0.5).add("paint", put(board(width + 0.05, 0.05, depth + 0.05, 0.016), 0, bottom + 0.012, z), PAINT.yellow, 0.6);
    body.add("paint", put(lathed(0.235, 0.27, 0.05, 40, 0.012), 0, bottom + height + 0.02, z), PAINT.yellow, 0.6);
    body.add("paint", put(lathed(0.1, 0.17, 0.06, 36, 0.016), 0, GLOBE.y + GLOBE.radius + 0.005, z), PAINT.red, 0.5).add("paint", put(plain(new THREE.SphereGeometry(0.036, 20, 14)), 0, GLOBE.y + GLOBE.radius + 0.055, z), PAINT.yellow);
    // A mouth, with a tongue that marbles roll down.
    body.add("paint", put(cutOut(roundedShape(MOUTH.width + 0.05, MOUTH.height + 0.05, 0.075), 0.018), 0, MOUTH.y, FACE - 0.006), PAINT.cream, 0.4).add("matt", put(cutOut(roundedShape(MOUTH.width, MOUTH.height, 0.07), 0.01, 0.002), 0, MOUTH.y, FACE + 0.004), "#2a1210");
    body.add("paint", put(board(0.13, 0.018, 0.13, 0.008), 0, 0.075, FACE + 0.055, { tilt: 0.3 }), PAINT.pink, 0.2);
    const eyes = new Workbench("obedient eyes");
    for (const side of [-1, 1]) eyes.add("gloss", put(plain(new THREE.SphereGeometry(EYES.white, 24, 16).scale(1, 1.12, 0.45)), side * EYES.apart, 0, 0), "#fffaf0");
    const pupils = new Workbench("obedient pupils");
    for (const side of [-1, 1]) pupils.add("gloss", put(plain(new THREE.SphereGeometry(EYES.black, 18, 12).scale(1, 1.1, 0.4)), side * EYES.apart, 0, 0), "#17120f");
    const bell = new Workbench("big bell");
    bell.add("gold", put(plain(new THREE.SphereGeometry(0.115, 34, 16, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.95, 1)), 0, 0.004, 0), "#f0c04a").add("gold", put(lathed(0.125, 0.125, 0.014, 34, 0.005), 0, 0.007, 0), "#f0c04a");
    bell.add("gold", put(lathed(0.018, 0.018, 0.04, 16, 0.004), 0, 0.125, 0), "#f0c04a").add("gloss", put(buttonShape().scale(0.075, 0.12, 0.075), 0, 0.14, 0), PAINT.red);
    const limb = (id: string) => new Workbench(id).add("paint", put(lathed(0.021, 0.021, ARM, 18, 0.008), 0, ARM / 2, 0), PAINT.red, 0.5).add("paint", put(plain(new THREE.SphereGeometry(0.03, 18, 12)), 0, 0, 0), PAINT.yellow).glue();
    // Its origin is the point of the pencil.
    const hand = new Workbench("hand").add("paint", put(plain(new THREE.SphereGeometry(0.042, 20, 14)), -0.02, 0.1, 0.015), PAINT.cream);
    const along = { lean: 0.24 };
    hand.add("paint", put(lathed(0.014, 0.014, 0.17, 6, 0.002), -0.03, 0.125, 0, along), PAINT.blue, 0.3).add("matt", put(lathed(0.013, 0.002, 0.036, 12, 0.0005), -0.0045, 0.018, 0, along), "#e8c79a").add("felt", put(lathed(0.015, 0.015, 0.026, 12, 0.004), -0.053, 0.216, 0, along), PAINT.pink);
    const digit = new Workbench("one").add("matt", put(board(0.03, DIGIT.high, 0.004, 0.0015), 0, -DIGIT.high / 2, 0), "#d1402f").add("matt", put(board(0.026, 0.05, 0.004, 0.0015), -0.019, -0.021, 0, { lean: -0.85 }), "#d1402f");
    const marble = (i: number) => new Workbench(`marble ${i}`).add("gloss", plain(new THREE.SphereGeometry(MARBLE, 28, 18)), COLORS[i % COLORS.length]).add("gloss", put(plain(new THREE.TorusGeometry(MARBLE - 0.004, 0.0075, 8, 30)), 0, 0, 0, { tilt: 0.5, turn: 0.4 }), "#fff6df").glue();
    const heaped = new Workbench("heaped marble").add("gloss", plain(new THREE.SphereGeometry(MARBLE, 18, 12)));
    return new MarbleMachine(sounds, isCalm, {
      still: await still.glue(), body: await body.glue(), eyes: await eyes.glue(), pupils: await pupils.glue(), bell: await bell.glue(),
      upper: await limb("upper arm"), lower: await limb("lower arm"), hand: await hand.glue(), digit: await digit.glue(),
      marbles: await Promise.all(Array.from({ length: RINGS }, (_, i) => marble(i))), heaped: (await heaped.glue()).children[0] as THREE.Mesh,
    });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, made: Record<"still" | "body" | "eyes" | "pupils" | "bell" | "upper" | "lower" | "hand" | "digit", THREE.Group> & { marbles: THREE.Group[]; heaped: THREE.Mesh }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.group.add(made.still);
    this.heap = new Heap(made.heaped);
    const glass = new THREE.Mesh(new THREE.SphereGeometry(GLOBE.radius, 40, 28), glassMaterial());
    glass.position.set(0, GLOBE.y, BODY.z);
    glass.renderOrder = 2;
    this.eyes = made.eyes;
    this.pupils = made.pupils;
    this.eyes.position.set(0, EYES.y, FACE + 0.004);
    this.pupils.position.z = 0.024;
    this.eyes.add(this.pupils);
    this.heap.mesh.position.set(0, GLOBE.y, BODY.z);
    this.body = this.moving(made.body.add(this.eyes, this.heap.mesh, glass));
    this.bell = this.moving(made.bell, ...BELL.toArray());
    this.arm = { upper: this.moving(made.upper), lower: this.moving(made.lower), hand: this.moving(made.hand) };
    this.digit = this.moving(made.digit, PAGE.x + DIGIT.x, PAGE.y + DIGIT.y, PAGE.z + 0.004);
    this.digit.visible = false;
    this.marbles = made.marbles.map((object) => {
      object.visible = false;
      return { object: this.moving(object), age: null, hasLanded: false };
    });
    this.grips.push({ id: "bell", on: this.group, object: this.bell, radius: 0.15, enabled: false, verb: "press", onPress: () => this.ring() });

    const [paper, ink] = ["#f8efd6", "#2e2018"];
    const label = (lines: { text: string; size: number; color?: string }[], width: number, height: number, [x, y, z]: readonly [number, number, number], look: { background?: string; align?: CanvasTextAlign } = {}) => {
      const made = new Label(lines.map((line) => ({ ...line, font: FONTS.hand, weight: 400 })), width, height, { background: paper, ink, ...look }, 0.14);
      made.mesh.position.set(x, y, z);
      return made;
    };
    this.labels = [
      label([{ text: "Rule 1", size: 62, color: "#b3261c" }, { text: "Bell? Give", size: 88 }, { text: "one marble.", size: 88 }], 0.51, 0.29, [BELL.x, 0.62, -0.118]),
      label([{ text: "Rule 2", size: 62, color: "#b3261c" }, { text: "Write it down.", size: 80 }], 0.5, 0.2, [PAGE.x, 0.71, PAGE.z - 0.005]),
      label([{ text: `Owed  ${OWED}`, size: 130 }, { text: "Paid", size: 130 }], 0.46, 0.38, [PAGE.x, PAGE.y - 0.01, PAGE.z - 0.004], { align: "left" }),
      label([{ text: "everybody's", size: 88 }], 0.44, 0.105, [0, BODY.bottom + BODY.height + 0.014, FACE + 0.115], { background: PAINT.yellow }),
    ];
    for (const { mesh } of this.labels) this.group.add(mesh);
    this.moveArm();
  }

  /** From now on the bell can be rung. */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.grips[0]!.enabled = true;
  }
  /** How many marbles have come out of its mouth. */
  get out(): number {
    return this.marbles.filter(({ object }) => object.visible).length;
  }
  /** It has given, counted and written, and sits there pleased with itself. */
  get isOver(): boolean {
    return this.sinceLanded >= COUNTS.over;
  }
  /** Three marbles out and one written down, whoever did it. */
  finish(): void {
    this.rung = RINGS;
    this.grips[0]!.enabled = false;
    for (const [i, marble] of this.marbles.entries()) {
      marble.age ??= 9;
      marble.hasLanded = true;
      marble.object.visible = true;
      marble.object.position.set(RESTS[i]!, GROOVE.y + MARBLE, GROOVE.z);
    }
    this.sinceLanded = COUNTS.over;
    this.write(1);
  }
  private ring(): void {
    const last = this.marbles[this.rung - 1];
    // Rung faster than it can give, it owes the next one a moment later.
    this.marbles[this.rung]!.age = last ? Math.min(0, last.age! - GIVES.apart) : 0;
    this.rung++;
    this.sinceRing = 0;
    this.sounds.bell(0.8);
    this.sounds.rattle(5, 0.4);
    this.heap.jump();
    if (this.rung === RINGS) this.grips[0]!.enabled = false;
  }
  private write(share: number): void {
    this.digit.visible = share > 0;
    this.digit.scale.y = Math.max(share, 1e-3);
    if (share === 1) this.paid = OWED;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.sinceRing += dt;
    for (const [i, marble] of this.marbles.entries()) this.roll(marble, i, dt);
    if (this.marbles.every(({ hasLanded }) => hasLanded)) this.count(dt);
    this.heap.update(dt);
    const { bell, body, sinceRing } = this;
    bell.rotation.z = Math.sin(sinceRing * 34) * 0.13 * this.sway * Math.exp(-sinceRing * 6);
    // It gulps, and is taller for a moment as the marble comes out.
    const squash = this.sway * (-0.07 * hop(sinceRing, 0.16, 1) + 0.05 * hop(sinceRing - 0.16, 0.24, 1));
    body.scale.set(1 - squash * 0.6, 1 + squash, 1 - squash * 0.6);
    this.look(dt);
    this.moveArm(dt);
  }
  private roll(marble: Loose, i: number, dt: number): void {
    if (marble.age === null || marble.hasLanded) return;
    const before = marble.age;
    marble.age += dt;
    const { object } = marble;
    const out = marble.age - GIVES.gulp;
    if (before < GIVES.gulp && out >= 0) {
      this.sounds.pop(0.9 + i * 0.12);
      this.heap.drop();
      object.visible = true;
    }
    const down = clamp(out / GIVES.tongue, 0, 1);
    const along = clamp((out - GIVES.tongue) / GIVES.rolls, 0, 1);
    const eased = 1 - (1 - along) ** 2;
    const inMouth = MOUTH.y - 0.005;
    object.position.set(RESTS[i]! * eased, inMouth + (GROOVE.y + MARBLE - inMouth) * down * down + hop(out - GIVES.tongue, 0.16, 0.02), FACE - 0.08 + (GROOVE.z - FACE + 0.08) * down);
    object.rotation.set((down * 0.2) / MARBLE, 0, (-RESTS[i]! * eased) / MARBLE);
    if (along < 1) return;
    marble.hasLanded = true;
    this.sounds.impact(0.05, 3, "glass");
    this.sounds.tock(i);
  }
  /** All three are out. Eyes along them one by one, then to the page, and only now it writes. */
  private count(dt: number): void {
    const before = this.sinceLanded;
    this.sinceLanded += dt;
    const { sinceLanded: now } = this;
    const at = (moment: number) => before < moment && now >= moment;
    for (const [place, i] of LEFT_TO_RIGHT.entries()) {
      const from = COUNTS.from + place * COUNTS.each;
      if (at(from)) this.sounds.tock(place);
      this.marbles[i]!.object.position.y = GROOVE.y + MARBLE + hop(now - from, 0.26, 0.055);
    }
    if (at(COUNTS.writes)) this.sounds.squeak(1.6);
    if (now >= COUNTS.writes && this.paid === 0) this.write(clamp((now - COUNTS.writes) / (COUNTS.written - COUNTS.writes), 0, 1));
    if (at(COUNTS.proud)) this.sounds.bell(0.3);
  }
  private get isWaitingForMore(): boolean {
    return this.rung > 0 && this.sinceRing > 0.95 && this.sinceLanded === 0;
  }
  /** What it is looking at, from -1 to 1 each way. */
  private get wanted(): readonly [x: number, y: number] {
    const { sinceLanded: now } = this;
    if (this.sinceRing < 0.3) return [-1, 0.1];
    if (now === 0) return this.rung === 0 ? [Math.sin(this.time * 0.7) > 0.3 ? -1 : 0, 0] : this.isWaitingForMore ? [1, 0.2] : [RESTS[this.rung - 1]! * 2, -1];
    if (now < COUNTS.from) return [0, 0];
    const place = Math.floor((now - COUNTS.from) / COUNTS.each);
    if (place < RINGS) return [(place - 1) * 0.8, -1];
    return now < COUNTS.proud ? [1, 0.1] : [0, 0];
  }
  private look(dt: number): void {
    const [x, y] = this.wanted;
    this.glance.set(approach(this.glance.x, x, 16, dt), approach(this.glance.y, y, 16, dt));
    this.pupils.position.set(this.glance.x * 0.026, this.glance.y * 0.03, 0.024);
    const { sinceLanded: now, time } = this;
    // Once before it turns to the page. And blink, blink: that was right, as far as it knows.
    const isBlinking = BLINKS.some((from) => now > from && now < from + 0.12) || (now === 0 && time % 3.7 > 3.58);
    this.eyes.scale.y = isBlinking ? 0.12 : 1;
  }
  /** It goes to write after every marble, and every bell calls it back. */
  private moveArm(dt = 9): void {
    const { sinceLanded: now, reach, arm } = this;
    const isWriting = now >= COUNTS.page && now < COUNTS.written + 0.12;
    const to = isWriting ? HAND.page.clone().setY(HAND.page.y - DIGIT.high * smoothstep(COUNTS.writes, COUNTS.written, now)) : this.isWaitingForMore ? HAND.nearly : HAND.idle;
    const rate = isWriting ? 11 : this.isWaitingForMore ? 3 : 14;
    for (const axis of ["x", "y", "z"] as const) reach[axis] = approach(reach[axis], to[axis], rate, dt);
    if (!isWriting && this.isWaitingForMore) reach.y += Math.sin(this.time * 9) * 0.0012 * this.sway;
    arm.hand.position.copy(reach);
    const wrist = reach.clone().add(new THREE.Vector3(-0.03, 0.1, 0));
    const across = wrist.clone().sub(SHOULDER);
    const length = Math.min(across.length(), ARM * 1.98);
    const side = new THREE.Vector3(across.y, -across.x, 0).normalize();
    const elbow = SHOULDER.clone().addScaledVector(across, 0.5).addScaledVector(side, Math.sqrt(ARM ** 2 - (length / 2) ** 2));
    for (const [limb, from, to] of [[arm.upper, SHOULDER, elbow], [arm.lower, elbow, wrist]] as const) {
      limb.position.copy(from);
      limb.quaternion.setFromUnitVectors(UP, to.clone().sub(from).normalize());
    }
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
    this.heap.dispose();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
const LEFT_TO_RIGHT = [0, 2, 1] as const;

const HEAP = { gravity: 5, steps: 3, awake: 1.4 };
/** Marbles in a glass ball, which jump when it is rung and sink when one has left. Its origin is the middle of the ball. */
class Heap {
  readonly mesh: THREE.InstancedMesh;
  private readonly at: THREE.Vector3[];
  private readonly before: THREE.Vector3[];
  private readonly random = new Random("heap");
  /** Seconds it goes on moving. */
  private awake = 0;

  constructor(one: THREE.Mesh) {
    this.mesh = new THREE.InstancedMesh(one.geometry, one.material, GLOBE.count);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.at = Array.from({ length: GLOBE.count }, (_, i) => new THREE.Vector3(this.random.range(-0.12, 0.12), -0.12 + i * 0.007, this.random.range(-0.12, 0.12)));
    this.before = this.at.map((at) => at.clone());
    for (let i = 0; i < GLOBE.count; i++) this.mesh.setColorAt(i, new THREE.Color(COLORS[i % COLORS.length]));
    this.awake = 9;
    for (let i = 0; i < 90; i++) this.step(1 / 60);
    this.awake = 0;
    this.show();
  }
  jump(): void {
    this.awake = HEAP.awake;
    for (const before of this.before) before.y -= this.random.range(0.002, 0.012);
  }
  /** One of them has gone out at the bottom. */
  drop(): void {
    this.awake = HEAP.awake;
    const lowest = this.at.reduce((least, { y }, i) => (y < this.at[least]!.y ? i : least), 0);
    this.at.splice(lowest, 1);
    this.before.splice(lowest, 1);
    this.mesh.count = this.at.length;
  }
  update(dt: number): void {
    if (this.awake <= 0) return;
    this.awake -= dt;
    this.step(Math.min(dt, 1 / 30));
    this.show();
  }
  private step(dt: number): void {
    const { at, before } = this;
    for (const [i, one] of at.entries()) {
      const [x, y, z] = one.toArray();
      one.multiplyScalar(1.96).addScaledVector(before[i]!, -0.96);
      one.y -= HEAP.gravity * dt * dt;
      before[i]!.set(x, y, z);
    }
    const inside = GLOBE.radius - MARBLE - 0.006;
    const apart = new THREE.Vector3();
    for (let round = 0; round < HEAP.steps; round++) {
      for (let i = 0; i < at.length; i++) {
        for (let j = i + 1; j < at.length; j++) {
          const distance = apart.subVectors(at[i]!, at[j]!).length();
          if (distance >= MARBLE * 2 || distance === 0) continue;
          apart.multiplyScalar((MARBLE * 2 - distance) / distance / 2);
          at[i]!.add(apart);
          at[j]!.sub(apart);
        }
        if (at[i]!.length() > inside) at[i]!.setLength(inside);
      }
    }
  }
  private show(): void {
    const matrix = new THREE.Matrix4();
    for (const [i, { x, y, z }] of this.at.entries()) this.mesh.setMatrixAt(i, matrix.makeTranslation(x, y, z));
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.dispose();
  }
}
