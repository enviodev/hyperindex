import { readFileSync } from "node:fs";
import * as THREE from "three";
import { vi } from "vitest";
import type { GameAudio } from "../../src/engine/audio.ts";
import type { Gfx } from "../../src/engine/gfx.ts";
import type { Voices } from "../../src/engine/voices.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { SaveData } from "../../src/save.ts";
import type { Place, Services } from "../../src/services.ts";
import type { Line } from "../../src/story/script.ts";
import { openPage, type PageSize, quietContext, seedChance } from "./page.ts";

/** The two that every check of the whole game plays with too. */
export const SCREENS = { computer: { width: 1280, height: 720, isTouched: false }, phone: { width: 390, height: 844, isTouched: true } } satisfies Record<string, PageSize>;
/** Seconds from one picture to the next. */
export const PICTURE = 1 / 30;
const STARTS_AT = Date.UTC(2026, 11, 25, 10);
/** Tasks that a step waits for, so that whoever waits for a promise goes on before the next picture. */
const TURNS_A_STEP = 2;

/** A sound that was asked for. */
export interface Sound {
  name: string;
  second: number;
  given: unknown[];
  /** The thing that it comes from, in line space. Null: nobody said. */
  from: THREE.Vector3 | null;
}
export interface Spoken {
  line: Line;
  second: number;
  seconds: number;
  /** When somebody cut it off, whether or not it was over by then. Null as long as nobody has. */
  stoppedAt: number | null;
}

/** The game without a graphics card, a loudspeaker or a browser: real files, real places, real time that only goes on when it is told to. */
export interface World {
  readonly services: Services;
  readonly canvas: HTMLElement;
  readonly sounds: Sound[];
  readonly spoken: Spoken[];
  /** Seconds since the world began. */
  readonly second: number;
  /** One of the story, the last one on the way home too. */
  ride(id: string): Promise<Ride>;
  /** How often the page has been asked to begin again. */
  readonly reloads: number;
  /** Lets time go by for everybody who waits for it, and nothing else. */
  pass(seconds: number): Promise<void>;
  /** Lets whoever waits for a file or for each other go on, while the clock stands still. */
  settle(turns: number): Promise<void>;
  /** As if it had only just been opened. `services` are others from then on. Everything else keeps what it was, such as whatever the game has read from the disk. */
  startAgain(options: WorldOptions): void;
  /** The same chance from here on, whatever has been asked of it before. */
  reseed(seed: number): void;
  /** Moves a place on, a picture at a time. `each` is told after every one of them. */
  step(place: Place, seconds: number, each?: () => void): Promise<void>;
  /** Puts the pointer somewhere, -1 to 1 on both axes, y up. */
  point(x: number, y: number, kind?: "pointermove" | "pointerdown" | "pointerup"): void;
}

/** What stands in for the graphics card. It keeps what it is told, and draws nothing. */
function gfxWithoutCard({ width, height, isTouched, isStill = false }: PageSize, domElement: HTMLElement): Gfx {
  const camera = new THREE.PerspectiveCamera(62, width / height, 0.03, 900);
  const state = {
    camera, scene: new THREE.Scene(), quality: isTouched ? "medium" : "high", shadowSize: 1024, drawnHeight: height, reducedMotion: isStill, exposure: 1, grey: 0, outside: 0, focus: 2, hasLens: true, hasSoftBackground: true, looksAt: null, kept: [], pointer: null, onQuality: null, onGone: null,
    renderer: { domElement, info: { reset() {}, render: { calls: 0, triangles: 0 } }, autoClear: true, capabilities: { maxTextureSize: 4096, getMaxAnisotropy: () => 1 }, getPixelRatio: () => 1, getSize: (into: THREE.Vector2) => into.set(width, height), setRenderTarget() {}, clear() {}, render() {}, dispose() {} },
    metresAlong: () => null,
    // A room is seen from its scene, and a ride from the bend it is in.
    setScene(scene: THREE.Scene, exposure = 1) {
      Object.assign(state, { scene, exposure });
    },
    fadeTo: (_level: number, seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000)),
    prepare: async () => {},
    addShake() {}, dip() {}, cut() {}, forget() {}, advance() {}, render() {}, setQuality() {}, choose() {}, resize() {},
  };
  return state as unknown as Gfx;
}

export interface WorldOptions {
  size?: PageSize;
  save?: Partial<SaveData>;
  seed?: number;
  /** False is somebody who plays without a sound, and reads. */
  areVoicesHeard?: boolean;
}
/** Call it once in a test file, before anything else of the game. */
export async function openWorld({ size = SCREENS.computer, save: earlier = {}, seed = 1, areVoicesHeard = true }: WorldOptions = {}): Promise<World> {
  const page = openPage(size);
  let screen = size;
  let isHeard = areVoicesHeard;
  const { canvas } = page;
  seedChance(seed);
  vi.useFakeTimers({ now: STARTS_AT, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  const [{ Input }, { Talk }, { Save }, { Together }, { Backend }, { CueCard }, { Ride: RideClass }, { CHAPTERS, MORNING_HALLS }, { voiceKey }] = await Promise.all([
    import("../../src/engine/input.ts"), import("../../src/story/talk.ts"), import("../../src/save.ts"), import("../../src/together/together.ts"), import("../../src/data/backend.ts"), import("../../src/world/cue-card.ts"), import("../../src/ride/ride.ts"), import("../../shared/chapters.ts"), import("../../src/story/lines.ts"),
  ]);
  const cues = Object.assign({}, ...Object.values(JSON.parse(readFileSync(new URL("../../public/audio/voices.json", import.meta.url), "utf8")) as Record<string, Record<string, [number, number]>>)) as Record<string, [number, number]>;
  let second = 0;
  const [sounds, spoken]: [Sound[], Spoken[]] = [[], []];
  const quiet = new Map<PropertyKey, unknown>();
  let from: Sound["from"] = null;
  const audio = new Proxy({ context: quietContext(() => second), elsewhere: {}, from: (place: { x: number; y: number; z: number }, play: () => void) => {
    from = new THREE.Vector3(place.x, place.y, place.z);
    try {
      play();
    } finally {
      from = null;
    }
  }, listensFrom() {}, sit() {}, note: () => 440, toot: (...given: unknown[]) => (sounds.push({ name: "toot", second, given, from }), { release() {}, bend() {} }), get areVoicesHeard() { return isHeard; } } as object, {
    get(known, name) {
      if (name in known) return Reflect.get(known, name);
      // Whatever waits for it would wait for ever.
      if (name === "then") return undefined;
      if (!quiet.has(name)) quiet.set(name, (...given: unknown[]) => void sounds.push({ name: String(name), second, given, from }));
      return quiet.get(name);
    },
  }) as GameAudio;
  const voices = {
    prepare() {},
    say: async (line: Line) => {
      const seconds = cues[voiceKey(...line)]?.[1] ?? 0;
      const saying: Spoken = { line, second, seconds, stoppedAt: null };
      spoken.push(saying);
      return { seconds: isHeard ? seconds : 0, stop: () => void (saying.stoppedAt ??= second) };
    },
  } as unknown as Voices;
  const begin = (earlier: Partial<SaveData>): Services => {
    const save = new Save();
    Object.assign(save.data, earlier);
    const gfx = gfxWithoutCard(screen, canvas);
    const input = new Input(canvas as HTMLCanvasElement);
    gfx.pointer = input.finger;
    const talk = new Talk(voices);
    const cueCard = new CueCard({ isStill: screen.isStill ?? false });
    talk.onSaying = (saying) => cueCard.say(saying);
    return { gfx, input, audio, voices, talk, cueCard, save, backend: Backend.fromTape(), together: new Together({ ridden: null }), environment: new THREE.Texture() };
  };
  let services = begin(earlier);
  const settle = async (turns: number) => {
    for (; turns > 0; turns--) await new Promise<void>((done) => setImmediate(done));
  };
  const goOn = (seconds: number) => {
    second += seconds;
    vi.advanceTimersByTime(seconds * 1000);
    page.pictureCame(second * 1000);
  };

  return {
    canvas, sounds, spoken,
    get services() {
      return services;
    },
    get second() {
      return second;
    },
    get reloads() {
      return page.reloads;
    },
    settle,
    async pass(seconds) {
      goOn(seconds);
      await settle(TURNS_A_STEP);
    },
    startAgain({ seed = 1, save: earlier = {}, size = screen, areVoicesHeard = isHeard }) {
      screen = page.size = size;
      isHeard = areVoicesHeard;
      services.talk.hush();
      vi.clearAllTimers();
      vi.setSystemTime(STARTS_AT);
      localStorage.clear();
      page.clear();
      sounds.length = spoken.length = second = 0;
      seedChance(seed);
      services = begin(earlier);
    },
    reseed: seedChance,
    async ride(id) {
      // The way home is the end of the last one, in another light.
      const chapter = CHAPTERS.find((entry) => entry.id === (id === "morning" ? "head" : id));
      if (!chapter) throw new Error(`There is no ride "${id}". There are: ${CHAPTERS.map((entry) => entry.id).join(", ")}, morning.`);
      const level = await services.backend.level(chapter.id);
      const ride = await RideClass.load(services, chapter, id === "morning" ? { ...level, blocks: level.blocks.slice(-MORNING_HALLS) } : level, id);
      ride.scene.updateMatrixWorld();
      return ride;
    },
    async step(place, seconds, each) {
      const { input, gfx, talk, cueCard } = services;
      for (let left = Math.max(1, Math.round(seconds / PICTURE)); left > 0; left--) {
        goOn(PICTURE);
        input.steer(PICTURE);
        gfx.advance(PICTURE);
        const isPaused = (place as Partial<Ride>).isPaused === true;
        if (!isPaused) talk.update(PICTURE);
        place.update(PICTURE);
        cueCard.update(PICTURE, gfx.camera, input.size, { focus: gfx.focus, from: place instanceof RideClass ? "above" : "below", covered: 0, isPaused });
        input.endFrame();
        await settle(TURNS_A_STEP);
        place.scene.updateMatrixWorld();
        each?.();
      }
    },
    point(x, y, kind = "pointermove") {
      canvas.dispatchEvent(Object.assign(new Event(kind), { isPrimary: true, button: 0, pointerId: 1, pointerType: screen.isTouched ? "touch" : "mouse", clientX: ((x + 1) / 2) * screen.width, clientY: ((1 - y) / 2) * screen.height }));
    },
  };
}
