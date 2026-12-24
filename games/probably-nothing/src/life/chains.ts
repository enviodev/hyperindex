import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { clamp, Random, smoothstep } from "../engine/math.ts";
import { posed, type BodyId, type Troupe } from "./bodies.ts";
import { LANES, work, walk } from "./kinds.ts";
import { mayCross, type Toy } from "./moves.ts";

// Things that belong to somebody, and what goes wrong with them. Whatever falls has a cause that could
// be seen, wobbles first, and falls the same way every time.

export type ChainId = "parcel" | "dominoes" | "ratString" | "ladder" | "papers";
/** How much of a hall's attention each one takes. */
export const LOUDNESS: Record<ChainId, 1 | 2 | 3> = { parcel: 3, dominoes: 3, ratString: 3, ladder: 1, papers: 2 };

const FLOOR = 0.05;
/** The front of the bumper, from the middle of the wagon. */
const BUMPER = 1.95;
/** What rolls beside the line stays out of the wheels' way. */
const GUTTER = 1.02;

export type Sounds = Pick<GameAudio, "impact" | "rattle" | "squeak" | "creak">;
/** What there is to know, every frame. */
export interface Now {
  dt: number;
  wagonZ: number;
  speed: number;
  /** Nobody starts anything. */
  isCalm: boolean;
  /** Null while somebody talks. */
  sounds: Sounds | null;
  puff(x: number, y: number, z: number): void;
}
export interface Happening {
  /** The end of it that is further along the line. */
  readonly end: number;
  update(now: Now): void;
  draw(troupe: Troupe): void;
}

// ---- Falling ----

export interface Fall {
  from: THREE.Vector3;
  velocity: THREE.Vector3;
  /** How it is turned before it falls. */
  turn: number;
  /** Quarter turns about x and z on the way, so that it always lands on a side. */
  tumbles: readonly [x: number, z: number];
  /** How high its middle is when it lies. */
  half: number;
  size: number;
}
const GRAVITY = 9.82;
const BOUNCE = 0.34;
const GRIP = 2.6;
const euler = new THREE.Euler(0, 0, 0, "YXZ");
const quaternion = new THREE.Quaternion();
const position = new THREE.Vector3();
const scale = new THREE.Vector3();
/** A parabola, two bounces and a roll. The same every time, so no physics. The matrix is for the middle of the thing. */
export function fallen({ from, velocity, turn, tumbles, half, size }: Fall, time: number, into: THREE.Matrix4): THREE.Matrix4 {
  const floor = FLOOR + half;
  const first = (velocity.y + Math.sqrt(velocity.y ** 2 + 2 * GRAVITY * Math.max(0, from.y - floor))) / GRAVITY;
  let [height, along, left, rise] = [0, 0, time, GRAVITY * first - velocity.y];
  if (left < first) {
    height = from.y - floor + velocity.y * left - (GRAVITY / 2) * left * left;
    along = left;
  } else {
    along = first;
    left -= first;
    let share = 1;
    for (let bounce = 0; bounce < 2 && left > 0; bounce++) {
      rise *= BOUNCE;
      share *= 0.6;
      const seconds = (2 * rise) / GRAVITY;
      const inAir = Math.min(left, seconds);
      height = rise * inAir - (GRAVITY / 2) * inAir * inAir;
      along += share * inAir;
      left -= seconds;
    }
    if (left > 0) {
      height = 0;
      along += (share * 0.6 * (1 - Math.exp(-GRIP * left))) / GRIP;
    }
  }
  const settled = smoothstep(0, first * 1.45, time) * (Math.PI / 2);
  position.set(from.x + velocity.x * along, floor + height, from.z + velocity.z * along);
  return into.compose(position, quaternion.setFromEuler(euler.set(tumbles[0] * settled, turn, tumbles[1] * settled)), scale.setScalar(size));
}

const matrix = new THREE.Matrix4();
const lowered = new THREE.Matrix4();
/** For shapes that stand on their origin, when it is their middle that flies. */
const fromMiddle = (from: THREE.Matrix4, half: number) => from.multiply(lowered.makeTranslation(0, -half, 0));
const PARCEL = { height: 0.414, half: 0.207 };

// ---- Belongings ----

/** Parcels to be carried from here to there, and one more there each time. Then from there to here. */
export class Heaps implements Happening {
  readonly end: number;
  private readonly toy: Toy;
  private readonly from: number;
  private readonly far: number;
  private readonly piled = [3, 2];
  constructor(toy: Toy, metres: number) {
    this.toy = toy;
    this.from = toy.home + 0.62;
    this.far = toy.home - metres - 0.66;
    this.end = this.far;
  }
  update(): void {
    if (this.toy.putDown === "parcel" && this.piled[0]! > 0) {
      this.piled[0]!--;
      this.piled[1]!++;
    }
  }
  draw(troupe: Troupe): void {
    for (const [i, z] of [this.from, this.far].entries()) {
      const count = this.piled[i]!;
      if (count > 0) troupe.addContact(this.toy.side * 2.14, z, 1);
      for (let j = 0; j < count; j++) troupe.add("parcel", posed(matrix, this.toy.side * (2.14 + (j % 2) * 0.04), FLOOR + j * PARCEL.height, z, { turn: Math.sin(j * 9 + z) * 0.34 }));
    }
  }
}

/** Metres past him, so that it doesn't hide him from whoever comes. */
const PILE_PAST = 0.3;
/** What a sweeper has swept together. Nobody has told him about trains. */
export class Pile implements Happening {
  readonly end: number;
  private readonly x: number;
  private readonly kind: "crumbs" | "mug" | "lines" | "last";
  private readonly crumbs: { x: number; z: number; out: number; along: number; up: number; size: number }[];
  private blown = -1;
  constructor(toy: Toy, kind: "crumbs" | "mug" | "lines" | "last") {
    this.end = toy.home;
    this.x = toy.side * 1.36;
    this.kind = kind;
    const random = new Random(toy.home);
    this.crumbs = Array.from({ length: 12 }, () => ({ x: random.range(-0.12, 0.12), z: random.range(-0.12, 0.12), out: toy.side * random.range(0.1, 0.95), along: -random.range(0.5, 2.6), up: random.range(1.2, 2.7), size: random.range(0.2, 0.42) }));
  }
  update(now: Now): void {
    if (this.kind !== "crumbs") return;
    if (this.blown >= 0) this.blown += now.dt;
    else if (now.wagonZ - this.end < 3.8 && now.speed > 1.5 && !now.isCalm) {
      this.blown = 0;
      now.puff(this.x, 0.15, this.end - PILE_PAST);
      now.sounds?.rattle(4, 0.4, "wood");
    }
  }
  draw(troupe: Troupe): void {
    const { x, blown } = this;
    const z = this.end - PILE_PAST;
    if (this.kind === "lines") {
      // Swept by somebody who has never seen a crumb before, and has a ruler.
      for (let i = 0; i < 4; i++) troupe.add("crumbs", posed(matrix, x - Math.sign(x) * 0.18 + Math.sign(x) * i * 0.16, FLOOR + 0.02, z, { size: [0.09, 0.28, 5.4] }));
      return;
    }
    if (this.kind === "mug") {
      troupe.addContact(x, z, 0.9);
      return troupe.add("mug", posed(matrix, x, FLOOR + 0.35, z, { tilt: Math.PI, turn: 0.7, size: 2.5 }), MUG_RED);
    }
    if (this.kind === "last") return troupe.add("crumbs", posed(matrix, x, FLOOR, z, { size: 0.42 }));
    if (blown < 0) {
      troupe.addContact(x, z, 0.95);
      return troupe.add("crumbs", posed(matrix, x, FLOOR, z, { size: 1.25 }));
    }
    troupe.add("crumbs", posed(matrix, x, FLOOR, z, { size: 0.55 }));
    for (const crumb of this.crumbs) {
      const time = Math.min(blown, crumb.up / 3.6);
      const share = 1 - Math.exp(-2.4 * blown);
      troupe.add("crumbs", posed(matrix, x + crumb.x + crumb.out * share, FLOOR + crumb.up * time - 3.6 * time * time, z + crumb.z + crumb.along * share, { turn: crumb.along * share * 3, size: crumb.size }));
    }
  }
}
const MUG_RED = new THREE.Color("#d9483b");

/** Got away, and somebody is after it. */
export class RunawayMarble implements Happening {
  end: number;
  private readonly side: number;
  private readonly slope: (z: number) => number;
  private speed = 0;
  private rolled = 0;
  private isLoose = false;
  private readonly spin = new THREE.Quaternion();
  constructor(toy: Toy, slope: (z: number) => number) {
    this.end = toy.home - 1.5;
    this.side = toy.side;
    this.slope = slope;
  }
  update({ dt, wagonZ, speed, isCalm, sounds }: Now): void {
    // The joint in the rail knocks it.
    if (!this.isLoose) {
      if (wagonZ - this.end > 14.5 || isCalm) return;
      this.isLoose = true;
      this.speed = 2.6;
      sounds?.impact(0.05, 2, "glass", this.side * 0.4);
    }
    if (isCalm) this.speed *= Math.exp(-3 * dt);
    else this.speed = clamp(this.speed + (4 * this.slope(this.end) - 0.12) * dt, 1.9, Math.max(3.4, speed * 0.55));
    this.end -= this.speed * dt;
    this.rolled += this.speed * dt;
  }
  draw(troupe: Troupe): void {
    const x = this.side * (1.24 + Math.sin(this.rolled * 0.8) * 0.07);
    troupe.addContact(x, this.end, 0.6);
    this.spin.setFromAxisAngle(ACROSS, -this.rolled / 0.24);
    troupe.add("marble", fromMiddle(matrix.compose(position.set(x, FLOOR + 0.24, this.end), this.spin, scale.setScalar(1.35)), 0.18), MARBLE_BLUE);
  }
}
const ACROSS = new THREE.Vector3(1, 0, 0);
const MARBLE_BLUE = new THREE.Color("#4aa3c5");

/** His duck, on a string. She goes where he goes, and he stands in front of her. */
export class DuckOnWheels implements Happening {
  private readonly toy: Toy;
  private readonly at: { x: number; z: number };
  private isGuarding = false;
  private yaw = Math.PI;
  /** Null: there is only the string. */
  private readonly hasDuck: boolean;
  private rolled = 0;
  constructor(toy: Toy, hasDuck: boolean) {
    this.toy = toy;
    this.hasDuck = hasDuck;
    this.at = { x: toy.x + toy.side * 0.2, z: toy.z + 1.5 };
  }
  get end(): number {
    return this.toy.z;
  }
  update({ dt, wagonZ, isCalm }: Now): void {
    const { toy, at } = this;
    if (this.hasDuck && !this.isGuarding && !isCalm && wagonZ - toy.z < 11 && wagonZ - toy.z > 0) {
      this.isGuarding = true;
      const here = toy.home - toy.z;
      toy.begin([walk(here - 2.35, "trot"), work("stand", 1, "back"), { do: "wait", until: "passed", as: "stand", facing: "back" }, walk(here + 9, "stroll")]);
    }
    if (this.isGuarding && toy.z > at.z - 1.2) {
      at.x += (toy.side * 2.42 - at.x) * (1 - Math.exp(-5 * dt));
      return;
    }
    const [dx, dz] = [toy.x + toy.side * 0.16 - at.x, toy.z - at.z];
    const far = Math.hypot(dx, dz);
    if (far <= 1.5) return;
    at.x += (dx / far) * (far - 1.5);
    at.z += (dz / far) * (far - 1.5);
    this.rolled += far - 1.5;
    this.yaw = Math.atan2(dx, dz);
  }
  draw(troupe: Troupe): void {
    const { toy, at, yaw } = this;
    // It is held at the height of a trunk, on the side he faces away from.
    const behind = { x: toy.x - Math.sin(toy.yaw) * 0.42, z: toy.z - Math.cos(toy.yaw) * 0.42 };
    const front = this.hasDuck ? { x: at.x + Math.sin(yaw) * 0.22, y: FLOOR + 0.16, z: at.z + Math.cos(yaw) * 0.22 } : { x: behind.x - Math.sin(toy.yaw) * 0.95, y: 0.44, z: behind.z - Math.cos(toy.yaw) * 0.95 };
    const [dx, dy, dz] = [behind.x - front.x, 0.52 - front.y, behind.z - front.z];
    const long = Math.hypot(dx, dy, dz);
    troupe.add("string", posed(matrix, front.x, front.y, front.z, { tilt: -Math.asin(dy / long), turn: Math.atan2(dx, dz), size: [1, 1, long] }));
    if (!this.hasDuck) return;
    troupe.addContact(at.x, at.z, 0.7);
    const rattle = Math.sin(this.rolled * 14) * 0.02;
    troupe.add("duckCart", posed(matrix, at.x, FLOOR, at.z, { turn: yaw, lean: rattle, size: 1.15 }));
    troupe.add("duck", posed(matrix, at.x, FLOOR + 0.165, at.z, { turn: yaw, lean: rattle, size: DUCK_SIZE }));
  }
}
const DUCK_SIZE = 1.5;

/** Somebody's furniture: it stands where he stands. */
export class Furniture implements Happening {
  private readonly id: BodyId;
  private readonly place: THREE.Matrix4;
  private readonly shadow: number;
  private readonly at: THREE.Vector3;
  private readonly color: THREE.Color | undefined;
  constructor(id: BodyId, x: number, y: number, z: number, pose: Parameters<typeof posed>[4], { shadow = 0, color }: { shadow?: number; color?: THREE.Color } = {}) {
    this.id = id;
    this.at = new THREE.Vector3(x, y, z);
    this.place = posed(new THREE.Matrix4(), x, y, z, pose);
    this.shadow = shadow;
    this.color = color;
  }
  get end(): number {
    return this.at.z;
  }
  update(): void {}
  draw(troupe: Troupe): void {
    if (this.shadow) troupe.addContact(this.at.x, this.at.z, this.shadow);
    troupe.add(this.id, this.place, this.color);
  }
}

// ---- Chains ----

/** A mender's ladder. It rocks when the train goes by, and the string he holds flickers with it. */
export class Ladder implements Happening {
  readonly end: number;
  private readonly toy: Toy;
  /** Told whether the string has light. */
  private readonly onContact: ((isOn: boolean) => void) | null;
  private rocked = -1;
  private wasOn = true;
  constructor(toy: Toy, onContact: ((isOn: boolean) => void) | null) {
    this.toy = toy;
    this.end = toy.home;
    this.onContact = onContact;
  }
  update({ dt, wagonZ, isCalm, sounds }: Now): void {
    if (this.rocked >= 0) this.rocked += dt;
    else if (wagonZ - this.end < 7 && !isCalm) {
      this.rocked = 0;
      sounds?.creak(0.6);
    }
    // Twice, and slowly enough for anybody's eyes.
    const isOn = !((this.rocked > 0.35 && this.rocked < 0.9) || (this.rocked > 1.6 && this.rocked < 2.1));
    if (isOn !== this.wasOn) this.onContact?.(isOn);
    this.wasOn = isOn;
  }
  draw(troupe: Troupe): void {
    const rock = this.rocked < 0 ? 0 : Math.sin(this.rocked * 1.6 * Math.PI * 2) * 0.07 * Math.exp(-this.rocked * 0.7);
    const { side } = this.toy;
    troupe.addContact(side * 1.72, this.end, 0.7);
    troupe.add("ladder", posed(matrix, side * 1.68, FLOOR, this.end, { turn: (side * Math.PI) / 2, tilt: 0.24, lean: rock }));
  }
}

const REACH_OF_STACK = 10.2;
const STACKED = 5;
/** One lies on the rail, the bumper finds it, and it finds the others. */
export class ParcelChain implements Happening {
  readonly end: number;
  private readonly toy: Toy;
  private readonly start: number;
  private readonly side: number;
  private readonly falls: Fall[];
  private phase: "waiting" | "crossing" | "lying" | "flying" | "wobbling" | "falling" = "waiting";
  private since = 0;
  private readonly from = new THREE.Vector3();
  constructor(toy: Toy) {
    this.toy = toy;
    this.side = -toy.side;
    this.start = toy.home;
    this.end = toy.home - REACH_OF_STACK;
    toy.orders = { goal: null, pace: "stroll", as: "stand", look: null };
    toy.prop = "parcel";
    const random = new Random(toy.home);
    this.falls = Array.from({ length: STACKED }, (_, i) => ({
      from: new THREE.Vector3(this.side * 1.98, FLOOR + PARCEL.half + i * PARCEL.height, this.end),
      // Away from whoever is coming, and along the wall.
      velocity: new THREE.Vector3(this.side * random.range(-0.55, 0.1), 0.5 + i * 0.12, -(0.35 + i * 0.75)),
      turn: Math.sin(i * 5) * 0.22,
      tumbles: [-(i > 2 ? 2 : i > 0 ? 1 : 0), 0],
      half: PARCEL.half,
      size: 1,
    }));
  }
  update({ dt, wagonZ, speed, isCalm, sounds, puff }: Now): void {
    const { toy, start, side } = this;
    this.since += dt;
    const ahead = wagonZ - start;
    const go = (phase: typeof this.phase) => {
      this.phase = phase;
      this.since = 0;
    };
    switch (this.phase) {
      case "waiting":
        if (isCalm || ahead > 29 || !mayCross(ahead, speed)) return;
        toy.orders = { goal: { x: side * LANES.wall, y: 0, z: start }, pace: "run", as: "stand", look: null };
        return go("crossing");
      case "crossing":
        if (Math.sign(toy.x) !== side && Math.abs(toy.x) > 0.1) return;
        toy.prop = null;
        sounds?.impact(0.2, 1.6, "box", 0);
        toy.orders!.look = { x: 0, y: 0.3, z: start };
        return go("lying");
      case "lying":
        if (ahead > BUMPER + 0.3) return;
        toy.orders!.look = { x: side * 2, y: 0.8, z: this.end };
        this.from.set(0, 0.42, start);
        sounds?.impact(0.4, 3, "box", 0);
        puff(0, 0.4, start - 0.2);
        return go("flying");
      case "flying":
        if (this.since < FLIGHT) return;
        sounds?.impact(0.3, 2.4, "box", side * 0.5);
        return go("wobbling");
      case "wobbling":
        if (this.since < WOBBLE) return;
        sounds?.impact(0.5, 3, "box", side * 0.5);
        toy.orders!.goal = { x: side * LANES.wall, y: 0, z: this.end + 1.6 };
        return go("falling");
      case "falling":
        if (this.since - dt < 0.55 && this.since >= 0.55) {
          puff(side * 1.8, 0.2, this.end - 0.9);
          puff(side * 2, 0.2, this.end - 1.8);
          sounds?.impact(0.4, 2.6, "box", side * 0.5);
        }
    }
  }
  draw(troupe: Troupe): void {
    const { side, end, phase, since } = this;
    const at = { x: side * 1.98, y: FLOOR + 2.4 * PARCEL.height, z: end + 0.5 };
    if (phase === "lying") troupe.add("parcel", posed(matrix, 0, 0.21, this.start, { turn: 0.3 }));
    else if (phase === "flying") {
      const part = since / FLIGHT;
      posed(matrix, at.x * part, this.from.y + (at.y - this.from.y) * part + Math.sin(part * Math.PI) * 0.9, this.start + (at.z - this.start) * part, { tilt: -part * 7, turn: part * 3 });
      troupe.add("parcel", fromMiddle(matrix, PARCEL.half));
    } else if (phase === "wobbling" || phase === "falling") {
      const time = phase === "wobbling" ? since : since + WOBBLE;
      troupe.add("parcel", fromMiddle(fallen({ from: position.set(at.x, at.y, at.z).clone(), velocity: BACK.set(-side * 0.5, 0.8, 0.9), turn: 3, tumbles: [1, 1], half: PARCEL.half, size: 1 }, time, matrix), PARCEL.half));
    }
    troupe.addContact(side * 1.98, end, 0.95);
    // All of it leans one way, and then the other, and then it goes.
    const lean = phase === "wobbling" ? Math.sin((since / WOBBLE) * Math.PI * 1.5) * 0.07 : 0;
    for (const [i, fall] of this.falls.entries()) {
      if (phase === "falling") fallen(fall, since, matrix);
      else posed(matrix, fall.from.x, fall.from.y, fall.from.z - lean * (fall.from.y + i * 0.3), { turn: fall.turn, tilt: -lean });
      troupe.add("parcel", fromMiddle(matrix, PARCEL.half));
    }
  }
}
const FLIGHT = 0.62;
const WOBBLE = 0.4;
const BACK = new THREE.Vector3();

const GAP = 0.38;
/** Metres a second. A wagon that isn't in a hurry can watch the whole of it. */
const TOPPLING = 8.5;
const TOPPLE_SECONDS = 0.2;
const ROW_COLORS = ["#d2452f", "#efb52f", "#4a82bd", "#57995a", "#f3e2bf", "#e27a34"].map((color) => new THREE.Color(color));
/** A long row beside the line, round the bend and into the next hall. The last one falls on a switch. */
export class DominoChain implements Happening {
  readonly end: number;
  private readonly start: number;
  private readonly side: number;
  private readonly count: number;
  private readonly onSwitch: () => void;
  private since = -1;
  private heard = 0;
  private isOn = false;
  constructor(side: number, start: number, metres: number, onSwitch: () => void) {
    this.side = side;
    this.start = start;
    this.count = Math.floor(metres / GAP);
    this.end = start - this.count * GAP;
    this.onSwitch = onSwitch;
  }
  private x(i: number): number {
    return this.side * (1.38 + Math.sin(i * 0.22) * 0.13);
  }
  update({ dt, wagonZ, speed, isCalm, sounds }: Now): void {
    if (this.since < 0) {
      if (wagonZ - this.start > 5.2 || speed < 1 || isCalm) return;
      this.since = 0;
      sounds?.impact(0.12, 2, "wood", this.side * 0.4);
      return;
    }
    this.since += dt;
    const reached = Math.min(this.count, Math.floor((this.since * TOPPLING) / GAP));
    if (reached > this.heard + 2) {
      this.heard = reached;
      sounds?.impact(0.06, 1.7, "wood", this.side * 0.4);
    }
    if (this.isOn || this.since < (this.count * GAP) / TOPPLING + TOPPLE_SECONDS) return;
    this.isOn = true;
    this.onSwitch();
    sounds?.impact(0.3, 3, "box", this.side * 0.4);
  }
  draw(troupe: Troupe): void {
    for (let i = 0; i < this.count; i++) {
      const part = this.since < 0 ? 0 : clamp((this.since - (i * GAP) / TOPPLING) / TOPPLE_SECONDS, 0, 1);
      // They stop on the back of the next one.
      const angle = part * part * (i === this.count - 1 ? 1.1 : 1.02);
      const turn = Math.atan2(this.x(i) - this.x(i + 1), GAP);
      troupe.add("domino", posed(matrix, this.x(i), FLOOR, this.start - i * GAP, { tilt: -angle, turn, size: 1.12 }), ROW_COLORS[i % ROW_COLORS.length]);
    }
    const pressed = this.isOn ? 0.09 : 0;
    const z = this.end - 0.28;
    troupe.addContact(this.x(this.count), z, 0.7);
    troupe.add("switch", posed(matrix, this.x(this.count), FLOOR - pressed * 0.3, z, { tilt: -pressed * 2 }));
  }
}

const SPILT = 16;
/** Somebody has been chewing it for a while. */
export class RatString implements Happening {
  readonly end: number;
  private readonly rat: Toy;
  private readonly what: "marble" | "lemon";
  private readonly slope: (z: number) => number;
  private readonly loose: { x: number; to: number; z: number; speed: number; wait: number; color: THREE.Color; size: number }[];
  private since = -1;
  constructor(rat: Toy, what: "marble" | "lemon", slope: (z: number) => number) {
    this.rat = rat;
    this.what = what;
    this.slope = slope;
    this.end = rat.home - 0.62;
    rat.orders = { goal: null, pace: "run", as: "gnaw", look: { x: rat.side * 1.95, y: 0.4, z: this.end } };
    const random = new Random(rat.home);
    this.loose = Array.from({ length: SPILT }, (_, i) => ({ x: random.range(1.6, 1.85), to: random.chance(0.7) ? random.range(GUTTER + 0.05, 1.4) : random.range(1.5, 2.2), z: random.range(-0.2, 0.2), speed: random.range(2.2, 7), wait: i * 0.045, color: random.pick(ROW_COLORS), size: random.range(0.6, 1) }));
  }
  update({ dt, wagonZ, isCalm, sounds, puff }: Now): void {
    const { rat } = this;
    if (this.since >= 0) {
      this.since += dt;
      // Frozen for a moment, and then not there.
      if (this.since > 0.75 && !rat.orders!.goal) rat.orders!.goal = { x: rat.side * rat.behindDoor, y: 0, z: rat.z - 1.8 };
      if (this.since > 3) rat.isGone = true;
      return;
    }
    if (wagonZ - this.end > 9.5 || isCalm) return;
    this.since = 0;
    rat.cheerIn = 0;
    rat.orders!.as = "stand";
    puff(rat.side * 1.7, 0.5, this.end);
    if (this.what === "marble") sounds?.rattle(SPILT, 1.6, "glass");
    else sounds?.rattle(SPILT, 1.2, "felt");
    sounds?.squeak(1.5);
  }
  draw(troupe: Troupe): void {
    const { since, end, rat } = this;
    const x = rat.side * 1.98;
    troupe.addContact(x, end, 1.6);
    if (since < 0) {
      troupe.add("parcel", posed(matrix, x, FLOOR, end, { turn: 0.24, size: 1.75 }));
      return;
    }
    // Its side comes down, and it can't be a parcel any more.
    const open = smoothstep(0, 0.25, since);
    troupe.add("bigParcel", posed(matrix, x + rat.side * 0.1, FLOOR, end, { turn: 0.24 + (rat.side * Math.PI) / 2, tilt: -open * 0.5, size: 1.05 }));
    for (const { x: from, to, z, speed, wait, color, size } of this.loose) {
      const time = since - wait;
      if (time < 0) continue;
      const out = from + (to - from) * smoothstep(0, 0.9, time);
      const friction = 0.75 - clamp(this.slope(end) * 3, 0, 0.45);
      const rolled = (speed * (1 - Math.exp(-friction * time))) / friction;
      const radius = 0.18 * size;
      const drop = Math.max(0, 0.45 - 4.9 * time * time);
      posed(matrix, rat.side * out, FLOOR + radius + drop, end + z - rolled, { tilt: -rolled / radius, turn: size * 5, size: this.what === "marble" ? size : size * 3 });
      troupe.add(this.what, fromMiddle(matrix, this.what === "marble" ? 0.18 : 0.035), this.what === "marble" ? color : undefined);
    }
  }
}

const SHEETS = 12;
const SETTLE_SECONDS = 2.4;
/** The wind takes the top of the heap. It was in order. */
export class PaperChain implements Happening {
  private readonly toy: Toy;
  private readonly sheets: { out: number; along: number; up: number; phase: number; wait: number }[];
  private since = -1;
  private readonly from = { x: 0, z: 0 };
  constructor(toy: Toy) {
    this.toy = toy;
    toy.prop = "paper";
    const random = new Random(toy.home);
    this.sheets = Array.from({ length: SHEETS }, (_, i) => ({ out: random.range(1.1, 2.4), along: -random.range(0.8, 5.2), up: random.range(0.5, 1.5), phase: random.range(0, 6), wait: i * 0.06 }));
  }
  get end(): number {
    return Math.min(this.toy.z, this.from.z || Infinity);
  }
  update({ dt, wagonZ, speed, isCalm, sounds }: Now): void {
    const { toy } = this;
    if (this.since >= 0) {
      this.since += dt;
      return;
    }
    if (wagonZ - toy.z > 6.6 || speed < 2 || isCalm) return;
    this.since = 0;
    Object.assign(this.from, { x: toy.x, z: toy.z });
    toy.begin([work("catch", 1.6, "track"), work("dismay", 3, "track"), work("stand", 600, "track")]);
    sounds?.rattle(3, 0.5, "felt");
  }
  draw(troupe: Troupe): void {
    const { since, toy } = this;
    for (const { out, along, up, phase, wait } of this.sheets) {
      const time = since - wait;
      if (since < 0 || time < 0) continue;
      const part = Math.min(1, time / SETTLE_SECONDS);
      const share = 1 - (1 - part) ** 2;
      const air = 1 - part;
      const x = this.from.x + (toy.side * out - this.from.x) * share + Math.sin(time * 3 + phase) * 0.22 * air;
      const height = 1 * air * air + Math.sin(Math.min(1, part * 1.6) * Math.PI) * up * (part < 0.625 ? 1 : 0);
      posed(matrix, toy.side * Math.max(GUTTER, Math.abs(x)), 0.1 + height, this.from.z + along * share, { tilt: -Math.PI / 2 + Math.sin(time * 4 + phase) * 0.9 * air, turn: phase + time * 0.9 * air, lean: Math.cos(time * 3.4 + phase) * 0.7 * air });
      troupe.add("sheet", matrix);
    }
  }
}

