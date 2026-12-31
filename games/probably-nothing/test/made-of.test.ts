// Whatever is taken in the hand sounds like what it is made of: when it is taken, when it is put down, and when it falls.
import { globSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chapterById } from "../shared/chapters.ts";
import { IndexerToy } from "../src/cabin/indexer-toy.ts";
import { TodaysMachine } from "../src/cabin/todays-machine.ts";
import { GameAudio } from "../src/engine/audio.ts";
import { Input } from "../src/engine/input.ts";
import { MADE_OF, type MadeOf } from "../src/engine/toy-sounds.ts";
import { Booths } from "../src/envelope/booths.ts";
import { clicked, type HandAudio, landed, taken, tookHandle } from "../src/play/hand-sounds.ts";
import { type Grip, Hands, type Socket } from "../src/play/hands.ts";
import { type LittleHost, littleHall, loadLittleThing } from "../src/play/little-things.ts";
import { FLOOR_OF } from "../src/play/made-of.ts";
import { BeadMaze } from "../src/play/machines/bead-maze.ts";
import { CatBox } from "../src/play/machines/cat-box.ts";
import { DoormanDesk } from "../src/play/machines/doorman-desk.ts";
import { HelpfulRobot } from "../src/play/machines/helpful-robot.ts";
import { JackInTheBox } from "../src/play/machines/jack-in-the-box.ts";
import { KnobPuzzle } from "../src/play/machines/knob-puzzle.ts";
import { LampThatStaysOn } from "../src/play/machines/lamp-that-stays-on.ts";
import { LatchShed } from "../src/play/machines/latch-shed.ts";
import type { Machine, MachineSounds } from "../src/play/machines/machine.ts";
import { MarbleTower } from "../src/play/machines/marble-tower.ts";
import { NextBox } from "../src/play/machines/next-box.ts";
import { PictureStamp } from "../src/play/machines/picture-stamp.ts";
import { PullAlongDuck } from "../src/play/machines/pull-along-duck.ts";
import { RolyPoly } from "../src/play/machines/roly-poly.ts";
import { Scales } from "../src/play/machines/scales.ts";
import { ShapeSorter } from "../src/play/machines/shape-sorter.ts";
import { SoonClock } from "../src/play/machines/soon-clock.ts";
import { SumCheckers } from "../src/play/machines/sum-checkers.ts";
import { YamButton } from "../src/play/machines/yam-button.ts";
import { TODAY } from "../src/story/today-lines.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { hear, RATE, whyNothingIsHeard } from "./heard.ts";
import { paperOnly } from "./paper-only.ts";
import { howLoud } from "./shared/how-loud.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group(), loadModel: async () => ({ parts: [], size: new THREE.Vector3(1, 1, 1) }) }));
vi.mock("../src/cabin/indexer-toy-pictures.ts", async (original) => ({ ...(await original<object>()), drawChoice: () => document.createElement("canvas"), drawWords: () => document.createElement("canvas") }));

const DT = 1 / 60;
const SIZE = { width: 1280, height: 720 };
const MATERIALS = Object.keys(MADE_OF) as MadeOf[];
beforeEach(() => {
  paperOnly();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("addEventListener", () => {});
});
afterEach(() => vi.unstubAllGlobals());

// ---- Who says what it is made of ----

/** Files whose grips don't say yet what they are made of. Each goes from here with the line that says so. */
const NOT_YET = ["src/cabin/cabin.ts", "src/play/shelf.ts"];

/** Every object in the code with this verb, as it is written. A type has no id. */
function gripsIn(code: string, verb: Grip["verb"]): string[] {
  return [...code.matchAll(new RegExp(`verb: "${verb}"`, "g"))].flatMap(({ index }) => {
    let [from, depth] = [index, 0];
    while (from > 0 && depth < 1) depth += { "{": 1, "}": -1 }[code[--from]!] ?? 0;
    let to = index;
    while (to < code.length && depth > 0) depth += { "{": 1, "}": -1 }[code[to++]!] ?? 0;
    const grip = code.slice(from, to);
    return /\bid(:|,)/.test(grip) ? [grip] : [];
  });
}
test("everything that can be carried says what it is made of", () => {
  const grips = globSync("src/**/*.ts").flatMap((file) => gripsIn(readFileSync(file, "utf8"), "carry").map((grip) => ({ file, grip })));
  const silent = grips.filter(({ file, grip }) => !/\bmadeOf\b/.test(grip) && !NOT_YET.includes(file)).map(({ file, grip }) => `${file}: ${/id: ([^,]+),/.exec(grip)?.[1]}`);
  expect({ silent, areThereAny: grips.length >= 14 }).toEqual({ silent: [], areThereAny: true });
});

// ---- What the hands ask for ----

type Asked = [name: string, ...given: unknown[]];
/** Writes down whatever is asked for, also what hands have no business to ask for. */
function recorder(): { asked: Asked[]; audio: HandAudio & MachineSounds } {
  const asked: Asked[] = [];
  return { asked, audio: new Proxy({}, { get: (_, name) => (...given: unknown[]) => void asked.push([String(name), ...given]) }) as HandAudio & MachineSounds };
}
/** Real hands and a real pointer in front of one thing. */
class Bench {
  readonly asked: Asked[];
  readonly hands: Hands;
  readonly input = new Input(Object.assign(new EventTarget(), { clientWidth: SIZE.width, clientHeight: SIZE.height, setPointerCapture: () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, ...SIZE }) }) as unknown as HTMLCanvasElement);
  readonly scene = new THREE.Scene();
  readonly socket: Socket = { id: "place", on: this.scene, at: new THREE.Vector3(0.7, 1.2, -3), accepts: () => true };
  isDone = false;
  constructor() {
    const { asked, audio } = recorder();
    this.asked = asked;
    const camera = new THREE.PerspectiveCamera(62, SIZE.width / SIZE.height, 0.03, 900);
    camera.position.set(0, 1.72, 0.55);
    camera.updateMatrixWorld();
    this.hands = new Hands({ scene: this.scene, camera, input: this.input, audio });
  }
  thing(): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3));
    mesh.position.set(-0.6, 1.4, -3);
    this.scene.add(mesh);
    return mesh;
  }
  step(): void {
    this.scene.updateMatrixWorld(true);
    this.hands.choose();
    this.hands.update(DT);
    this.input.endFrame();
  }
  play(act: Parameters<Input["perform"]>[0]): Asked[] {
    if ("grip" in act) this.hands.add(act.grip);
    for (let i = 0; i < 600 && !this.isDone; i++) {
      this.input.perform(act, DT, this.hands);
      this.step();
    }
    return this.asked;
  }
}
function carried(madeOf: MadeOf, mass: number): Asked[] {
  const bench = new Bench();
  const grip: Grip = { id: "thing", verb: "carry", on: bench.scene, object: bench.thing(), radius: 0.2, enabled: true, mass, madeOf, sockets: [bench.socket], onDrop: (to) => void (bench.isDone ||= to !== null) };
  return bench.play({ do: "carry", grip, to: bench.socket });
}
/** Of what is asked for: what is struck, and after how many milliseconds. */
const struck = (asked: Asked[]) => asked.map(([name, madeOf, , , how]) => `${name} ${madeOf} ${Math.round(((how as { later?: number } | undefined)?.later ?? 0) * 1000)}`);

test("it is heard once when it is taken and once when it is put down, and a heavy thing comes a moment after the hand", () => {
  const heard = Object.fromEntries(MATERIALS.map((madeOf) => [madeOf, [0.2, 2].map((mass) => struck(carried(madeOf, mass)))]));
  expect(heard).toEqual(Object.fromEntries(MATERIALS.map((madeOf) => [madeOf, [
    [`hit ${madeOf} 0`, "hit felt 45", `hit ${madeOf} 0`, "hit box 12"],
    [`hit ${madeOf} 60`, "hit felt 0", `hit ${madeOf} 0`, "hit box 12"],
  ]])));
});

test("a handle knocks where it ends, a button gives, and what answers by itself is left to do so", () => {
  const pulled = new Bench();
  const lever: Grip = { id: "lever", verb: "pull", madeOf: "brass", on: pulled.scene, object: pulled.thing(), radius: 0.2, enabled: true, springsBack: true, path: (t) => new THREE.Vector3(-0.6, 1.4 - t * 0.6, -3), onDone: () => (pulled.isDone = true) };
  const pressed = ([undefined, "key", "quiet"] as const).map((clicks) => {
    const bench = new Bench();
    return bench.play({ do: "press", grip: { id: "button", verb: "press", ...(clicks && { clicks }), on: bench.scene, object: bench.thing(), radius: 0.2, enabled: true, onPress: () => (bench.isDone = true) } }).map(([name]) => name);
  });
  expect({ pulled: struck(pulled.play({ do: "pull", grip: lever })).filter((name) => !name.startsWith("ratchet")), pressed }).toEqual({ pulled: ["hit brass 0", "hit brass 0", "hit box 12"], pressed: [["pop"], ["key"], []] });
});

// ---- What the machines leave to the hands ----

const spare = () => new THREE.Group();
const QUESTION: Parameters<typeof TodaysMachine.load>[1] = { today: "2026-12-25", shape: "boxesInADay", about: "25 December 2016", ask: "How many?", choices: ["1", "2", "3", "4"].map((word) => ({ word, hint: "No." })), right: 1, number: 2, things: 2, truth: "2 in a day." };
/** In front of somebody for two seconds, by when all that can be taken is there. */
const heldUp = <Toy extends TodaysMachine | IndexerToy>(toy: Toy): Toy => {
  toy.isHeld = true;
  for (let i = 0; i < 60; i++) {
    toy.hold(new THREE.PerspectiveCamera(62, 1.5), 1 / 30);
    toy.update(1 / 30);
  }
  return toy;
};
const today = async (sounds: MachineSounds) => {
  const machine = await TodaysMachine.load(sounds, QUESTION, { tries: [], count: 1 }, { tried: () => {}, show: async () => TODAY.copied, keep: async () => TODAY.saved });
  return heldUp(machine);
};
const indexer = async (sounds: MachineSounds) => {
  const toy = await IndexerToy.load(sounds, chapterById("kitties")!, { build: () => new Promise<never>(() => {}), answered: () => {}, whyWrong: () => ["gm9", "No."] });
  return heldUp(toy);
};
const row = async (sounds: MachineSounds) => new NextBox(sounds, await NextBox.make());
const HANDLED: Record<string, (sounds: MachineSounds) => Promise<Machine>> = {
  "the ball": (sounds) => MarbleTower.load(sounds),
  "the coin": (sounds) => KnobPuzzle.load(sounds),
  "the battery": (sounds) => LampThatStaysOn.load(sounds),
  "the stamp": (sounds) => PictureStamp.load(sounds),
  "a button": (sounds) => Scales.load(sounds),
  "a block": (sounds) => ShapeSorter.load(sounds),
  "the hamster": (sounds) => SumCheckers.load(sounds, false),
  "the key": (sounds) => HelpfulRobot.load(sounds, false, { lamp: spare(), wheel: spare() }),
  "the envelope": (sounds) => Booths.load(sounds, { onChosen: () => {}, onAsked: () => {} }),
  "today's block": today,
  "a block of the question": indexer,
  "the desk's stamp": (sounds) => DoormanDesk.load(sounds, false),
  "the letter": (sounds) => BeadMaze.load(sounds),
  "the big coin": (sounds) => RolyPoly.load(sounds),
  "the lever": (sounds) => CatBox.load(sounds, false),
  "the crank": (sounds) => JackInTheBox.load(sounds, false),
  "the duck on a string": (sounds) => PullAlongDuck.load(sounds),
  "the row of boxes": row,
};
/** Every way in which it can come to where it goes, by hand. */
const waysTo = ({ grips }: Machine) => grips.flatMap((grip) => {
  if (grip.verb === "press") return [];
  return grip.verb === "pull" ? [{ where: "its end", comes: () => grip.onDone() }] : grip.sockets.map((socket) => ({ where: socket.id, comes: () => grip.onDrop(socket, new THREE.Vector3()) }));
});
test("what lands in its place or is pulled to its end is heard once: the machine adds no knock of its own", async () => {
  const twice: string[] = [];
  for (const [name, load] of Object.entries(HANDLED)) {
    const { asked, audio } = recorder();
    const machine = await load(audio);
    if ("open" in machine) (machine.open as (from: THREE.Vector3) => void)(new THREE.Vector3());
    const ways = waysTo(machine);
    if (ways.length === 0) twice.push(`${name}: there is nothing to take`);
    for (const { where, comes } of ways) {
      asked.length = 0;
      comes();
      twice.push(...asked.filter(([sound]) => sound === "impact" || sound === "clunk").map(([sound]) => `${name}: ${sound} at ${where}`));
    }
    machine.dispose();
  }
  expect(twice).toEqual([]);
}, 60_000);

const ANSWERS: Record<string, (sounds: MachineSounds) => Promise<Machine>> = {
  "the clock": (sounds) => SoonClock.load(sounds, false, { what: "A MINUTE", most: 3 }),
  "the yam button": (sounds) => YamButton.load(sounds, false),
  "a latch": (sounds) => LatchShed.load(sounds),
  "the lid": (sounds) => JackInTheBox.load(sounds, false),
  "the shutter": (sounds) => PullAlongDuck.load(sounds),
  "a box of the row": row,
  "a question": (sounds) => Booths.load(sounds, { onChosen: () => {}, onAsked: () => {} }),
};
test("whatever is quiet under the finger answers by itself within a tenth of a second", async () => {
  const mute: string[] = [];
  const quiet = (grips: readonly Grip[]) => grips.find((grip) => grip.verb === "press" && grip.clicks === "quiet") as Extract<Grip, { verb: "press" }> | undefined;
  for (const [name, load] of Object.entries(ANSWERS)) {
    const { asked, audio } = recorder();
    const machine = await load(audio);
    if (machine instanceof Booths) machine.offer([{ id: "bank", name: "BANK", offer: "SAFE", notebook: { written: "NO" } }] as unknown as Parameters<Booths["offer"]>[0], 1);
    if ("open" in machine) (machine.open as (from: THREE.Vector3) => void)(new THREE.Vector3());
    asked.length = 0;
    quiet(machine.grips)?.onPress();
    for (let time = 0; time < 0.1; time += DT) machine.update(DT);
    if (asked.length === 0) mute.push(name);
    machine.dispose();
  }
  for (const look of ["genesis", "kitties", "merge", "head"] as const) {
    const { asked, audio } = recorder();
    const grips: Grip[] = [];
    const ride = { scene: new THREE.Scene(), brakes: new Map(), fast: false, z: -littleHall(look)! * HALL_LENGTH, hands: { add: (grip: Grip) => grips.push(grip), remove: () => {} }, services: { audio, gfx: { reducedMotion: false } } };
    const thing = (await loadLittleThing(look, ride as unknown as LittleHost))!;
    for (let time = 0; time < 4; time += DT) thing.update(DT);
    asked.length = 0;
    quiet(grips)?.onPress();
    for (let time = 0; time < 0.1; time += DT) thing.update(DT);
    if (asked.length === 0) mute.push(`the little thing of ${look}`);
  }
  expect(mute).toEqual([]);
}, 60_000);

// ---- What it sounds like ----

/** Until `hit` is there, there is nothing to measure. */
const isMissing = whyNothingIsHeard !== null || !("hit" in GameAudio.prototype);
/** Pictures that each sound has for itself. */
const LENGTH = 36;
const FFT = 2 ** 15;
/** One channel of each, one after the other, dry, and with every chance exactly in the middle. */
async function rendered(plays: readonly ((audio: GameAudio & HandAudio) => void)[]): Promise<Float32Array[]> {
  const heard = await hear(GameAudio, (plays.length * LENGTH) / 30, (audio, at) => {
    for (const [i, play] of plays.entries()) {
      at((i * LENGTH - 0.5) / 30, () => {
        const { random } = Math;
        Math.random = () => 0.5;
        play(audio);
        Math.random = random;
      });
    }
  }, { isDry: true });
  const each = (LENGTH / 30) * RATE;
  return plays.map((_, i) => heard[0]!.subarray(i * each, (i + 1) * each));
}
/** The power in each hertz-wide step, up to half of RATE. */
function powersOf(samples: Float32Array): Float64Array {
  const [re, im] = [new Float64Array(FFT), new Float64Array(FFT)];
  re.set(samples.subarray(0, FFT));
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j]!, re[i]!];
  }
  for (let size = 2; size <= FFT; size <<= 1) {
    for (let i = 0; i < FFT; i += size) {
      for (let k = 0; k < size / 2; k++) {
        const [cos, sin] = [Math.cos((-2 * Math.PI * k) / size), Math.sin((-2 * Math.PI * k) / size)];
        const [one, other] = [i + k, i + k + size / 2];
        const [x, y] = [re[other]! * cos - im[other]! * sin, re[other]! * sin + im[other]! * cos];
        [re[other], im[other]] = [re[one]! - x, im[one]! - y];
        [re[one], im[one]] = [re[one]! + x, im[one]! + y];
      }
    }
  }
  return Float64Array.from({ length: FFT / 2 }, (_, i) => re[i]! ** 2 + im[i]! ** 2);
}
const HERTZ = RATE / FFT;
/** In octaves over 1 Hz: as much of it is lower as is higher. */
function middleOf(powers: Float64Array): number {
  let [sum, all] = [0, 0];
  for (let i = Math.ceil(40 / HERTZ); i < powers.length; i++) [sum, all] = [sum + powers[i]! * Math.log2(i * HERTZ), all + powers[i]!];
  return sum / all;
}
/** Seconds until nine tenths of it have been heard. */
function lengthOf(samples: Float32Array): number {
  const all = samples.reduce((sum, sample) => sum + sample * sample, 0);
  const from = samples.findIndex((sample) => Math.abs(sample) > 1e-4);
  let sum = 0;
  return (samples.findIndex((sample) => (sum += sample * sample) >= all * 0.9) - from) / RATE;
}

test.skipIf(isMissing)("any two materials can be told apart in the hand, by half an octave or by their length", async () => {
  const like: string[] = [];
  const ways = { taken, landed };
  // Only the thing itself: the hand and the place are the same for all of them.
  const alone = (audio: GameAudio & HandAudio, madeOf: MadeOf) => {
    let isStruck = false;
    return { hit: (is: MadeOf, ...how: [number, number]) => {
      if (is === madeOf && !isStruck) audio.hit!(is, ...how);
      isStruck ||= is === madeOf;
    } } as unknown as HandAudio;
  };
  const samples = await rendered(Object.values(ways).flatMap((play) => MATERIALS.map((madeOf) => (audio: GameAudio & HandAudio) => play(alone(audio, madeOf), madeOf, 0.2))));
  for (const [way, what] of Object.keys(ways).entries()) {
    const heard = MATERIALS.map((madeOf, i) => {
      const one = samples[way * MATERIALS.length + i]!;
      return { madeOf, middle: middleOf(powersOf(one)), length: lengthOf(one) };
    });
    for (const [i, one] of heard.entries()) {
      for (const other of heard.slice(i + 1)) {
        const octaves = Math.abs(one.middle - other.middle);
        const longer = Math.max(one.length / other.length, other.length / one.length);
        if (!(octaves >= 0.5 || longer >= 1.6)) like.push(`${what}: ${one.madeOf} and ${other.madeOf}, ${octaves.toFixed(2)} octaves, ${longer.toFixed(2)} times as long`);
      }
    }
  }
  expect(like).toEqual([]);
}, 60_000);

/** LUFS, as the hand's own sounds are in src/engine/loudness.ts, and as much louder as things may be that are put down. */
const LOUD = { taken: -31, landed: -26, giveOrTake: 3 };
test.skipIf(isMissing)("in the hand nothing is much louder than anything else, whatever it is made of", async () => {
  const plays = Object.entries({ taken, landed }).flatMap(([what, play]) => MATERIALS.map((madeOf) => ({ name: `${what}: ${madeOf}`, plays: (audio: GameAudio) => play(audio as GameAudio & HandAudio, madeOf, 0.2) })));
  const off = Object.entries(await howLoud(GameAudio, plays)).flatMap(([name, { most }]) => {
    const meant = name.startsWith("taken") ? LOUD.taken : LOUD.landed;
    return Math.abs(most - meant) <= LOUD.giveOrTake ? [] : [`${name}: ${most.toFixed(1)} LUFS instead of ${meant}`];
  });
  expect(off).toEqual([]);
}, 60_000);

test.skipIf(isMissing)("the first sound is there within 20 ms of the hand, whatever it does and however heavy the thing is", async () => {
  const touches: { name: string; plays: (audio: GameAudio & HandAudio) => void }[] = [
    ...MATERIALS.flatMap((madeOf) => [0.2, 2.6].map((mass) => ({ name: `${madeOf}, ${mass} kg`, plays: (audio: HandAudio) => taken(audio, madeOf, mass) }))),
    ...MATERIALS.map((madeOf) => ({ name: `a handle of ${madeOf}`, plays: (audio: HandAudio) => tookHandle(audio, madeOf) })),
    ...(["key", "button"] as const).map((click) => ({ name: `a ${click}`, plays: (audio: HandAudio) => clicked(audio, click) })),
  ];
  const samples = await rendered(touches.map(({ plays }) => plays));
  const late = touches.flatMap(({ name }, i) => {
    const loudest = samples[i]!.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    // What is 30 dB under the loudest of it is still heard in front of it.
    const begins = (samples[i]!.findIndex((sample) => Math.abs(sample) > loudest * 0.03) / RATE) * 1000;
    return loudest > 0.001 && begins <= 20 ? [] : [`${name}: ${begins.toFixed(0)} ms`];
  });
  expect(late).toEqual([]);
}, 60_000);

/** Kilograms of the lightest and the heaviest toy that lies about on a ride, and metres a second. */
const FALLS = { masses: [0.15, 0.5], speeds: [1, 3, 6] };
test.skipIf(isMissing)("on a rug a thing falls softly: at least 6 dB less of all that is above 1000 Hz than on boards", async () => {
  const falls = (["wood", "felt"] as const).flatMap((madeOf) => FALLS.masses.flatMap((mass) => FALLS.speeds.map((speed) => ({ madeOf, mass, speed }))));
  // TypeScript doesn't know yet that it asks what the thing falls on.
  const samples = await rendered(falls.flatMap(({ madeOf, mass, speed }) => ["wood", "felt"].map((on) => (audio: GameAudio & HandAudio) => (audio.impact as (...given: unknown[]) => void)(mass, speed, madeOf, 0, on))));
  const above = samples.map((one) => 10 * Math.log10(powersOf(one).subarray(Math.ceil(1000 / HERTZ)).reduce((sum, power) => sum + power, 0)));
  const bright = falls.flatMap(({ madeOf, mass, speed }, i) => {
    const softer = above[i * 2]! - above[i * 2 + 1]!;
    return softer >= 6 ? [] : [`${madeOf}, ${mass} kg at ${speed} m/s: ${softer.toFixed(1)} dB`];
  });
  expect(bright).toEqual([]);
}, 60_000);

test("only a hall that isn't finished has bare boards, and only the cut-out one has paper", () => {
  const { unfinished, cutouts, ...others } = FLOOR_OF;
  expect({ unfinished, cutouts, others: new Set(Object.values(others)) }).toEqual({ unfinished: "wood", cutouts: "paper", others: new Set(["felt"]) });
});
