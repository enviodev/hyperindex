import * as THREE from "three";
import type { Quality } from "../../engine/gfx.ts";
import type { PartId } from "../../world/toys.ts";
import { loadPart } from "../../world/toys.ts";
import type { Piece } from "../../world/tunnel.ts";
import type { Flight } from "./burst.ts";
import { type Box, FRAMES, type Job, NUMBERS, type Placed, type Recording, type Shape, STEPS, type Thrown, type Toppling, UNITS } from "./tumble-job.ts";

// Thrown pieces that knock into each other, instead of each going its own way through all others. It is worked
// out beforehand, in a worker, and then only read, so that time can stand still or go back as it does without.
// Whenever anything about it is not as it should be, there is no recording, and everything goes the way that
// `burst.ts` says.

/** Off until it has been seen on a real phone. `?collide` in the address turns it on, for whoever wants to look. */
const COLLIDES = false;
export const isSwitchedOn = (): boolean => COLLIDES || new URLSearchParams(globalThis.location?.search ?? "").has("collide");
/** How many pieces a machine is asked for: none on a slow one. */
export const mostPieces = (quality: Quality, usesTouch: boolean): number => ({ low: 0, medium: 250, high: usesTouch ? 250 : 450 })[quality];

/** Seconds of the pieces that are worked out: until the cloth has come down over them. */
const SECONDS = 3.5;
/** Metres ahead of the driver, and behind. Whatever is further off isn't seen well enough. */
const NEAR = { ahead: 20, behind: 2 };
/** Walls further off than this don't push anything that is in the recording. */
const PUSHES = { ahead: 26, behind: 6 };
/** Of a wall, until it lies still. */
const TOPPLES_FOR = 1.3;
/** The wagon mustn't have moved by more than this since they were asked for. */
const STANDS_STILL = 0.05;

/** What rolls. */
const BALLS: ReadonlySet<Piece> = new Set<Piece>(["marble", "woolBall", "paperBall"]);
/** What lies on the floor and is high enough for others to come to lie against it. */
const LIES_THERE: ReadonlySet<Piece> = new Set<Piece>(["track"]);
/** Longer than this, in metres, and a thing is more than one box. */
const LONG = 1;
const SLICES = 6;
/** Milliseconds in a row that the page may spend on asking. The rest waits for the next frame, for the hall is moving. */
const AT_ONCE = 3;
let goesOnSince = 0;
const letItDraw = async (): Promise<void> => {
  if (performance.now() - goesOnSince < AT_ONCE) return;
  await new Promise((done) => setTimeout(done, 8));
  goesOnSince = performance.now();
};

const drawn = (triangles: THREE.BufferGeometry): THREE.Vector3[] => {
  const position = triangles.getAttribute("position");
  const count = triangles.index?.count ?? position.count;
  return Array.from({ length: count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, triangles.index?.getX(i) ?? i));
};
/** A box, or for something long a few in a row, so that a lamp has a cord and an arch can be gone through. */
export function shapeOf(piece: Piece, geometry: THREE.BufferGeometry): Shape {
  const all = new THREE.Box3().setFromBufferAttribute(geometry.getAttribute("position") as THREE.BufferAttribute);
  const size = all.getSize(new THREE.Vector3());
  if (BALLS.has(piece)) return { ball: (size.x + size.y + size.z) / 6, middle: all.getCenter(size).toArray() };
  const axis = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
  const slices = size[axis] > LONG ? SLICES : 1;
  const corners = slices > 1 ? drawn(geometry) : [];
  const boxes = Array.from({ length: slices }, (_, i): THREE.Box3 => {
    if (slices === 1) return all;
    const [from, to] = [i, i + 1].map((edge) => all.min[axis] + (size[axis] * edge) / slices) as [number, number];
    const box = new THREE.Box3();
    for (let first = 0; first < corners.length; first += 3) {
      for (let edge = 0; edge < 3; edge++) {
        const [one, other] = [corners[first + edge]!, corners[first + ((edge + 1) % 3)]!];
        const along = other[axis] - one[axis];
        // Where the edge goes in, and where it goes out again.
        const [enters, leaves] = along === 0 ? [0, 1] : [(from - one[axis]) / along, (to - one[axis]) / along].sort((a, b) => a - b) as [number, number];
        if (along === 0 && (one[axis] < from || one[axis] > to)) continue;
        if (Math.max(0, enters) > Math.min(1, leaves)) continue;
        for (const share of [Math.max(0, enters), Math.min(1, leaves)]) box.expandByPoint(new THREE.Vector3().lerpVectors(one, other, share));
      }
    }
    return box;
  });
  return { boxes: boxes.filter((box) => !box.isEmpty()).map((box): Box => ({ middle: box.getCenter(new THREE.Vector3()).toArray(), half: box.getSize(new THREE.Vector3()).multiplyScalar(0.5).toArray() })) };
}

/** A piece, and the way that it goes without any of this. `flight` is null for what stays where it is. */
export interface Going {
  key: number;
  piece: Piece;
  matrix: THREE.Matrix4;
  flight: Flight | null;
}
/** What the worker is asked. `keys` says which piece each of the thrown is. Null: nothing near enough is thrown. */
export async function jobFor(going: readonly Going[], blowAt: number, middle: number, eye: THREE.Vector3, floor: number, most: number): Promise<{ job: Job; keys: number[] } | null> {
  const [at, turn, size, placed] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Matrix4()];
  const ahead = (matrix: THREE.Matrix4) => eye.z - matrix.elements[14]!;
  const isWithin = ({ matrix }: Going, reach: typeof NEAR) => ahead(matrix) < reach.ahead && ahead(matrix) > -reach.behind;
  const wanted = going.filter((one) => (one.flight?.thrown ? isWithin(one, NEAR) : isWithin(one, PUSHES) && (one.flight?.topples || (!one.flight && LIES_THERE.has(one.piece)))));
  const shapes = new Map<Piece, Shape>();
  // Things, tags and dates aren't made of parts, and keep the way they have.
  for (const piece of new Set(wanted.map(({ piece }) => piece))) {
    const part = await loadPart(piece as PartId).catch(() => null);
    if (part) shapes.set(piece, shapeOf(piece, part.parts[0]!.geometry));
    await letItDraw();
  }
  const place = (matrix: THREE.Matrix4, shape: Shape): Placed => {
    matrix.decompose(at, turn, size);
    return { shape, size: size.toArray(), at: [at.x, at.y, at.z - middle], turn: turn.toArray() as [number, number, number, number] };
  };
  const keys: number[] = [];
  const job: { thrown: Thrown[]; toppling: Toppling[]; standing: Placed[] } = { thrown: [], toppling: [], standing: [] };
  for (const { key, piece, matrix, flight } of wanted.toSorted((one, other) => Math.abs(ahead(one.matrix)) - Math.abs(ahead(other.matrix)))) {
    const shape = shapes.get(piece);
    if (!shape) continue;
    if (!flight) {
      job.standing.push(place(matrix, shape));
      continue;
    }
    flight.place(0, placed);
    const starts = { ...place(placed, shape), leaves: flight.leaves - blowAt };
    if (flight.thrown) {
      if (keys.length >= most) continue;
      keys.push(key);
      job.thrown.push({ ...starts, speed: flight.thrown.speed.toArray(), spin: flight.thrown.spin.toArray() });
      continue;
    }
    const way = new Float32Array((TOPPLES_FOR * STEPS + 1) * NUMBERS);
    for (let step = 0; step * NUMBERS < way.length; step++) {
      flight.place(step / STEPS, placed);
      placed.decompose(at, turn, size);
      way.set([at.x, at.y, at.z - middle, turn.x, turn.y, turn.z, turn.w], step * NUMBERS);
    }
    job.toppling.push({ ...starts, way });
    await letItDraw();
  }
  return keys.length > 0 ? { job: { seconds: SECONDS, floor, eye: [eye.x, eye.y, eye.z - middle], ...job }, keys } : null;
}

/** Where every piece of a recording is, at any second of it, forwards or back. */
export class Tumbled {
  private readonly recording: Recording;
  /** Which one it is in the recording, and how large. */
  private readonly pieces: ReadonlyMap<number, { index: number; size: THREE.Vector3 }>;
  private readonly middle: number;
  private readonly at = new THREE.Vector3();
  private readonly then = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly turnThen = new THREE.Quaternion();

  constructor(recording: Recording, keys: readonly number[], thrown: readonly Thrown[], middle: number) {
    [this.recording, this.middle] = [recording, middle];
    const spoilt = new Set(recording.spoilt);
    this.pieces = new Map(keys.flatMap((key, index) => (spoilt.has(index) ? [] : [[key, { index, size: new THREE.Vector3(...thrown[index]!.size) }] as const])));
  }
  get count(): number {
    return this.pieces.size;
  }
  /** `t` is the seconds since the blow. False: this one goes the way it would have gone anyway. */
  place(key: number, t: number, into: THREE.Matrix4): boolean {
    const piece = this.pieces.get(key);
    if (!piece || t < 0) return false;
    const last = this.recording.frames - 1;
    const now = Math.min(t * FRAMES, last);
    const frame = Math.min(Math.floor(now), last - 1);
    this.read(piece.index, frame, this.at, this.turn);
    this.read(piece.index, frame + 1, this.then, this.turnThen);
    into.compose(this.at.lerp(this.then, now - frame), this.turn.slerp(this.turnThen, now - frame), piece.size);
    return true;
  }
  private read(index: number, frame: number, at: THREE.Vector3, turn: THREE.Quaternion): void {
    const { places, frames } = this.recording;
    const from = (index * frames + frame) * NUMBERS;
    at.fromArray(places, from).divideScalar(UNITS.metre).z += this.middle;
    turn.fromArray(places, from + 3).normalize();
  }
}

/** Asks for a recording, and has it or hasn't. Nothing here ever fails out loud. */
export class Tumble {
  private readonly worker: Worker;
  private readonly most: number;
  private isWarm = false;
  private isAsked = false;
  private made: { job: Job; keys: number[] } | null = null;
  private middle = 0;
  private result: Tumbled | null = null;

  /** Fetches the engine and warms it up. Null: this machine can't, or shouldn't. */
  static start(most: number): Tumble | null {
    if (most <= 0 || typeof Worker !== "function") return null;
    try {
      return new Tumble(new Worker(new URL("./tumble-worker.ts", import.meta.url), { type: "module" }), most);
    } catch {
      return null;
    }
  }
  constructor(worker: Worker, most: number) {
    [this.worker, this.most] = [worker, most];
    worker.onmessage = ({ data }: MessageEvent<"ready" | Recording>) => {
      if (data !== "ready") return this.keep(data);
      this.isWarm = true;
      this.hand();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      this.dispose();
    };
  }

  /** As soon as it is known how everything would go. Only the first time counts. `middle` is where the wagon is. */
  ask(going: () => readonly Going[], blowAt: number, middle: number, eye: THREE.Vector3, floor: number): void {
    if (this.isAsked) return;
    [this.isAsked, this.middle] = [true, middle];
    jobFor(going(), blowAt, middle, eye, floor, this.most).then((made) => {
      this.made = made;
      if (made) this.hand();
      else this.dispose();
    }, () => this.dispose());
  }
  private hand(): void {
    if (this.isWarm && this.made) this.worker.postMessage(this.made.job);
  }
  private keep(recording: Recording): void {
    const { job, keys } = this.made!;
    this.result = new Tumbled(recording, keys, job.thrown, this.middle);
    this.dispose();
  }
  /** What there is by now, for a wagon that still stands where it stood. */
  by(wagonZ: number): Tumbled | null {
    return Math.abs(wagonZ - this.middle) <= STANDS_STILL ? this.result : null;
  }
  /** What has been worked out stays. */
  dispose(): void {
    this.worker.terminate();
  }
}
