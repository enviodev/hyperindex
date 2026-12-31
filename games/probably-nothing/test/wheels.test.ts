// The train is the drummer: the wheels knock on the beat of the band, as often as the wagon is fast, and make room for words.
import { afterEach, expect, test, vi } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { Random } from "../src/engine/math.ts";
import { Theme } from "../src/engine/theme.ts";
import { type Bed, bedOf, everyAt, HowOften, wheelsIn } from "../src/engine/wheels.ts";
import { Driver, type Driving, type Orders } from "../src/ride/driving.ts";
import { LINES } from "../src/ride/lines.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { RideSounds } from "../src/ride/ride-sounds.ts";
import { line } from "../src/world/line.ts";
import type { WheelState } from "../src/world/wagon.ts";
import { listOfPaths, onPaper, type Paper, type PaperNode } from "./heard.ts";

afterEach(() => line.off());
/** Seconds that nobody hears as uneven. */
const EVEN = 0.005;
const BEATS_A_MINUTE = { bright: 96, silly: 112, grand: 104, grief: 60, engine: 100, uneasy: 72, together: 84 } as const satisfies Partial<Record<SongId, number>>;
const SONGS = Object.keys(BEATS_A_MINUTE) as (keyof typeof BEATS_A_MINUTE)[];
const WHEELS: WheelState[] = ["fine", "perfect", "bun", "off"];
const BEDS: Bed[] = ["boards", "felt", "paper"];
const SPEEDS = Array.from({ length: 201 }, (_, i) => i * 0.05);
/** Seconds from the nearest beat, or third or half of one. */
const offTheGrid = (seconds: number, beat: number) => Math.min(...[3, 2].map((parts) => Math.abs(seconds - Math.round((seconds * parts) / beat) * (beat / parts))));

test("every knock is on a beat of the song, or on a third of one", () => {
  const faults: string[] = [];
  let knocks = 0;
  for (const [song, bpm] of Object.entries(BEATS_A_MINUTE)) for (const speed of SPEEDS) for (const wheel of WHEELS) for (const bed of BEDS) {
    const seconds = 60 / bpm;
    for (let nth = 0; nth < 8; nth++) for (const { at } of wheelsIn({ at: nth * seconds, seconds, nth }, everyAt(speed), { wheel, bed })) {
      knocks++;
      // At twice the pace the second axle comes a third after a half.
      const off = Math.min(offTheGrid(at, seconds), offTheGrid(at - seconds / 2, seconds));
      if (off > EVEN) faults.push(`${song}, ${speed} m/s, ${wheel}, ${bed}: ${(off * 1000).toFixed(0)} ms`);
    }
  }
  expect({ faults: faults.slice(0, 5), many: knocks > 100_000 }).toEqual({ faults: [], many: true });
});

test("faster is never sparser, whoever stands is silent, words halve it, and without a wheel nothing knocks", () => {
  const inEightBars = (speed: number, how: Parameters<typeof wheelsIn>[2] = {}) => Array.from({ length: 32 }, (_, nth) => wheelsIn({ at: nth, seconds: 1, nth }, everyAt(speed), how).length / 4).reduce((sum, pairs) => sum + pairs, 0);
  const many = SPEEDS.map((speed) => inEightBars(speed));
  const loud = (hasVoice: boolean) => Math.max(...Array.from({ length: 8 }, (_, nth) => wheelsIn({ at: 0, seconds: 1, nth }, 1, { hasVoice })).flat().map(({ volume }) => volume));
  expect({
    at: Object.fromEntries([0, 0.1, 0.5, 1.5, 3, 5].map((speed) => [speed, inEightBars(speed)])),
    sparser: many.filter((pairs, i) => pairs < (many[i - 1] ?? 0)).length,
    talkedOver: SPEEDS.filter((speed) => inEightBars(speed, { hasVoice: true }) > inEightBars(speed) / 2).length,
    softer: Math.round(20 * Math.log10(loud(true) / loud(false))),
    withoutAWheel: inEightBars(3, { wheel: "off" }),
    beds: (["wool", "cutouts", "nursery", "darkHall"] as const).map(bedOf),
  }).toEqual({ at: { 0: 0, 0.1: 0, 0.5: 8, 1.5: 16, 3: 32, 5: 64 }, sparser: 0, talkedOver: 0, softer: -3, withoutAWheel: 0, beds: ["felt", "paper", "boards", "boards"] });
});

const DT = 1 / 30;
/** The speeds of somebody who does one thing after another, on every line there is. */
function* drives(): Generator<{ ride: string; speeds: number[] }> {
  const random = new Random("whoever looks at everything");
  for (const [ride, way] of Object.entries(LINES)) {
    line.lay(way);
    for (let run = 0; run < 6; run++) {
      const driver = new Driver(3);
      let now: Driving = { z: 0, speed: 0, acceleration: 0 };
      let orders: Omit<Orders, "goesTo" | "isFast"> = { isLingering: false, attention: 0, tellsOf: null, brakes: [] };
      const speeds: number[] = [];
      for (let seconds = 0, next = 0; seconds < 60; seconds += DT) {
        if (seconds >= next) {
          next = seconds + random.range(0.3, 6);
          const way = { ...now, stops: [-20, -45, -70, -110], end: -150 };
          random.pick([() => driver.go(way), () => driver.go(way), () => driver.stop(), () => driver.back(way), () => driver.roll(random.range(-1, 1), way)])();
          orders = { isLingering: random.chance(0.2), attention: random.chance(0.4) ? random.next() : 0, tellsOf: null, brakes: random.chance(0.2) ? [random.next()] : [] };
        }
        now = driver.drive(now, -150, orders, DT);
        speeds.push(Math.abs(now.speed));
      }
      yield { ride, speeds };
    }
  }
}
test("the beat never stutters: as long as the wagon rolls, how often it knocks changes at most once in two seconds", () => {
  const stutters: string[] = [];
  let changes = 0;
  for (const { ride, speeds } of drives()) {
    const howOften = new HowOften();
    let [before, changedAt] = [0, -Infinity];
    for (const [i, speed] of speeds.entries()) {
      const every = howOften.at(speed, i * DT);
      if (speed <= 0.15 && every !== 0) stutters.push(`${ride}: knocks while it stands`);
      if (every !== before && every !== 0) {
        changes++;
        if (before !== 0 && i * DT - changedAt < 2 - 1e-9) stutters.push(`${ride}: twice in ${(i * DT - changedAt).toFixed(2)} s`);
        changedAt = i * DT;
      }
      before = every;
    }
  }
  expect({ stutters, many: changes > 300 }).toEqual({ stutters: [], many: true });
});

// ---- As it is played ----

interface World {
  paper: Paper;
  audio: GameAudio;
  /** Goes on for some seconds at a speed. */
  roll(speed: number, seconds: number): void;
  /** When each knock that is heard begins, from some moment on: two axles for each pair. */
  knocks(from?: number): number[];
}
/** `themeFor`: seconds that the first screen has had its tune playing. */
async function openPaper(themeFor = 0): Promise<World> {
  const paper = onPaper();
  const theme = themeFor > 0 ? new Theme(paper.context) : undefined;
  void theme?.play();
  paper.clock.now += themeFor;
  const audio = new GameAudio(paper.context, { theme });
  await audio.whenToysSound;
  const boxes = new Set(["box", "felt"].map((name) => (audio as unknown as { made: Map<string, object> }).made.get(name)));
  return {
    paper, audio,
    roll(speed, seconds) {
      for (const until = paper.clock.now + seconds; paper.clock.now < until; paper.clock.now += DT) {
        paper.ends.tell(paper.clock.now);
        audio.setWheels(speed);
        audio.update();
      }
    },
    knocks: (from = 0) => paper.sources.filter(({ buffer, startsAt, stopsAt }) => boxes.has(buffer!) && startsAt! >= from && stopsAt > startsAt!).map(({ startsAt }) => startsAt!),
  };
}

test("on every song the wheels are where the band is, from the first beat after it sets off to the moment it stands", async () => {
  const { paper, audio, roll, knocks } = await openPaper();
  const faults: string[] = [];
  for (const song of SONGS) {
    const beat = 60 / BEATS_A_MINUTE[song];
    const before = paper.sources.length;
    audio.play(song);
    roll(0, 2.2);
    const whileItStands = knocks(paper.clock.now - 2.2).length;
    // The first note of the ground under the tune is on the first beat.
    const [one] = paper.sources.slice(before).filter(({ type }) => type === "triangle") as [PaperNode];
    const setsOff = paper.clock.now;
    roll(3, 8);
    const stands = paper.clock.now;
    roll(0, 3);
    const heard = knocks(setsOff);
    const most = Math.max(...heard.map((at) => offTheGrid(at - one.startsAt!, beat)));
    if (whileItStands > 0 || most > EVEN || heard.length < (8 / beat) * 1.2 || Math.min(...heard) - setsOff > beat + DT || Math.max(...heard) > stands + DT)
      faults.push(`${song}: ${whileItStands} knocks while it stood, ${heard.length} after that, ${(most * 1000).toFixed(1)} ms off, the first after ${(Math.min(...heard) - setsOff).toFixed(2)} s, the last ${(Math.max(...heard) - stands).toFixed(2)} s after it stood`);
    audio.stop();
  }
  expect(faults).toEqual([]);
});

test("whoever stops for a moment and goes on hears the wheels on the very next beat", async () => {
  const { paper, audio, roll, knocks } = await openPaper();
  audio.play("grief");
  roll(3, 5);
  const waits = Array.from({ length: 12 }, () => {
    roll(0, 0.1);
    const goesOn = paper.clock.now;
    roll(3, 2.13);
    return Math.min(...knocks(goesOn)) - goesOn;
  });
  expect(waits.filter((seconds) => seconds > 60 / BEATS_A_MINUTE.grief + DT)).toEqual([]);
});

test.each([["begins there", 0], ["has played since the first screen", 5.3]])("on the ride that has the tune of the room, the wheels are on the beat of that tune if it %s", async (_, themeFor) => {
  const { paper, audio, roll, knocks } = await openPaper(themeFor);
  audio.play("cabin");
  const tune = () => paper.sources.find(({ kind, loop, buffer }) => kind === "BufferSource" && loop && (buffer as AudioBuffer).duration > 60);
  await vi.waitFor(() => expect(tune()).toBeDefined(), 20_000);
  roll(0, 1.3);
  const setsOff = paper.clock.now;
  roll(3, 10);
  const off = knocks(setsOff).map((at) => offTheGrid(at - tune()!.startsAt!, 60 / 84));
  expect({ late: off.filter((seconds) => seconds > EVEN), many: off.length > 20 }).toEqual({ late: [], many: true });
}, 30_000);

test("the wheels make room from the first word on, whenever it comes", async () => {
  const { paper, audio, roll, knocks } = await openPaper();
  audio.play("bright");
  roll(3, 4);
  const beat = 60 / BEATS_A_MINUTE.bright;
  const words = Array.from({ length: 16 }, () => {
    const begins = paper.clock.now;
    const hush = audio.speak(audio.context.createBuffer(1, 6000, 1000), 0, 6, "radio", 0);
    roll(3, beat);
    hush();
    // The quiet after it is over, and it is another moment of another beat.
    roll(3, 4);
    return knocks(begins).filter((at) => at < begins + beat).length;
  });
  // Two axles in every beat without anybody speaking.
  expect(words.reduce((sum, many) => sum + many, 0) / 16).toBeLessThanOrEqual(1.2);
});

test("under a voice, and in the quiet after it, there are half as many, and they go on when the music is silenced", async () => {
  const { paper, audio, roll, knocks } = await openPaper();
  audio.play("bright");
  roll(3, 6);
  const count = (seconds: number) => {
    const from = paper.clock.now;
    roll(3, seconds);
    return knocks(from).filter((at) => at < from + seconds).length / 2 / seconds;
  };
  const alone = count(5);
  audio.speak(audio.context.createBuffer(1, 6000, 1000), 0, 6, "radio", 0);
  roll(3, 0.7);
  const spokenOver = count(5);
  roll(3, 0.7);
  const after = count(2.5);
  roll(3, 2);
  audio.gateMusic(0, 0.5);
  const inTheDark = count(5);
  const [last] = paper.sources.slice(-1);
  const isTurnedDown = listOfPaths(last!, paper.clock.now).length > 0;
  expect({ spokenOver: Math.round((spokenOver / alone) * 10) / 10, after: Math.round((after / alone) * 10) / 10, inTheDark: Math.round((inTheDark / alone) * 10) / 10, isTurnedDown }).toEqual({ spokenOver: 0.5, after: 0.5, inTheDark: 1, isTurnedDown: true });
});

test("one hears at once that the wagon moves, and never when it comes out of the settings", () => {
  const heard: string[] = [];
  const audio = new Proxy({}, { get: (_, name) => (given: unknown) => void (name === "creak" ? heard.push("creak") : name === "setWheels" ? heard.push(`${given}`) : name === "sit" && heard.push("nobody sits here any more")) }) as GameAudio;
  const sounds = new RideSounds(audio);
  sounds.begin("bright", "genesis" satisfies keyof typeof LOOKS);
  for (const speed of [0, 0.02, 0.1, 3, 0, 3, 0]) sounds.rolls(speed);
  sounds.end();
  expect(heard).toEqual(["0", "creak", "0.02", "0.1", "3", "0", "3", "0", "0", "nobody sits here any more"]);
});
