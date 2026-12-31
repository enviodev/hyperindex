import * as THREE from "three";
import { vi } from "vitest";
import type { Grip, Task } from "../../src/play/hands.ts";
import { type Ending, loadEnding } from "../../src/ride/endings.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Caller, Line } from "../../src/story/script.ts";
import { Talk } from "../../src/story/talk.ts";

/** Metres down the line to the end of it. */
export const END = -20;
const DT = 1 / 60;
/** Seconds that a voice takes for so much. */
export const secondsOf = ([, text]: Line): number => 0.6 + text.length * 0.05;

export interface AtTheEnd {
  ending: Ending;
  ride: Ride;
  /** Seconds since the wagon stood. */
  readonly second: number;
  readonly said: { second: number; text: string; stoppedAt: number | null }[];
  readonly helps: Caller | null;
  readonly talk: Talk;
  readonly loudness: number;
  run(seconds: number, each?: () => void): Promise<void>;
}
const nothing: unknown = new Proxy(() => nothing, { get: (_, name) => (name === Symbol.toPrimitive ? () => 1 : name === "then" ? undefined : nothing), set: () => true });

/** The last stop of a ride with nothing else of the ride, and hands that do at once what they are asked. Needs `paperOnly`, and timers that aren't the real ones. */
export async function standAt(end: string | Ending, { isCalm = false, isHeard = true }: { isCalm?: boolean; isHeard?: boolean } = {}): Promise<AtTheEnd> {
  document.querySelector = (() => ({ append() {}, childElementCount: 0 })) as never;
  vi.stubGlobal("matchMedia", () => ({ matches: isCalm }));
  const ending = typeof end === "string" ? await loadEnding(end, { found: [] }) : end;
  const said: AtTheEnd["said"] = [];
  let second = 0;
  const data: { helps: Caller | null } = { helps: null };
  const talk = new Talk({
    say: async (line: Line) => {
      const one: AtTheEnd["said"][number] = { second, text: line[1], stoppedAt: null };
      said.push(one);
      return { seconds: isHeard ? secondsOf(line) : 0, stop: () => void (one.stoppedAt ??= second) };
    },
  } as never);
  const gain = { value: 0 };
  const node = { connect: (to: unknown) => to, disconnect() {}, start() {}, stop() {}, gain };
  const context = { sampleRate: 8000, state: "running", get currentTime() { return second; }, createBuffer: () => ({ copyToChannel() {} }) };
  const audio = new Proxy({ context, elsewhere: {}, areVoicesHeard: isHeard } as object, { get: (known, name) => (name in known ? Reflect.get(known, name) : () => {}) });
  for (const name of ["AudioBufferSourceNode", "BiquadFilterNode", "GainNode", "StereoPannerNode"]) vi.stubGlobal(name, class { constructor() { return node; } });
  const hands = {
    held: null, breathing: [] as Grip[], add() {}, remove() {}, stir() {}, showPlace() {}, isOnItsWay: () => false,
    help: (task: Task) => {
      if (task.do !== "carry" || task.grip.verb !== "carry" || !task.grip.enabled) return;
      task.to.on.attach(task.grip.object);
      task.grip.object.position.copy(task.to.at);
      task.grip.onDrop(task.to, new THREE.Vector3());
    },
  };
  const ride = {
    scene: new THREE.Scene(), tunnel: { endZ: END, halls: [] }, z: END + ending.stopShort, arrived: true, remaining: ending.stopShort, hallIndex: 0,
    hands, spots: [], borrowedLights: [new THREE.PointLight(), new THREE.PointLight()], glanceAt: null, onLever: null, slip: { print() {}, takeOff() {} }, sounds: { willNearDarkHall() {}, nearDarkHall() {} }, cart: nothing,
    services: { talk, audio, gfx: { reducedMotion: isCalm }, save: { data, write() {} } },
  } as unknown as Ride;
  ending.start(ride);
  ride.scene.updateMatrixWorld();
  return {
    ending, ride, said, talk,
    get second() { return second; },
    get helps() { return data.helps; },
    get loudness() { return gain.value; },
    async run(seconds, each) {
      for (let left = Math.round(seconds / DT); left > 0; left--) {
        second += DT;
        vi.advanceTimersByTime(DT * 1000);
        for (let turn = 0; turn < 8; turn++) await Promise.resolve();
        talk.update(DT);
        ending.update(ride, DT);
        for (let turn = 0; turn < 8; turn++) await Promise.resolve();
        each?.();
      }
    },
  };
}

/** The driver's eye there, looking straight on as an upright and as a wide picture do. */
export function eyeAt({ ride }: AtTheEnd, [width, height]: readonly [number, number]): THREE.PerspectiveCamera {
  const isUpright = width < height;
  const eye = new THREE.PerspectiveCamera(isUpright ? 78 : 62, width / height, 0.03, 100);
  eye.position.set(0, 1.72, ride.z + 0.55);
  eye.rotation.x = -0.09;
  eye.updateMatrixWorld();
  return eye;
}
export const SCREENS = { computer: [1280, 720], phone: [390, 844], "phone on its side": [844, 390] } as const;
/** Pixels: the box round something in the picture, and whether all of it is in there. */
export function onScreen(eye: THREE.PerspectiveCamera, thing: THREE.Object3D, [width, height]: readonly [number, number]): { wide: number; high: number; isInside: boolean } {
  thing.updateWorldMatrix(true, true);
  const { min, max } = new THREE.Box3().setFromObject(thing);
  const corners = [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z).project(eye))));
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  const span = (all: number[]) => Math.max(...all) - Math.min(...all);
  return { wide: (span(xs) * width) / 2, high: (span(ys) * height) / 2, isInside: [...xs, ...ys].every((at) => Math.abs(at) < 1) };
}
