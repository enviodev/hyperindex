import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GameAudio } from "../src/engine/audio.ts";
import type { Voices } from "../src/engine/voices.ts";
import { Input } from "../src/engine/input.ts";
import { approach } from "../src/engine/math.ts";
import { catches, type Grip, Hands, type Socket } from "../src/play/hands.ts";
import { type Act, helpFor, type Job, Quests, type Stage, type Step } from "../src/play/quest.ts";
import { jobs as daoJobs } from "../src/play/jobs/dao.ts";
import { jobs as defiJobs } from "../src/play/jobs/defi.ts";
import { jobs as genesisJobs } from "../src/play/jobs/genesis.ts";
import { jobs as haltJobs } from "../src/play/jobs/halt.ts";
import { jobs as headJobs } from "../src/play/jobs/head.ts";
import { jobs as jpegsJobs } from "../src/play/jobs/jpegs.ts";
import { jobs as kittiesJobs } from "../src/play/jobs/kitties.ts";
import { jobs as lettersJobs } from "../src/play/jobs/letters.ts";
import { jobs as mergeJobs } from "../src/play/jobs/merge.ts";
import { jobs as pegJobs } from "../src/play/jobs/peg.ts";
import { jobs as weekendJobs } from "../src/play/jobs/weekend.ts";
import { LastLight, Spot } from "../src/ride/spot.ts";
import type { Ride } from "../src/ride/ride.ts";
import { FIRST_TIMES } from "../src/story/job-lines.ts";
import type { Line } from "../src/story/script.ts";
import { Talk } from "../src/story/talk.ts";
import { line } from "../src/world/line.ts";
import { paperOnly } from "./paper-only.ts";
import { CRUISE } from "../src/world/pace.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: () => Promise.resolve(new THREE.Group()) }));

const DT = 1 / 30;
const SIZE = { width: 1280, height: 720 };

let windowEvents: EventTarget;
beforeEach(() => {
  windowEvents = new EventTarget();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("addEventListener", windowEvents.addEventListener.bind(windowEvents));
});
afterEach(() => {
  vi.unstubAllGlobals();
  line.off();
});

/** A stage with nothing drawn and nothing heard: real hands, a real pointer, and a wagon that goes where it is told. */
class Bench {
  readonly scene = new THREE.Scene();
  readonly cart = new THREE.Group();
  readonly eye = new THREE.PerspectiveCamera(62, SIZE.width / SIZE.height, 0.03, 900);
  readonly camera = this.eye.clone();
  readonly canvas = Object.assign(new EventTarget(), { clientWidth: SIZE.width, clientHeight: SIZE.height, setPointerCapture: () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, ...SIZE }) });
  readonly input = new Input(this.canvas as unknown as HTMLCanvasElement);
  readonly hands: Hands;
  readonly said: Line[] = [];
  readonly printed: string[] = [];
  readonly stage: Stage;
  z = 0;
  speed = 0;
  time = 0;

  constructor() {
    this.scene.add(this.cart);
    const silent = new Proxy({}, { get: () => () => {} }) as GameAudio;
    this.hands = new Hands({ scene: this.scene, camera: this.camera, input: this.input, audio: silent });
    const talk = { busy: false, forgetWhatGivesWay: () => {}, say: (lines: Line[]) => (this.said.push(...lines), Promise.resolve()) };
    this.stage = { hands: this.hands, talk: talk as unknown as Talk, brakes: new Map(), slip: { print: ({ what }, ticks) => this.printed.push(`${what} ${ticks.join(" ")}`), award: ({ found }, isHerOwn) => this.printed.push(`${isHerOwn ? "player" : "duck"} found: ${found}`), tick: (index) => this.printed.push(`ticked ${index + 1}`), takeOff: (isProud) => this.printed.push(isProud ? "proud" : "gone") } };
    this.look();
  }
  look(): void {
    this.cart.position.z = this.z;
    this.eye.position.set(0, 1.72, this.z + 0.55);
    const { x, y } = this.eye.rotation;
    this.eye.rotation.set(approach(x, this.input.aim.y * 0.2 - 0.09, 5, DT), approach(y, -this.input.aim.x * 0.42, 5, DT), 0, "YXZ");
    this.eye.updateMatrixWorld();
    line.seeThrough(this.eye, this.camera);
    this.scene.updateMatrixWorld(true);
  }
  step(act?: Act): void {
    this.time += DT;
    if (act) this.input.perform(act, DT, this.hands);
    this.hands.choose();
    this.z -= this.speed * DT;
    this.look();
    this.hands.update(DT);
    this.input.endFrame();
  }
  pointAt(place: THREE.Vector3): void {
    const { x, y } = line.toWorld(place).project(this.camera);
    Object.assign(this.input.aim, { x, y });
    Object.assign(this.input.finger, { x, y });
  }
  box(x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial());
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    return mesh;
  }
  socket(x: number, y: number, z: number, on: THREE.Object3D = this.scene): Socket {
    return { id: `socket ${x}`, on, at: new THREE.Vector3(x, y, z), accepts: () => true };
  }
  carried(object: THREE.Object3D, sockets: Socket[], extra: { elastic?: boolean; falls?: boolean } = {}) {
    const dropped: (string | null)[] = [];
    const grip: Grip = { id: "thing", on: this.scene, object, radius: 0.2, enabled: true, verb: "carry", mass: 1, sockets, onDrop: (socket) => dropped.push(socket?.id ?? null), ...extra };
    this.hands.add(grip);
    return { grip, dropped };
  }
}
const rounded = (value: THREE.Vector3) => value.toArray().map((number) => Math.round(number * 1000) / 1000);

test("a thing let go near a socket, or thrown through it, is caught, and any other isn't", () => {
  const sockets = [{ id: "near", at: new THREE.Vector3(0, 1, -3) }, { id: "far", at: new THREE.Vector3(0, 1, -5) }];
  const from = (z: number, forward: number, up: number) => catches(new THREE.Vector3(0, 1, z), new THREE.Vector3(0, up, -forward), sockets, 0.35);
  expect({ onIt: from(-3.2, 0, 0), short: from(-2.4, 0, 0), thrown: from(-3.9, 4, 1.3), over: from(-1, 9, 6) }).toEqual({ onIt: "near", short: null, thrown: "far", over: null });
});

test("help comes in steps, and never where none is wanted", () => {
  const steps = (act: Act["do"]) => [4, 6, 12, 17].map((idle) => helpFor(idle, act));
  expect({ carry: steps("carry"), wait: steps("wait"), choose: steps("choose") }).toEqual({ carry: ["nothing", "wiggle", "hint", "help"], wait: ["nothing", "nothing", "hint", "hint"], choose: ["nothing", "nothing", "hint", "hint"] });
});

test("on a wagon that rolls through a bend, what is held stays under the pointer and within reach", () => {
  line.lay([{ halls: 1 }, { halls: 3, turn: 60, climb: 3 }, { halls: 8 }]);
  const bench = new Bench();
  bench.z = -20;
  bench.speed = CRUISE;
  bench.look();
  const object = bench.box(0.6, 1.3, -23);
  bench.carried(object, []);
  bench.pointAt(object.position);
  bench.input.press("press");
  const strays: number[] = [];
  const away: number[] = [];
  for (let i = 0; i < 250; i++) {
    bench.input.aim.x = Math.sin(i / 15) * 0.4;
    bench.step();
    if (i < 15) continue;
    const world = line.toWorld(object.getWorldPosition(new THREE.Vector3()));
    away.push(world.distanceTo(bench.camera.position));
    const { x, y } = world.project(bench.camera);
    strays.push(Math.hypot(((x - bench.input.aim.x) * SIZE.width) / 2, ((y - bench.input.aim.y) * SIZE.height) / 2));
  }
  expect({ furthestPixels: Math.max(...strays) < 40, wasCarriedOff: bench.z < -44, reach: Math.min(...away) > 2 && Math.max(...away) < 4.5 }).toEqual({ furthestPixels: true, wasCarriedOff: true, reach: true });
});

test("a game that plays itself carries, pulls and presses with nothing but the pointer", () => {
  line.lay([{ halls: 1 }, { halls: 3, turn: 60 }, { halls: 8 }]);
  const bench = new Bench();
  bench.z = -30;
  bench.look();
  const done: string[] = [];
  const socket = bench.socket(0.7, 1.2, -3.2, bench.cart);
  const { grip: carried, dropped } = bench.carried(bench.box(-0.8, 1.1, -33.4), [socket]);
  const lever: Grip = { id: "lever", on: bench.cart, object: new THREE.Object3D(), radius: 0.1, enabled: true, verb: "pull", path: (t) => new THREE.Vector3(-0.5, 1.6 - t * 0.6, -3), springsBack: true, onDone: () => done.push("pulled") };
  const button: Grip = { id: "button", on: bench.scene, object: bench.box(0, 1.4, -33), radius: 0.1, enabled: true, verb: "press", onPress: () => done.push("pressed") };
  bench.hands.add(lever);
  bench.hands.add(button);
  const play = (act: Act, isDone: () => boolean) => {
    for (let i = 0; i < 300 && !isDone(); i++) bench.step(act);
  };
  play({ do: "carry", grip: carried, to: socket }, () => dropped.length > 0);
  play({ do: "pull", grip: lever }, () => done.includes("pulled"));
  play({ do: "press", grip: button }, () => done.includes("pressed"));
  expect({ dropped, done, aboard: carried.object.parent === bench.cart, at: rounded(carried.object.position) }).toEqual({ dropped: [socket.id], done: ["pulled", "pressed"], aboard: true, at: [0.7, 1.2, -3.2] });
});

test("a thing on elastic comes only so far, and goes back exactly where it was", () => {
  const bench = new Bench();
  const object = bench.box(1.5, 1.2, -3);
  const { dropped } = bench.carried(object, [], { elastic: true });
  bench.pointAt(object.position);
  bench.input.press("press");
  let furthest = 0;
  for (let i = 0; i < 40; i++) {
    bench.input.aim.x = 0.5 - i / 40;
    bench.step();
    furthest = Math.max(furthest, object.position.distanceTo(new THREE.Vector3(1.5, 1.2, -3)));
  }
  bench.input.release("press");
  for (let i = 0; i < 60; i++) bench.step();
  expect({ stretched: furthest > 0.5 && furthest < 1.1, dropped, at: rounded(object.position), turn: object.quaternion.toArray() }).toEqual({ stretched: true, dropped: [null], at: [1.5, 1.2, -3], turn: [0, 0, 0, 1] });
});

test("what is there for a job goes where it goes when it is only tapped, and into a place that snaps while it is still held", () => {
  const played = (snapsWithin: number | undefined, moves: boolean) => {
    const bench = new Bench();
    const object = bench.box(-0.8, 1.2, -3);
    const { grip, dropped } = bench.carried(object, [{ ...bench.socket(0.6, 1.2, -3), ...(snapsWithin !== undefined && { snapsWithin }) }]);
    bench.pointAt(object.position);
    bench.input.press("press");
    bench.step();
    for (let i = 0; i < (moves ? 40 : 3); i++) {
      if (moves) bench.pointAt(new THREE.Vector3(0.6, 1.2, -3));
      bench.step();
    }
    const isHeld = bench.hands.held === grip;
    bench.input.release("press");
    for (let i = 0; i < 30; i++) bench.step();
    return { isHeld, dropped };
  };
  expect({ tapped: played(undefined, false), dragged: played(undefined, true), snapped: played(0.06, true) }).toEqual({
    tapped: { isHeld: true, dropped: ["socket 0.6"] }, dragged: { isHeld: true, dropped: ["socket 0.6"] }, snapped: { isHeld: false, dropped: ["socket 0.6"] },
  });
});

test("a thumb on the place means that place, though what it carries hangs above it", () => {
  const dropped = (isThumb: boolean) => {
    const bench = new Bench();
    const object = bench.box(-0.8, 1.2, -3);
    const place = new THREE.Vector3(0.6, 1.2, -3);
    const { dropped } = bench.carried(object, [bench.socket(0.6, 1.2, -3)]);
    bench.pointAt(object.position);
    bench.input.press("press");
    for (let i = 0; i < 40; i++) {
      bench.step();
      bench.pointAt(place);
      bench.input.aim.y += 0.3;
      if (!isThumb) bench.input.finger.y += 0.3;
    }
    bench.input.release("press");
    for (let i = 0; i < 30; i++) bench.step();
    return dropped;
  };
  expect({ thumb: dropped(true), mouse: dropped(false) }).toEqual({ thumb: ["socket 0.6"], mouse: [null] });
});

test("two misses make every socket twice as wide, and what missed goes home", () => {
  const bench = new Bench();
  const object = bench.box(-1, 1.2, -3);
  const { dropped } = bench.carried(object, [bench.socket(1.2, 1.2, -3)]);
  const radii: number[] = [];
  for (let miss = 0; miss < 3; miss++) {
    bench.pointAt(object.position);
    bench.input.press("press");
    bench.step();
    for (let i = 0; i < 20; i++) {
      bench.pointAt(new THREE.Vector3(-0.2, 1.2, -3));
      bench.step();
    }
    bench.input.release("press");
    for (let i = 0; i < 30; i++) bench.step();
    radii.push(bench.hands.catchRadius);
  }
  expect({ radii, dropped, at: rounded(object.position) }).toEqual({ radii: [0.35, 0.7, 0.7], dropped: [null, null, null], at: [-1, 1.2, -3] });
});

test("switching to another window puts back what is held, and drops nothing", () => {
  const bench = new Bench();
  const object = bench.box(-1, 1.2, -3);
  const { dropped } = bench.carried(object, [bench.socket(1, 1.2, -3)]);
  bench.pointAt(object.position);
  bench.input.press("press");
  for (let i = 0; i < 20; i++) {
    bench.pointAt(new THREE.Vector3(1, 1.2, -3));
    bench.step();
  }
  windowEvents.dispatchEvent(new Event("blur"));
  for (let i = 0; i < 30; i++) bench.step();
  expect({ held: bench.hands.held, dropped, at: rounded(object.position) }).toEqual({ held: null, dropped: [], at: [-1, 1.2, -3] });
});

test("a finger picks what it is on, and carries it above itself", () => {
  const bench = new Bench();
  const object = bench.box(0, 1.2, -3);
  const { grip } = bench.carried(object, []);
  const { x, y } = line.toWorld(object.position.clone()).project(bench.camera);
  const touch = { pointerId: 1, isPrimary: true, button: 0, pointerType: "touch", clientX: ((x + 1) / 2) * SIZE.width, clientY: ((1 - y) / 2) * SIZE.height };
  bench.canvas.dispatchEvent(Object.assign(new Event("pointerdown"), touch));
  bench.step();
  const picked = bench.hands.held === grip;
  for (let i = 0; i < 40; i++) bench.step();
  const shown = line.toWorld(object.position.clone()).project(bench.camera);
  expect({ picked, above: shown.y - bench.input.finger.y > 0.15 }).toEqual({ picked: true, above: true });
});

/** A finger that comes down on a place, goes this many pixels to the side, and lets go. */
function finger(bench: Bench, place: THREE.Vector3, { pixels, seconds }: { pixels: number; seconds: number }, everyStep: () => void): void {
  const { x, y } = line.toWorld(place.clone()).project(bench.camera);
  const send = (type: string, aside: number) => bench.canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, isPrimary: true, button: 0, pointerType: "touch", clientX: ((x + 1) / 2) * SIZE.width + aside, clientY: ((1 - y) / 2) * SIZE.height }));
  const steps = Math.round(seconds / DT);
  send("pointerdown", 0);
  for (let i = 1; i <= steps; i++) {
    send("pointermove", (pixels * i) / steps);
    bench.step();
    everyStep();
  }
  send("pointerup", pixels);
  bench.step();
  everyStep();
}

test("a finger that only drags is the lamp's: it never grabs, leans in or slows the wagon, whatever it starts on", () => {
  const played = (gesture: { pixels: number; seconds: number }) => {
    const bench = new Bench();
    const toy = bench.box(1.2, 1.2, -3);
    const { grip } = bench.carried(toy, [], { elastic: true });
    grip.owner = "nobody";
    const note = { id: "note", at: new THREE.Vector3(-1.2, 1.4, -3), radius: 0.5 };
    bench.hands.readables = () => [note];
    const seen = { held: false, leant: false, slowed: false, moved: 0 };
    const look = () => {
      seen.held ||= bench.hands.held !== null;
      seen.leant ||= bench.hands.leaningTo !== null;
      seen.slowed ||= bench.hands.reaching;
      seen.moved = Math.max(seen.moved, toy.position.distanceTo(new THREE.Vector3(1.2, 1.2, -3)));
    };
    for (const place of [toy.position.clone(), note.at]) {
      finger(bench, place, gesture, look);
      for (let i = 0; i < 3 / DT; i++) {
        bench.step();
        look();
      }
    }
    const stays = bench.hands.leaningTo !== null;
    // The next tap sits back again, wherever it is.
    finger(bench, new THREE.Vector3(0, 2.4, -3), { pixels: 0, seconds: 0.1 }, look);
    return { ...seen, moved: seen.moved > 0.1, stays, over: [bench.hands.leaningTo, rounded(toy.position)] };
  };
  const over = [null, [1.2, 1.2, -3]];
  expect({ drag: played({ pixels: 200, seconds: 0.6 }), tap: played({ pixels: 3, seconds: 0.1 }) }).toEqual({
    drag: { held: false, leant: false, slowed: false, moved: false, stays: false, over },
    tap: { held: false, leant: true, slowed: true, moved: true, stays: true, over },
  });
});

test("the hidden pages of a book don't take the pointer from what is seen behind them", () => {
  const bench = new Bench();
  const [tin, book] = [bench.box(0, 1.3, -4), new THREE.Group()];
  const [cover, page] = [bench.box(-1.5, 1.3, -3), bench.box(0, 1.3, -3)];
  book.add(cover, page);
  bench.scene.add(book);
  bench.carried(tin, []).grip.id = "tin";
  bench.carried(book, []).grip.id = "book";
  const pointedAt = (isPageSeen: boolean) => {
    page.visible = isPageSeen;
    bench.look();
    bench.pointAt(tin.position);
    bench.step();
    return bench.hands.hovered?.id;
  };
  expect({ open: pointedAt(true), shut: pointedAt(false) }).toEqual({ open: "book", shut: "tin" });
});

test("only what is there for a job slows the wagon or can be had while there is work", () => {
  const reached = (owner: Grip["owner"], z: number, isWorking: boolean) => {
    const bench = new Bench();
    const object = bench.box(0.3, 1.3, z);
    const { grip } = bench.carried(object, []);
    if (owner) grip.owner = owner;
    bench.hands.isWorking = isWorking;
    bench.pointAt(object.position);
    bench.step();
    const { hovered } = bench.hands;
    bench.input.press("press");
    bench.step();
    return { hovered: hovered !== null, slows: bench.hands.reaching };
  };
  expect({
    job: reached(undefined, -8, true),
    wagon: reached("wagon", -2, true),
    farToy: reached("nobody", -8, false),
    nearToy: reached("nobody", -3, false),
    toyAtWork: reached("nobody", -3, true),
  }).toEqual({
    job: { hovered: true, slows: true },
    wagon: { hovered: true, slows: false },
    farToy: { hovered: false, slows: false },
    nearToy: { hovered: true, slows: false },
    toyAtWork: { hovered: false, slows: false },
  });
});

/** A lever like the ones on the wagon, whose ball goes up before it comes down. `goes` is how far, if something is in its way. */
function lever(bench: Bench, goes = 1, extra: { isLookedAt?: true } = {}) {
  let pulls = 0;
  const path = (t: number) => new THREE.Vector3(-0.67, 0.835, -0.46).add(new THREE.Vector3(0, 0.3, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), -0.42 + t * 1.25));
  const grip: Grip = { id: "lever", on: bench.cart, object: new THREE.Object3D(), radius: 0.09, enabled: true, owner: "wagon", verb: "pull", path, springsBack: true, most: () => goes, onDone: () => pulls++, ...extra };
  bench.hands.add(grip);
  bench.look();
  /** Holds it, moves the pointer this many pixels down, and gives how far it came. */
  return (pixels: number, seconds = 0.5, aside = 0) => {
    // The head turns after the pointer, so it takes a moment to be on it.
    for (let i = 0; i < 1 / DT; i++) {
      bench.pointAt(bench.hands.pointOf(grip));
      bench.step();
    }
    bench.pointAt(bench.hands.pointOf(grip));
    const { x, y } = bench.input.finger;
    bench.input.press("press");
    let furthest = 0;
    for (let i = 0; i <= (seconds + 1.5) / DT; i++) {
      if (i * DT >= seconds) bench.input.release("press");
      else {
        const share = Math.min(1, (i * DT) / (seconds * 0.6));
        Object.assign(bench.input.finger, { x: x + ((aside * 2) / SIZE.width) * share, y: y - ((pixels * 2) / SIZE.height) * share });
      }
      bench.step();
      furthest = Math.max(furthest, bench.hands.pulled(grip));
    }
    return { furthest: Number(furthest.toFixed(1)), pulls, endsAt: Number(bench.hands.pulled(grip).toFixed(2)) };
  };
}

test("a handle is pulled by a drag, by a tap, and by a press that isn't moved, and one that is stuck knocks and goes back", () => {
  const played = (pixels: number, seconds?: number, goes?: number) => lever(new Bench(), goes)(pixels, seconds);
  const done = { furthest: 1, pulls: 1, endsAt: 0 };
  const stuck = { furthest: 0.4, pulls: 0, endsAt: 0 };
  expect({ dragged: played(62), notFarEnough: played(30), tapped: played(0, 0.1), tappedInAHurry: played(9, 0.15), held: played(4, 2), stuckDragged: played(150, 0.5, 0.4), stuckTapped: played(0, 0.1, 0.4) }).toEqual({
    dragged: done, notFarEnough: { furthest: 0.4, pulls: 0, endsAt: 0 }, tapped: done, tappedInAHurry: done, held: done, stuckDragged: stuck, stuckTapped: stuck,
  });
});

test("a finger that lies on a handle which is better left alone only looks at it, one that slides over it turns the head, and a tap or a drag still pulls it", () => {
  const pulls = (byTouch: boolean, pixels: number, seconds: number, aside = 0) => {
    const bench = new Bench();
    bench.input.byTouch = byTouch;
    return lever(bench, 1, { isLookedAt: true })(pixels, seconds, aside).pulls;
  };
  expect({ lies: pulls(true, 0, 2), turnsTheHead: pulls(true, 0, 0.2, 120), taps: pulls(true, 0, 0.5), drags: pulls(true, 62, 2), restsWithAMouse: pulls(false, 0, 2) }).toEqual({ lies: 0, turnsTheHead: 0, taps: 1, drags: 1, restsWithAMouse: 1 });
});

/** Carry three things to three places, one after the other. */
function threeThings(bench: Bench): Job {
  const steps = [0, 1, 2].map((i): Step => {
    const socket = bench.socket(0.4 + i * 0.3, 1.2, -13 - 3);
    const { grip, dropped } = bench.carried(bench.box(-1 + i * 0.3, 1.1, -13 - 3), [socket]);
    return { id: `thing ${i}`, tick: String(i + 1), isDone: () => dropped.includes(socket.id), act: () => ({ do: "carry", grip, to: socket }) };
  });
  return { id: "three", claims: [0, 2], stopAt: -13, why: "They're in the way.", slip: { what: "Put them away." }, steps, ending: ["gm9", "The end."], load: () => Promise.resolve(), leave: () => {}, update: () => {}, dispose: () => {} };
}

test("somebody who does nothing is told, and then helped until it is done", () => {
  const bench = new Bench();
  bench.z = -13;
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [threeThings(bench)] });
  const log: string[] = [];
  let step = "";
  for (let i = 0; i < 60 / DT; i++) {
    bench.step();
    const saidBefore = bench.said.length;
    quests.update(DT);
    const now = quests.current?.step.id ?? "over";
    if (now !== step) log.push(`${Math.floor(bench.time)} ${(step = now)}`);
    for (const [, text] of bench.said.slice(saidBefore)) log.push(`${Math.floor(bench.time)} ${text}`);
  }
  expect({ printed: bench.printed, log, byHand: [...quests.byHand] }).toEqual({
    printed: ["Put them away. 1 2 3", "ticked 1", "ticked 2", "ticked 3", "proud"],
    log: ["0 thing 0", "0 They're in the way.", "0 Put them away.", "16 thing 1", "18 thing 2", "20 over", "20 The end."],
    byHand: [],
  });
});

test("what there is to do stirs for somebody who only looks, until it is done for them", () => {
  const bench = new Bench();
  bench.z = -13;
  const job = threeThings(bench), quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [job] });
  const { grip } = job.steps[0]!.act() as Act & { do: "carry" };
  let [still, longest, was] = [0, 0, grip.object.matrixWorld.clone()];
  while (quests.current?.step.id !== "thing 1" && bench.time < 60) {
    bench.step();
    quests.update(DT);
    still = grip.object.matrixWorld.equals(was) ? still + DT : 0;
    [longest, was] = [Math.max(longest, still), grip.object.matrixWorld.clone()];
  }
  expect({ isNeverStill: longest < 6 || longest, isDone: bench.time < 20 }).toEqual({ isNeverStill: true, isDone: true });
});

test("whoever takes hold and lets go, again and again, is helped after a minute", () => {
  const bench = new Bench();
  bench.z = -13;
  const job = threeThings(bench);
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [job] });
  const { grip, to } = job.steps[0]!.act() as Act & { do: "carry" };
  // They never bring it there by chance.
  to.accepts = () => bench.hands.isHelping;
  let took = 0;
  while (quests.current?.step.id !== "thing 1" && bench.time < 120) {
    const { touches } = bench.hands;
    bench.pointAt(grip.object.getWorldPosition(new THREE.Vector3()));
    if (bench.time % 3 < DT) bench.input.press("press");
    else if (bench.time % 3 < DT * 5 && bench.time % 3 >= DT * 4) bench.input.release("press");
    bench.step();
    quests.update(DT);
    took += bench.hands.touches - touches;
  }
  expect({ hasTried: took > 15, helpedAt: Math.round(bench.time / 5) * 5 }).toEqual({ hasTried: true, helpedAt: 60 });
});

test("somebody who does it themselves gets the credit, and no hints", () => {
  const bench = new Bench();
  bench.z = -13;
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [threeThings(bench)] });
  const finished: [string, boolean][] = [];
  quests.onFinished = ({ id }, byHand) => finished.push([id, byHand]);
  for (let i = 0; i < 20 / DT; i++) {
    bench.step(quests.current?.step.act() ?? { do: "wait" });
    quests.update(DT);
  }
  expect({ finished, said: bench.said, current: quests.current }).toEqual({ finished: [["three", true]], said: [["gm9", "They're in the way."], ["gm9", "Put them away."], ["gm9", "The end."]], current: null });
});

test("whoever is done before they were told how hears what it was for, and no more of how", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {}, childElementCount: 0 }), createElement: () => ({}) });
  const talk = new Talk({ say: async () => ({ seconds: 3, stop: () => {} }) } as unknown as Voices);
  const bench = new Bench();
  bench.z = -13;
  const job = threeThings(bench);
  // What came of it is there to be seen for a while.
  let seenUntil = Infinity;
  job.steps.push({ id: "seen", begin: () => (seenUntil = bench.time + 5), isDone: () => bench.time > seenUntil, act: () => ({ do: "wait" }) });
  const quests = new Quests({ stage: { ...bench.stage, talk }, wagon: bench, jobs: [job] });
  const heard: string[] = [];
  for (let i = 0; i < 20 / DT; i++) {
    bench.step(quests.current?.step.act() ?? { do: "wait" });
    quests.update(DT);
    talk.update(DT);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && talk.line[1] !== heard.at(-1)) heard.push(talk.line[1]);
  }
  vi.unstubAllGlobals();
  expect(heard).toEqual(["They're in the way.", "The end."]);
});

test("everybody claps before it is said what it was for, and whoever let the duck do it can see who that was", () => {
  const played = (isPlaying: boolean) => {
    const bench = new Bench();
    bench.z = -13;
    const log: string[] = [];
    const job: Job = { ...threeThings(bench), evidence: { number: 1, found: "There are three." }, applaud: () => log.push("claps") };
    const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [job] });
    let clapped = 0;
    let said = 0;
    for (; quests.current || bench.time === 0; ) {
      bench.step(isPlaying ? (quests.current?.step.act() ?? { do: "wait" }) : undefined);
      quests.update(DT);
      if (log.length && !clapped) clapped = bench.time;
      said = bench.time;
    }
    return { log, printed: bench.printed.slice(-2), said: bench.said.at(-1), apart: Math.round((said - clapped) * 10) / 10 };
  };
  const over = { log: ["claps"], said: ["gm9", "The end."], apart: 2.7 };
  expect({ own: played(true), duck: played(false) }).toEqual({ own: { ...over, printed: ["player found: There are three.", "gone"] }, duck: { ...over, printed: ["duck found: There are three.", "gone"] } });
});

test("the duck hops onto what she does for somebody, and back to exactly where she sat", () => {
  const bench = new Bench();
  bench.z = -13;
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [threeThings(bench)] });
  const duck = new THREE.Object3D();
  duck.position.set(0.1, 1.15, -0.9);
  bench.cart.add(duck);
  quests.helper = duck;
  let furthest = 0;
  for (let i = 0; i < 45 / DT; i++) {
    bench.step();
    quests.update(DT);
    furthest = Math.max(furthest, duck.position.distanceTo(new THREE.Vector3(0.1, 1.15, -0.9)));
  }
  expect({ wentThere: furthest > 1.5, seat: duck.position.toArray(), current: quests.current }).toEqual({ wentThere: true, seat: [0.1, 1.15, -0.9], current: null });
});

test("whoever leaves a job gets nothing for it, and everything stands as if it were done", () => {
  const bench = new Bench();
  bench.z = -13;
  const left: number[] = [];
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [{ ...threeThings(bench), leave: () => left.push(Math.round(bench.time)) }] });
  const isToDo = [quests.isToDo(-13)];
  while (bench.time < 10) {
    bench.step();
    quests.update(DT);
    if (bench.time > 1) quests.leave();
  }
  isToDo.push(quests.isToDo(-13));
  expect({ left, printed: bench.printed, said: bench.said.length, stopAt: quests.stopAt, isToDo }).toEqual({ left: [1], printed: ["Put them away. 1 2 3", "gone"], said: 2, stopAt: null, isToDo: [true, false] });
});

test("whoever goes back from a job has free hands, and finds it as it was", () => {
  const bench = new Bench();
  bench.z = -13;
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [threeThings(bench)] });
  const seen: object[] = [];
  for (const z of [-13, -5, -13]) {
    bench.z = z;
    for (let i = 0; i < 3 / DT; i++) {
      bench.step();
      quests.update(DT);
    }
    seen.push({ isWorking: bench.hands.isWorking, breathing: bench.hands.breathing.length, step: quests.current?.step.id });
  }
  const atWork = { isWorking: true, breathing: 1, step: "thing 0" };
  expect({ seen, printed: bench.printed }).toEqual({ seen: [atWork, { isWorking: false, breathing: 0, step: "thing 0" }, atWork], printed: ["Put them away. 1 2 3"] });
});

test("whoever only watches sees all of what comes of it, however late the slip was", () => {
  const bench = new Bench();
  bench.z = -13;
  const log: string[] = [];
  let shown = 0;
  let isDone = false;
  const button: Grip = { id: "button", on: bench.scene, object: bench.box(0, 1.2, -16), radius: 0.2, enabled: true, verb: "press", onPress: () => (isDone = true) };
  bench.hands.add(button);
  const job: Job = {
    ...threeThings(bench), leave: () => log.push("left"),
    steps: [{ id: "press", isDone: () => isDone, act: () => ({ do: "press", grip: button }) }, { id: "see", isDone: () => shown > 12, act: () => ({ do: "wait" }) }],
    update: (dt) => void (shown += isDone ? dt : 0),
  };
  const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [job] });
  quests.onFinished = () => log.push(`finished ${Math.round(bench.time)}`);
  while (bench.time < 80) {
    Object.assign(bench.stage.talk, { busy: bench.time < 17 });
    bench.step();
    quests.update(DT);
  }
  // 17 seconds of talk, 16 until somebody helps, and 12 to watch.
  expect(log).toEqual(["finished 45"]);
});

test("the first thing anybody ever carries is told how, and never again", () => {
  const data = { catchRadius: 0.35, byHand: [], heard: [] as string[] };
  const play = () => {
    const bench = new Bench();
    bench.z = -13;
    const quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [threeThings(bench)], remembers: { data, write: () => {} } });
    for (let i = 0; i < 20 / DT; i++) {
      bench.step(quests.current?.step.act());
      quests.update(DT);
    }
    return bench.said.filter((said) => said === FIRST_TIMES.carry).length;
  };
  expect({ first: play(), second: play(), heard: data.heard.filter((id) => id.startsWith("first-")) }).toEqual({ first: 1, second: 0, heard: ["first-carry"] });
});

test("the end of the line asks for its light, and then lights itself", () => {
  const ASKS: Line = ["gm9", "Hold the light on it."];
  const spot = new Spot(new THREE.Vector3(0, 2, -5));
  const asks = new LastLight([spot], ASKS);
  const log: string[] = [];
  const once = (what: string, seconds: number) => log.some((entry) => entry.startsWith(what)) || log.push(`${what} ${Math.round(seconds)}`);
  let time = 0;
  const ride = { services: { talk: { say: ([said]: Line[]) => (once(said![1], time), Promise.resolve()) } }, hands: { shineAt: () => once("lamp", time) } } as unknown as Ride;
  for (; time < 60; time += DT) {
    asks.update(ride, DT);
    if (asks.glint > 0) once("glint", time);
    if (spot.read) once("lit", time);
  }
  expect(log).toEqual(["glint 4", `${ASKS[1]} 9`, "lamp 24", "lit 30"]);
});

/** A real toy on its tray, and somebody in front of it: seconds until it is over, and what the last slip says. */
async function playedWith(make: () => Job, plays: "well" | "not at all" | "like a baby first" | "with GO") {
  paperOnly();
  vi.stubGlobal("addEventListener", () => {});
  const bench = new Bench();
  const audio = new Proxy({}, { get: () => () => {} });
  const lights = [new THREE.PointLight(), new THREE.PointLight()] as const;
  const job = make();
  const ride = {
    scene: bench.scene, hands: bench.hands, slip: bench.stage.slip, services: { audio, gfx: { reducedMotion: false }, talk: bench.stage.talk }, borrowedLights: lights, quests: {} as Quests,
    level: { blocks: Array.from({ length: 70 }, (_, number) => ({ number })) }, get isStanding() { return bench.speed === 0; }, get z() { return bench.z; },
    life: { cast: () => ({ at: new THREE.Vector3(), isThere: true, put: () => {}, go: () => {}, turnTo: () => {}, act: () => {}, hold: () => {}, hide: () => {} }) }, tunnel: { openings: [] },
  };
  bench.z = job.stopAt! + 6;
  bench.speed = 3;
  await job.load(ride as unknown as Ride);
  const quests = (ride.quests = new Quests({ stage: bench.stage, wagon: bench, jobs: [job] }));
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const { input } = bench;
  do {
    if (bench.z - bench.speed * DT < job.stopAt!) [bench.z, bench.speed] = [job.stopAt!, 0];
    const isMashing = plays === "like a baby first" && bench.time < 60;
    if (isMashing) {
      if (random() < 0.2) Object.assign(input.finger, Object.assign(input.aim, { x: random() * 2 - 1, y: random() * 2 - 1 }));
      if (random() < 0.12) input.held.has("press") ? input.release("press") : input.press("press");
    }
    if (plays === "with GO" && bench.printed.length > 0) quests.leave();
    bench.step(plays === "well" || (plays === "like a baby first" && !isMashing) ? (quests.current?.step.act() ?? { do: "wait" }) : undefined);
    quests.update(DT);
    // Whatever waits for a line to be said.
    await null;
  } while (quests.current && bench.time < 200);
  const evidence = bench.printed.filter((text) => /^(player|duck) found/.test(text));
  return { evidence, isSoon: bench.time < { well: 20, "not at all": 60, "like a baby first": 90, "with GO": 8 }[plays] };
}

test("each toy comes to its end, whether it is played well, not at all, like a baby first, or left", async () => {
  const seen: Record<string, unknown> = {};
  for (const [id, [make]] of Object.entries({ genesis: genesisJobs, dao: daoJobs, kitties: kittiesJobs, defi: defiJobs, jpegs: jpegsJobs, peg: pegJobs, merge: mergeJobs, halt: haltJobs, weekend: weekendJobs, letters: lettersJobs, head: headJobs })) {
    const [well, not, baby, left] = [await playedWith(make!, "well"), await playedWith(make!, "not at all"), await playedWith(make!, "like a baby first"), await playedWith(make!, "with GO")];
    seen[id] = { well, not, baby: baby.isSoon, left };
  }
  const ends = (found: string) => ({ well: { evidence: [`player found: ${found}`], isSoon: true }, not: { evidence: [`duck found: ${found}`], isSoon: true }, baby: true, left: { evidence: [], isSoon: true } });
  const quiet = { well: { evidence: [], isSoon: true }, not: { evidence: [], isSoon: true }, baby: true, left: { evidence: [], isSoon: true } };
  expect(seen).toEqual({
    genesis: ends("What goes in, stays in."), dao: ends("It paid three times for one."), kitties: ends("Whoever pays most goes first."),
    defi: ends("A shop with nobody in it."), jpegs: ends("Many copies, one label."), peg: quiet, merge: ends("They changed it. It never stopped."),
    halt: quiet, weekend: quiet, letters: ends("Seen by all, opened by one."), head: ends("It knows the whole notebook."),
  });
}, 120_000);

test("a handle that goes by itself after a tap neither glows nor can be had on the way", () => {
  const bench = new Bench();
  const object = bench.box(0, 1.2, -2);
  let done = 0;
  const grip: Grip = { id: "coin", on: bench.scene, object, radius: 0.2, enabled: true, verb: "pull", springsBack: true, path: (t) => new THREE.Vector3(t * 0.4, 1.2, -2), onMove: (t) => void (object.position.x = t * 0.4), onDone: () => done++ };
  bench.hands.add(grip);
  const glows = () => {
    bench.hands.breathing = [grip];
    Object.assign(bench.input.finger, { x: -0.9, y: 0.9 });
    bench.step();
    const [breath] = bench.hands["breaths"];
    return breath!["shells"].some(({ edge }) => edge.visible);
  };
  const before = glows();
  bench.pointAt(object.position);
  bench.input.press("press");
  bench.step();
  bench.input.release("press");
  bench.step();
  expect({ before, onTheWay: glows(), isOnItsWay: bench.hands.isOnItsWay(grip), done }).toEqual({ before: true, onTheWay: false, isOnItsWay: true, done: 0 });
});

test("a handle on a ring follows a pointer all the way round, and one that goes by itself needs only a tap", () => {
  const played = (gesture: "round" | "halfway" | "tap") => {
    const bench = new Bench();
    const done: number[] = [];
    const path = (t: number) => new THREE.Vector3(Math.sin(t * Math.PI * 2) * 0.3, 1.4 + Math.cos(t * Math.PI * 2) * 0.3, -3);
    const grip: Grip = { id: "crank", on: bench.scene, object: new THREE.Object3D(), radius: 0.12, enabled: true, verb: "pull", springsBack: false, isTrack: true, byItself: 1, path, onDone: () => done.push(1) };
    bench.hands.add(grip);
    bench.look();
    bench.pointAt(path(0));
    bench.input.press("press");
    bench.step();
    const goes = { round: 1, halfway: 0.5, tap: 0 }[gesture];
    for (let i = 0; i <= 60 * goes; i++) {
      bench.pointAt(path(i / 60));
      bench.step();
    }
    bench.input.release("press");
    const at = Math.round(bench.hands.pulled(grip) * 10) / 10;
    for (let i = 0; i < 90; i++) bench.step();
    return { at, done: done.length, ends: Math.round(bench.hands.pulled(grip) * 10) / 10 };
  };
  expect({ round: played("round"), halfway: played("halfway"), tap: played("tap") }).toEqual({
    round: { at: 1, done: 1, ends: 1 }, halfway: { at: 0.5, done: 0, ends: 0.5 }, tap: { at: 0, done: 1, ends: 1 },
  });
});
