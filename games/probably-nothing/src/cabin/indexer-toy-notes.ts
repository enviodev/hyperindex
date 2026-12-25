import * as THREE from "three";
import { clamp, Random } from "../engine/math.ts";
import { BUCKET, JAR, NOTE_RADIUS, RAMP, rampY } from "./indexer-toy-parts.ts";

/** Where a wooden note ends up. `refused` got as far as the jar, and somebody there had seen it before. */
export type Ending = "jar" | "bucket" | "refused";

/** Slower than the real thing: it is watched by somebody small. Metres and seconds. */
const GRAVITY = 2.6;
const ROLL = { from: 0.13, faster: 0.42 };
/** Metres a second, after a bump on the sieve. */
const BOUNCED = 0.16;
const TOSS_SECONDS = 0.34;
const RIM = JAR.base + JAR.foot + JAR.high;
const INSIDE = { radius: JAR.radius - NOTE_RADIUS - 0.002, floor: JAR.foot + 0.007 + NOTE_RADIUS };
const LANES = [0.004, -0.006, 0.012, -0.001] as const;
/** Before the hole, for the few that come out to show what there is. */
const WAITS_AT = [-0.098, -0.126, -0.153] as const;

interface Note {
  kind: number;
  ending: Ending;
  size: number;
  phase: "drop" | "roll" | "fall" | "toss" | "jar";
  /** Seconds in this phase. Below zero it hasn't begun. */
  age: number;
  /** Doesn't roll on past here. */
  stopsAt: number | null;
  speed: number;
  lane: number;
  at: THREE.Vector3;
  before: THREE.Vector3;
  from: THREE.Vector3;
  turn: number;
  face: number;
  /** Leans over with the plate that it falls through. */
  lean: number;
}

/** How high the middle of a shape is above the board it tumbles over. */
function clearance(kind: number, turn: number): number {
  if (kind === 0) return NOTE_RADIUS;
  const [corners, reach] = kind === 1 ? [4, NOTE_RADIUS * 1.2] : [5, NOTE_RADIUS * 1.3];
  const step = (Math.PI * 2) / corners;
  return reach * Math.cos((((turn % step) + step) % step) - step / 2);
}

/** Wooden notes on their way: out of the head, down the ramp, through the hole or past it. */
export class NoteFlow {
  onEnd: (ending: Ending, kind: number) => void = () => {};
  /** One that doesn't fit has come down on the sieve. */
  onBump: () => void = () => {};
  private notes: Note[] = [];
  private readonly meshes: THREE.InstancedMesh[];
  private readonly random = new Random("notes");
  private awake = 0;
  private readonly most: number;

  constructor(meshes: THREE.InstancedMesh[]) {
    this.meshes = meshes;
    this.most = meshes[0]!.instanceMatrix.count;
  }
  get inJar(): number {
    return this.notes.filter(({ phase }) => phase === "jar").length;
  }
  /** Nothing is on its way any more. */
  get isQuiet(): boolean {
    return this.notes.every(({ phase, stopsAt }) => phase === "jar" || stopsAt !== null);
  }

  emit(kind: number, ending: Ending, { size = 1, stopsAt = null as number | null, wait = 0 } = {}): void {
    if (this.notes.length >= this.most) return;
    const { x, y } = RAMP.mouth;
    const at = new THREE.Vector3(x + this.random.range(-0.02, 0.02), y, RAMP.z);
    this.notes.push({ kind, ending, size, phase: "drop", age: -wait, stopsAt, speed: ROLL.from, lane: LANES[this.random.int(0, LANES.length - 1)]!, at, before: at.clone(), from: at.clone(), turn: this.random.range(0, 6), face: this.random.range(-0.5, 0.5), lean: 0 });
  }
  /** One of each kind comes out, and waits before the hole. */
  show(kinds: number): void {
    for (let kind = 0; kind < kinds; kind++) this.emit(kind, "bucket", { size: 1.25, stopsAt: WAITS_AT[kind]!, wait: 0.12 + kind * 0.24 });
  }
  /** Those roll on, and the one that fits falls through. Returns how many of them do. */
  release(fits: number): number {
    const waiting = this.notes.filter(({ stopsAt }) => stopsAt !== null);
    for (const note of waiting) {
      Object.assign(note, { size: 1, stopsAt: null, speed: ROLL.from, ending: note.kind === fits ? "jar" : "bucket" });
    }
    return waiting.filter(({ kind }) => kind === fits).length;
  }
  /** Those go back in. */
  takeBack(): void {
    this.notes = this.notes.filter(({ stopsAt }) => stopsAt === null);
    this.draw();
  }
  /** Whatever is in the jar jumps for joy. */
  jump(): void {
    for (const note of this.notes) if (note.phase === "jar") note.before.y -= this.random.range(0.004, 0.011);
    this.awake = 1.5;
  }
  /** The jar is emptied into the bucket, one after another. Returns how long that takes. */
  empty(): number {
    const inJar = this.notes.filter(({ phase }) => phase === "jar").sort((a, b) => b.at.y - a.at.y);
    const apart = Math.min(0.03, 0.8 / Math.max(1, inJar.length));
    for (const [i, note] of inJar.entries()) this.toss(note, -i * apart);
    return inJar.length * apart + TOSS_SECONDS;
  }
  /** Everything as if it had come out already. */
  fill(kind: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.emit(kind, "jar");
      const note = this.notes.at(-1)!;
      const angle = i * 2.4;
      const reach = INSIDE.radius * 0.8 * Math.sqrt(((i * 7) % 10) / 10);
      note.at.set(JAR.x + Math.cos(angle) * reach, JAR.base + INSIDE.floor + i * 0.0016, JAR.z + Math.sin(angle) * reach);
      note.before.copy(note.at);
      note.phase = "jar";
    }
    this.awake = 1.5;
  }

  update(dt: number): void {
    const steps = Math.max(1, Math.ceil(dt * 60 - 1e-6));
    for (let i = 0; i < steps; i++) this.step(dt / steps);
    this.draw();
  }
  private step(dt: number): void {
    let isMoving = false;
    for (const note of this.notes) {
      if (note.phase === "jar") continue;
      isMoving = true;
      this.move(note, dt);
    }
    this.notes = this.notes.filter((note) => !(note.phase === "toss" && note.age >= TOSS_SECONDS));
    if (isMoving || this.awake > 0) this.settle(dt);
    this.awake -= dt;
  }
  private toss(note: Note, age = 0): void {
    note.phase = "toss";
    note.age = age;
    note.from.copy(note.at);
  }
  private move(note: Note, dt: number): void {
    const { at, kind } = note;
    note.age += dt;
    if (note.age < 0) return;
    if (note.phase === "drop") {
      const onRamp = rampY(at.x) - NOTE_RADIUS + clearance(kind, note.turn);
      at.y = note.from.y - (GRAVITY * note.age ** 2) / 2;
      at.z = RAMP.z - 0.012 + note.lane;
      if (at.y > onRamp) return;
      at.y = onRamp;
      note.phase = "roll";
    } else if (note.phase === "roll") {
      if (note.stopsAt !== null && at.x >= note.stopsAt) return;
      note.speed += ROLL.faster * dt;
      const along = note.speed * dt;
      const wasShortOfIt = at.x < RAMP.hole.x;
      at.x += note.stopsAt === null ? along : Math.min(along, note.stopsAt - at.x);
      note.turn -= along / NOTE_RADIUS;
      const over = clamp((at.x - RAMP.hole.x + RAMP.hole.half) / (RAMP.hole.half * 2), 0, 1);
      // Whoever doesn't fit comes down on the hole once, doesn't go through, and bounces off it.
      const hop = note.ending !== "bucket" ? 0 : Math.abs(Math.sin(over * Math.PI * 2)) * (over < 0.5 ? 0.007 : 0.019);
      at.y = rampY(at.x) - NOTE_RADIUS + clearance(kind, note.turn) + hop;
      if (note.ending === "bucket" && wasShortOfIt && at.x >= RAMP.hole.x) {
        note.speed = BOUNCED;
        this.onBump();
      }
      if (note.ending !== "bucket" && wasShortOfIt && at.x >= RAMP.hole.x) {
        note.phase = "fall";
        note.age = 0;
        note.from.copy(at);
      } else if (at.x >= RAMP.right) this.toss(note);
    } else if (note.phase === "fall") {
      at.y = note.from.y - 0.05 * note.age - (GRAVITY * note.age ** 2) / 2;
      at.x += (JAR.x - at.x) * Math.min(1, dt * 9);
      at.z += (JAR.z - at.z) * Math.min(1, dt * 4);
      if (at.y > note.from.y - NOTE_RADIUS * 3) {
        // It turns until it fits, as a hand would turn it.
        const corner = (Math.PI * 2) / (kind === 1 ? 4 : 5);
        note.turn += (Math.round(note.turn / corner) * corner - note.turn) * Math.min(1, dt * 22);
        note.lean += (-Math.PI / 4 - note.lean) * Math.min(1, dt * 22);
      } else note.turn -= dt * 7;
      if (at.y > RIM + (note.ending === "refused" ? NOTE_RADIUS * 2 : 0)) return;
      if (note.ending === "refused") {
        this.onEnd("refused", kind);
        return this.toss(note);
      }
      note.phase = "jar";
      const way = this.random.range(0, Math.PI * 2);
      note.before.copy(at).sub(new THREE.Vector3(Math.cos(way) * 0.0022, -0.008, Math.sin(way) * 0.0022));
      this.awake = 1.6;
      this.onEnd("jar", kind);
    } else {
      const t = Math.min(1, note.age / TOSS_SECONDS);
      const goal = BUCKET.base + BUCKET.high + 0.004;
      at.set(note.from.x + (BUCKET.x - note.from.x) * t, note.from.y + (goal - note.from.y) * t * t + Math.sin(t * Math.PI) * 0.035, note.from.z + (BUCKET.z - note.from.z) * t);
      note.turn -= dt * 9;
      if (t === 1) this.onEnd("bucket", kind);
    }
  }
  /** Small balls in a jar, whatever they look like. */
  private settle(dt: number): void {
    const inside = this.notes.filter(({ phase }) => phase === "jar");
    for (const { at, before } of inside) {
      const [x, y, z] = at.toArray();
      at.multiplyScalar(1.955).addScaledVector(before, -0.955);
      at.y -= GRAVITY * dt * dt;
      before.set(x, y, z);
    }
    const apart = new THREE.Vector3();
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < inside.length; i++) {
        for (let j = i + 1; j < inside.length; j++) {
          const [one, other] = [inside[i]!, inside[j]!];
          const reach = NOTE_RADIUS * (one.size + other.size);
          const distance = apart.subVectors(one.at, other.at).length();
          if (distance >= reach || distance === 0) continue;
          apart.multiplyScalar((reach - distance) / distance / 2);
          one.at.add(apart);
          other.at.sub(apart);
        }
        const { at } = inside[i]!;
        const [x, z] = [at.x - JAR.x, at.z - JAR.z];
        const out = Math.hypot(x, z);
        if (out > INSIDE.radius) {
          at.x = JAR.x + (x / out) * INSIDE.radius;
          at.z = JAR.z + (z / out) * INSIDE.radius;
        }
        at.y = Math.max(at.y, JAR.base + INSIDE.floor);
      }
    }
    for (const note of inside) note.turn -= (note.at.x - note.before.x) / NOTE_RADIUS;
  }
  private draw(): void {
    const counts = this.meshes.map(() => 0);
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const size = new THREE.Vector3();
    for (const note of this.notes) {
      if (note.age < 0 && note.phase === "drop") continue;
      matrix.compose(note.at, turn.setFromEuler(euler.set(note.lean, note.kind === 0 || note.lean !== 0 ? 0 : note.face, note.turn, "YXZ")), size.setScalar(note.size));
      this.meshes[note.kind]!.setMatrixAt(counts[note.kind]!++, matrix);
    }
    for (const [kind, mesh] of this.meshes.entries()) {
      mesh.count = counts[kind]!;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
