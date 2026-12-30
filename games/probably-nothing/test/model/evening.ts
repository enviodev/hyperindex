import { CHAPTERS } from "../../shared/chapters.ts";
import type { Cabin } from "../../src/cabin/cabin.ts";
import type { Game } from "../../src/game.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Place } from "../../src/services.ts";
import { openWorld, PICTURE, type World, type WorldOptions } from "./world.ts";

/** Seconds until somebody speaks in the first room: the first screen, and the way out of it. It is drawn before the game is there, so a browser has to tell, and this is what it told on 29 December 2026. */
export const FIRST_SCREEN = 7.9;
/** Seconds of the longest step that the game takes: from fewer pictures a second than that on, everything in it is slower. */
const LONGEST_STEP = 0.05;
/** Turns that a place may take to come from the disk while the clock stands still. */
const MOST_WAITS = 4000;
/** Seconds that somebody may be in one place before it counts as a trap. */
const LONGEST_STAY = 420;
/** Metres a second below which a wagon stands. */
export const STANDS = 0.02;

/** What a second of an evening was filled with: the first of these that is so. */
export type Filling = "spoken" | "job" | "rolling" | "quiet";
/** One place, from its first picture to the first of the next. */
export interface Stay extends Record<Filling, number> {
  place: string;
  seconds: number;
}
/** What the game keeps to itself and a test has to see. */
interface GameInside {
  place: Place | null;
  curtain: { covers: boolean };
  way: string | null;
  step(dt: number): void;
  draw(dt: number): void;
}

/** The real game from the first room to the last card, with nobody at it. */
export interface Evening {
  readonly world: World;
  readonly room: Cabin | null;
  readonly ride: Ride | null;
  /** Where somebody is, in words: `ride dao`, `room before dao`, `card rubber`. */
  readonly where: string;
  readonly stays: readonly Stay[];
  /** Seconds, with those before the first room. */
  readonly seconds: number;
  /** Times that the clock stood still for files. Nobody waits for them in the seconds above. */
  readonly waits: number;
  /** What has gone wrong and didn't stop the game. */
  readonly errors: readonly string[];
  readonly ended: "good" | "reloaded" | null;
  /** On by one picture. */
  goOn(): Promise<void>;
}

/** `pictures` a second. Fewer are longer steps, as on a slow phone. */
export async function openEvening({ pictures = 1 / PICTURE, ...options }: WorldOptions & { pictures?: number } = {}): Promise<Evening> {
  return beginEvening(await openWorld(options), pictures);
}
/** The same in a world that is there already, from whatever its save says. */
export async function beginEvening(world: World, pictures = 1 / PICTURE): Promise<Evening> {
  const [{ Game: RealGame }, { Cabin: Room }, { Ride: Line }] = await Promise.all([import("../../src/game.ts"), import("../../src/cabin/cabin.ts"), import("../../src/ride/ride.ts")]);
  const { talk, save } = world.services;
  const game: Game = new RealGame(world.services, { desktop: null, isBack: false, onFirstFrame() {} });
  const inside = game as unknown as GameInside;
  const errors: string[] = [];
  const told = (error: unknown) => {
    const text = String((error as Error)?.stack ?? error).slice(0, 600);
    if (!errors.includes(text)) errors.push(text);
  };
  console.error = (...given: unknown[]) => told(given.at(-1));
  void game.start();
  const stays: Stay[] = [];
  const reloads = world.reloads;
  const dt = 1 / pictures;
  const step = Math.min(dt, LONGEST_STEP);
  let waits = 0;
  let isFrozen = 0;
  let ended: Evening["ended"] = null;

  const cardUp = () => document.querySelector<HTMLElement>("dialog.card-page")?.dataset["card"] ?? null;
  const room = () => (inside.place instanceof Room ? inside.place : null);
  const ride = () => (inside.place instanceof Line ? inside.place : null);
  const where = (): string | null => {
    const card = inside.place === null ? cardUp() : null;
    if (card) return `card ${card}`;
    const { completed, finished } = save.data;
    // The morning is ridden in the last wagon, and nobody has told which way it goes until it rolls.
    if (ride()) return `ride ${inside.way ?? (completed.length === CHAPTERS.length ? "morning" : ride()!.chapter.id)}`;
    if (room()) return `room before ${CHAPTERS.find(({ id }) => id !== "dyor" && !completed.includes(id))?.id ?? (finished ? "anything" : "the morning")}`;
    return null;
  };
  let lastPlace = "";
  return {
    world, stays, errors,
    get room() {
      return room();
    },
    get ride() {
      return ride();
    },
    get where() {
      return where() ?? lastPlace;
    },
    get seconds() {
      return FIRST_SCREEN + stays.reduce((sum, { seconds }) => sum + seconds, 0);
    },
    get waits() {
      return waits;
    },
    get ended() {
      return ended;
    },
    async goOn() {
      if (inside.place === null && inside.curtain.covers && !cardUp() && isFrozen++ < MOST_WAITS) {
        waits++;
        return world.settle(1);
      }
      isFrozen = 0;
      await world.pass(dt);
      for (const part of [() => inside.step(step), () => inside.draw(step)]) {
        try {
          part();
        } catch (error) {
          told(error);
          world.services.input.endFrame();
        }
      }
      await world.settle(2);
      inside.place?.scene.updateMatrixWorld();
      lastPlace = where() ?? lastPlace;
      if (lastPlace && stays.at(-1)?.place !== lastPlace) stays.push({ place: lastPlace, seconds: 0, spoken: 0, job: 0, rolling: 0, quiet: 0 });
      const stay = stays.at(-1);
      if (stay) {
        const line = ride();
        stay.seconds += dt;
        stay[talk.busy ? "spoken" : line?.quests.current && line.speed < STANDS ? "job" : line && line.speed >= STANDS ? "rolling" : "quiet"] += dt;
        if (stay.seconds > LONGEST_STAY) throw new Error(`Nobody gets on from "${stay.place}" in ${LONGEST_STAY} s. The last words were "${world.spoken.at(-1)?.line[1]}".${errors.length > 0 ? ` What broke: ${errors.join("\n")}` : ""}`);
      }
      if (world.reloads > reloads) ended = "reloaded";
      if (cardUp() === "stayed-up") {
        ended = "good";
        stays.pop();
      }
    },
  };
}
