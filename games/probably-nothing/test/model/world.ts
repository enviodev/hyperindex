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
import { openPage, type PageSize, seedChance } from "./page.ts";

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
}
export interface Spoken {
  line: Line;
  second: number;
  seconds: number;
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
  /** Moves a place on, a picture at a time. `each` is told after every one of them. */
  step(place: Place, seconds: number, each?: () => void): Promise<void>;
  /** Puts the pointer somewhere, -1 to 1 on both axes, y up. */
  point(x: number, y: number, kind?: "pointermove" | "pointerdown" | "pointerup"): void;
}

/** What stands in for the graphics card. It keeps what it is told, and draws nothing. */
function gfxWithoutCard({ width, height, isTouched }: PageSize, domElement: HTMLElement): Gfx {
  const camera = new THREE.PerspectiveCamera(62, width / height, 0.03, 900);
  const state = {
    camera, scene: new THREE.Scene(), quality: isTouched ? "medium" : "high", shadowSize: 1024, drawnHeight: height, reducedMotion: false, exposure: 1, grey: 0, outside: 0, focus: 2, hasLens: true, hasSoftBackground: true, looksAt: null, kept: [], pointer: null, onQuality: null, onGone: null,
    renderer: { domElement, info: { reset() {}, render: { calls: 0, triangles: 0 } }, dispose() {} },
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

/** Call it once in a test file, before anything else of the game. */
export async function openWorld({ size = SCREENS.computer, save: earlier = {}, seed = 1 }: { size?: PageSize; save?: Partial<SaveData>; seed?: number } = {}): Promise<World> {
  const { canvas } = openPage(size);
  seedChance(seed);
  vi.useFakeTimers({ now: STARTS_AT, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  const [{ Input }, { Talk }, { Save }, { Together }, { Backend }, { CueCard }, { Ride: RideClass }, { CHAPTERS, MORNING_HALLS }, { voiceKey }] = await Promise.all([
    import("../../src/engine/input.ts"), import("../../src/story/talk.ts"), import("../../src/save.ts"), import("../../src/together/together.ts"), import("../../src/data/backend.ts"), import("../../src/world/cue-card.ts"), import("../../src/ride/ride.ts"), import("../../shared/chapters.ts"), import("../../src/story/lines.ts"),
  ]);
  const cues = Object.assign({}, ...Object.values(JSON.parse(readFileSync(new URL("../../public/audio/voices.json", import.meta.url), "utf8")) as Record<string, Record<string, [number, number]>>)) as Record<string, [number, number]>;
  let second = 0;
  const [sounds, spoken]: [Sound[], Spoken[]] = [[], []];
  const quiet = new Map<PropertyKey, unknown>();
  const audio = new Proxy({ context: { currentTime: 0, state: "running", resume() {} }, areVoicesHeard: true } as object, {
    get(known, name) {
      if (name in known) return Reflect.get(known, name);
      // Whatever waits for it would wait for ever.
      if (name === "then") return undefined;
      if (!quiet.has(name)) quiet.set(name, (...given: unknown[]) => void sounds.push({ name: String(name), second, given }));
      return quiet.get(name);
    },
  }) as GameAudio;
  const voices = {
    prepare() {},
    say: async (line: Line) => {
      const seconds = cues[voiceKey(...line)]?.[1] ?? 0;
      spoken.push({ line, second, seconds });
      return { seconds, stop() {} };
    },
  } as unknown as Voices;
  const save = new Save();
  Object.assign(save.data, earlier);
  const gfx = gfxWithoutCard(size, canvas);
  const input = new Input(canvas as HTMLCanvasElement);
  gfx.pointer = input.finger;
  const talk = new Talk(voices);
  const cueCard = new CueCard({ isStill: false });
  talk.onSaying = (saying) => cueCard.say(saying);
  const services: Services = { gfx, input, audio, voices, talk, cueCard, save, backend: Backend.fromTape(), together: new Together({ ridden: null }), environment: new THREE.Texture() };
  const turn = () => new Promise<void>((done) => setImmediate(done));

  return {
    services, canvas, sounds, spoken,
    get second() {
      return second;
    },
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
      for (let left = Math.max(1, Math.round(seconds / PICTURE)); left > 0; left--) {
        second += PICTURE;
        vi.advanceTimersByTime(PICTURE * 1000);
        input.steer(PICTURE);
        gfx.advance(PICTURE);
        const isPaused = (place as Partial<Ride>).isPaused === true;
        if (!isPaused) talk.update(PICTURE);
        place.update(PICTURE);
        cueCard.update(PICTURE, gfx.camera, input.size, { focus: gfx.focus, from: place instanceof RideClass ? "above" : "below", covered: 0, isPaused });
        input.endFrame();
        for (let i = 0; i < TURNS_A_STEP; i++) await turn();
        place.scene.updateMatrixWorld();
        each?.();
      }
    },
    point(x, y, kind = "pointermove") {
      canvas.dispatchEvent(Object.assign(new Event(kind), { isPrimary: true, button: 0, pointerId: 1, pointerType: size.isTouched ? "touch" : "mouse", clientX: ((x + 1) / 2) * size.width, clientY: ((1 - y) / 2) * size.height }));
    },
  };
}
