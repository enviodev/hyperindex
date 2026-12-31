// One finger on the glass, and everything that it can come down on: whatever it does is one thing.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GameAudio } from "../src/engine/audio.ts";
import { DraggedView, Finger } from "../src/engine/finger.ts";
import type { Input } from "../src/engine/input.ts";
import { Flick, throwOf } from "../src/play/flick.ts";
import { type Grip, Hands, type Readable } from "../src/play/hands.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 60;
const degrees = Math.PI / 180;
const SCREENS = [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }];
const STARTS = ["toy", "duck", "tag", "handle", "nothing"] as const;
type Start = (typeof STARTS)[number];
const DIRECTIONS = Array.from({ length: 24 }, (_, i) => i * 15);
/** Heights of the picture a second, and seconds on the glass. */
const SPEEDS = [0, 0.05, 0.2, 0.6, 1.5, 4];
const DURATIONS = [0.05, 0.12, 0.22, 0.35, 0.8];

beforeEach(() => {
  paperOnly();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => vi.unstubAllGlobals());

interface Stroke {
  start: Start;
  /** 0 is to the right, 90 up. */
  direction: number;
  speed: number;
  seconds: number;
  size: { width: number; height: number };
}
/** A finger as a ride has it: `Rolling` asks `Finger`, and then the hands get what is left. */
class Glass {
  readonly did: string[] = [];
  readonly thrown: THREE.Vector3[] = [];
  /** Radians that the head has gone, picture by picture. */
  readonly turned: number[] = [];
  private readonly hands: Hands;
  private readonly finger = new Finger();
  private readonly view = new DraggedView();
  private readonly half: { x: number; y: number };
  private readonly input;

  private readonly size: Stroke["size"];

  constructor(size: Stroke["size"], start: Start, { canFlick = true } = {}) {
    this.size = size;
    const camera = new THREE.PerspectiveCamera(size.width < size.height ? 78 : 62, size.width / size.height, 0.03, 900);
    camera.position.set(0, 1.72, 0.55);
    camera.updateMatrixWorld();
    const up = Math.tan((camera.fov / 2) * degrees);
    this.half = { x: Math.atan(up * camera.aspect), y: Math.atan(up) };
    this.input = { finger: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, size, held: new Set<string>(), pressed: false, byTouch: true, wasInterrupted: false, isOnThing: false, justPressed(action: string) { return action === "press" && this.pressed; } };
    const scene = new THREE.Scene();
    this.hands = new Hands({ scene, camera, input: this.input as unknown as Input, audio: new Proxy({}, { get: () => () => {} }) as GameAudio });
    const object = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24));
    object.position.set(0, 1.72, -2.45);
    scene.add(object);
    scene.updateMatrixWorld(true);
    const did = (what: string) => () => void this.did.push(what);
    const usual = { id: start, on: scene, object, radius: 0.17, enabled: true } as const;
    const grips: Partial<Record<Start, Grip>> = {
      toy: { ...usual, verb: "carry", mass: 0.3, sockets: [], falls: true, owner: "nobody", onDrop: did("tap"), ...(canFlick && { onFlick: (velocity: THREE.Vector3) => (this.did.push("flick"), this.thrown.push(velocity)) }) },
      duck: { ...usual, verb: "press", owner: "nobody", isLookedAt: true, onPress: did("tap") },
      handle: { ...usual, verb: "pull", path: (t) => new THREE.Vector3(0, 1.72 - t * 0.2, -2.45), springsBack: true, onDone: () => {} },
    };
    if (grips[start]) this.hands.add(grips[start]);
    const tag: Readable = { id: "tag", at: object.position, radius: 0.2 };
    if (start === "tag") this.hands.readables = () => [tag];
  }
  private picture(): void {
    const { hands, input, finger, size } = this;
    hands.choose();
    finger.isFor = hands.fingerIsFor;
    finger.update(DT, input.finger, !(hands.held || hands.claimed) && input.held.has("press"), size);
    const { left } = this.view.update(DT, finger.does === "slides" && !hands.leaningTo ? input.finger : null, this.half);
    this.turned.push(left);
    if (finger.does === "slides" || finger.does === "stays") this.did.push(finger.does === "slides" ? "turn" : "hold");
    const before = hands.leaningTo;
    hands.update(DT);
    if (hands.held) this.did.push("handle");
    if (hands.leaningTo && !before) this.did.push("tap");
    input.pressed = false;
  }
  /** `staysDown`: the next one is there before the game has seen this one leave. */
  stroke({ direction, speed, seconds }: Omit<Stroke, "start" | "size">, { staysDown = false } = {}): this {
    const { input, size } = this;
    Object.assign(input.finger, { x: 0, y: 0 });
    input.held.add("press");
    input.pressed = true;
    this.picture();
    for (let time = DT; time <= seconds + 1e-6; time += DT) {
      input.finger.x = Math.min(1, Math.max(-1, (Math.cos(direction * degrees) * speed * time * 2 * size.height) / size.width));
      input.finger.y = Math.min(1, Math.max(-1, Math.sin(direction * degrees) * speed * time * 2));
      this.picture();
    }
    if (staysDown) return this;
    input.held.delete("press");
    for (let i = 0; i < 3; i++) this.picture();
    return this;
  }
  /** Everything that it was, once each. One that has only just left its place when it is lifted turns the head by nothing. */
  get meanings(): string[] {
    const { finger, size } = this.input;
    const pixels = Math.hypot(finger.x * size.width, finger.y * size.height) / 2;
    return this.did.length > 0 ? [...new Set(this.did)] : pixels > 10 ? ["turn"] : [];
  }
}
const strokes: Stroke[] = SCREENS.flatMap((size) => STARTS.flatMap((start) => DIRECTIONS.flatMap((direction) => SPEEDS.flatMap((speed) => DURATIONS.map((seconds) => ({ size, start, direction, speed, seconds }))))));
const told = ({ start, direction, speed, seconds, size }: Stroke, what: string) => `${start}, ${direction} degrees, ${speed} heights a second for ${seconds} s on ${size.width}x${size.height}: ${what}`;

test("every finger means exactly one thing, and one that slides within 35 degrees of level never throws", () => {
  const counts: Partial<Record<string, number>> = {};
  const wrong = strokes.flatMap((stroke) => {
    const { meanings } = new Glass(stroke.size, stroke.start).stroke(stroke);
    // Where there is nothing a tap does nothing.
    const isOne = meanings.length === 1 || (meanings.length === 0 && stroke.start === "nothing");
    for (const meaning of meanings) counts[meaning] = (counts[meaning] ?? 0) + 1;
    const isLevel = Math.abs(Math.sin(stroke.direction * degrees)) < Math.sin(35 * degrees);
    return [...(isOne ? [] : [told(stroke, meanings.join(" and ") || "nothing")]), ...(isLevel && meanings.includes("flick") ? [told(stroke, "it throws")] : [])];
  });
  const met = Object.fromEntries(Object.entries(counts).map(([meaning, times]) => [meaning, times! > 100]));
  expect({ enough: strokes.length >= 5000, wrong: wrong.slice(0, 20), met }).toEqual({ enough: true, wrong: [], met: { tap: true, flick: true, turn: true, hold: true, handle: true } });
});

test("a slide that begins on a toy turns the head as one beside it does, but for its first 24 pixels, and without a jump", () => {
  const wrong = strokes.filter(({ start }) => start === "toy").flatMap((stroke) => {
    const now = new Glass(stroke.size, "toy").stroke(stroke);
    if (now.meanings[0] !== "turn") return [];
    const before = new Glass(stroke.size, "toy", { canFlick: false }).stroke(stroke);
    const sum = (all: readonly number[]) => all.reduce((one, other) => one + other, 0);
    const across = (stroke.size.width < stroke.size.height ? Math.atan(Math.tan(39 * degrees) * (stroke.size.width / stroke.size.height)) : Math.atan(Math.tan(31 * degrees) * (stroke.size.width / stroke.size.height)));
    // One picture more: the finger is only free in the one after that in which it is plain, and may have got far by then.
    const least = ((24 + stroke.speed * stroke.size.height * DT * 2) / (stroke.size.width / 2)) * across * 1.8 * 1.3;
    const missing = Math.abs(sum(before.turned) - sum(now.turned));
    const first = Math.abs(now.turned[now.did.indexOf("turn")] ?? 0) / degrees;
    return [...(missing > least + 1e-6 ? [told(stroke, `${(missing / degrees).toFixed(1)} degrees are missing`)] : []), ...(first > 0.5 ? [told(stroke, `it jumps by ${first.toFixed(1)}`)] : [])];
  });
  expect(wrong.slice(0, 20)).toEqual([]);
});

test("the quicker the flick the further it goes, to where the finger went, and never faster than anybody throws", () => {
  const thrown = (direction: number, speed: number) => new Glass(SCREENS[1]!, "toy").stroke({ direction, speed, seconds: 0.22 }).thrown[0]!;
  const [slow, quick, wild, right, left] = [thrown(90, 0.6), thrown(90, 1.5), thrown(90, 9), thrown(65, 1.5), thrown(115, 1.5)];
  const rounded = ({ x, y, z }: THREE.Vector3) => [x, y, z].map((value) => Math.round(value * 10) / 10 + 0);
  expect({ slow: rounded(slow), quick: rounded(quick), wild: wild.length() <= 9 + 1e-9 && wild.length() > 8, right: right.x > 0.8, isMirrored: Math.abs(right.x + left.x) < 0.05 })
    .toEqual({ slow: [0, 2.1, -3], quick: [0, 2.8, -4.1], wild: true, right: true, isMirrored: true });
});

test("a flick is quick and goes up, and whatever it rested before is no part of its speed", () => {
  const after = (path: (time: number) => { x: number; y: number }, seconds = 0.3) => {
    const flick = new Flick({ x: 0, y: 0 }, 844);
    for (let time = DT; time < seconds; time += DT) {
      const now = flick.follow(DT, path(time));
      if (now !== "open") return now;
    }
    return "open";
  };
  const swipe = after((time) => ({ x: 0, y: Math.max(0, time - 0.1) * 844 * 1.5 }));
  expect({ tooSlow: after((time) => ({ x: 0, y: 80 * time })), down: after((time) => ({ x: 0, y: -600 * time })), level: after((time) => ({ x: 600 * time, y: 300 * time })), waits: after((time) => ({ x: 0, y: 60 * time }), 0.2), afterARest: typeof swipe === "object" && Math.round(swipe.speed * 10) / 10, forward: throwOf({ speed: 4, slant: 0 }).forward })
    .toEqual({ tooSlow: "no", down: "no", level: "no", waits: "open", afterARest: 1.5, forward: 8.4 });
});

test("a finger that comes down in the picture in which the last one left is a new one", () => {
  const glass = new Glass(SCREENS[1]!, "toy");
  glass.stroke({ direction: 90, speed: 1.5, seconds: 0.22 }, { staysDown: true });
  glass.did.length = 0;
  glass.stroke({ direction: 0, speed: 1.5, seconds: 0.35 });
  expect({ meanings: glass.meanings, isTurned: glass.turned.some((left) => left !== 0) }).toEqual({ meanings: ["turn"], isTurned: true });
});
