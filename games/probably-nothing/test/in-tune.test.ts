// What the toys do is in the key of the band. Which notes are in a sound is found out by a Fourier transform, and how fast each is played by what GameAudio asks for.
import { expect, test } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { centsOff, frequency, inTuneWith, type Key, LYDIAN, MAJOR, MINOR, NOTES_IN, PHRYGIAN } from "../src/engine/in-tune.ts";
import { atOnce } from "../src/engine/in-slices.ts";
import { TOY_SOUNDS, type ToySound } from "../src/engine/toy-sounds.ts";
import { goOnPaper, hear, onPaper, type Paper, type PaperNode, RATE, whyNothingIsHeard } from "./heard.ts";
import { ALL_EFFECTS } from "./shared/how-loud.ts";
import { hertzOfBin, partialsOf, spectrumOf } from "./shared/partials.ts";

const SONGS = ["cabin", "bright", "silly", "grand", "grief", "engine", "uneasy", "together"] as const satisfies SongId[];
/** Cents. Trained ears need about ten to notice in a short note. */
const NEAR_ENOUGH = 9;
const LEAST_RATE = 2 ** (-2 / 12) - 1e-9;
const MOST_RATE = 2 ** (2 / 12) + 1e-9;

const samplesOf = (name: ToySound) => atOnce(TOY_SOUNDS[name].make(RATE));
/** The strongest notes of a sound, once it has got onto them and before it runs out of breath. */
const MAIN: Partial<Record<ToySound, readonly number[]>> = {
  toot: partialsOf(samplesOf("toot"), RATE, { from: 0.1, seconds: 0.35 }).map(({ hertz }) => hertz),
  brass: partialsOf(samplesOf("brass"), RATE, { seconds: 0.2 }).map(({ hertz }) => hertz),
  // Under it is the knock of the box, which has no note.
  tock: partialsOf(samplesOf("tock"), RATE).map(({ hertz }) => hertz).slice(-1),
  // It shivers about its note.
  hum: NOTES_IN.hum,
};
const KEYS: readonly Key[] = [MAJOR, LYDIAN, MINOR, PHRYGIAN].flatMap((scale) => Array.from({ length: 12 }, (_, i) => ({ root: 40 + i, scale })));

/** What each does that has a note, and which of the toys' sounds that note is in. The rest of a sound is a thing. */
const PLAYS: Record<string, (audio: GameAudio) => unknown> = {
  toot: (audio) => audio.toot(),
  "far toot": (audio) => audio.toot(0.6, 1),
  kettle: (audio) => audio.kettle(),
  fanfare: (audio) => audio.fanfare(),
  plate: (audio) => audio.plate(),
  bell: (audio) => audio.bell(),
  confirm: (audio) => audio.confirm(),
  read: (audio) => Array.from({ length: 8 }, (_, run) => audio.read(run)),
  tock: (audio) => Array.from({ length: 12 }, (_, i) => audio.tock(i - 4)),
  "small brass": (audio) => audio.impact(0.05, 4, "brass"),
  "heavy brass": (audio) => audio.impact(1.4, 4, "brass"),
};
interface World {
  paper: Paper;
  audio: GameAudio;
  nameOf: Map<object, ToySound>;
}
async function openPaper(): Promise<World> {
  const paper = onPaper();
  const audio = new GameAudio(paper.context);
  await audio.whenToysSound;
  return { paper, audio, nameOf: new Map([...(audio as unknown as { made: Map<ToySound, object> }).made].map(([name, buffer]) => [buffer, name])) };
}
/** In hertz, all that has a note among what was begun: a sound by its main notes, and a tone by its own if it isn't a faint one. */
function notesOf({ nameOf }: World, sources: readonly PaperNode[]): number[] {
  const tones = sources.filter(({ kind }) => kind === "Oscillator").map((tone) => {
    const [level] = [...tone.leadsTo] as PaperNode[];
    return { hertz: tone.setting("frequency").valueAt(tone.startsAt!), level: Math.max(...[0.003, 0.005, 0.01].map((after) => level!.setting("gain").valueAt(tone.startsAt! + after))) };
  });
  const loudest = Math.max(...tones.map(({ level }) => level));
  return [
    ...tones.filter(({ level }) => level > loudest * 10 ** (-9 / 20)).map(({ hertz }) => hertz),
    ...sources.filter(({ kind }) => kind === "BufferSource").flatMap((source) => (MAIN[nameOf.get(source.buffer!)!] ?? []).map((hertz) => hertz * source.setting("playbackRate").value)),
  ];
}
const notesWhen = (world: World, plays: (audio: GameAudio) => unknown) => {
  world.paper.clock.now += 5;
  const before = world.paper.sources.length;
  plays(world.audio);
  return notesOf(world, world.paper.sources.slice(before));
};

test("whatever has a note is in the key of the song that plays, within nine cents, and so is what the band itself plays", async () => {
  const faults: string[] = [];
  let heard = 0;
  const world = await openPaper();
  const { paper, audio } = world;
  for (const song of [null, ...SONGS]) {
    const alwaysThere = paper.sources.length;
    if (song) audio.play(song);
    goOnPaper(paper, audio, 12, () => {});
    const band = paper.sources.slice(alwaysThere).filter(({ kind, type }) => kind === "Oscillator" && type !== "sine").map((note) => note.setting("frequency").valueAt(note.startsAt!));
    // Its notes, wherever they are.
    const key: Key = { root: 0, scale: Array.from({ length: 7 }, (_, degree) => (((12 * Math.log2(audio.note(degree) / frequency(0))) % 12) + 12) % 12) };
    for (const [name, plays] of [["the band", null], ...Object.entries(PLAYS)] as const) {
      const notes = plays ? notesWhen(world, plays) : band;
      heard += notes.length;
      const most = Math.max(0, ...notes.map((hertz) => centsOff(hertz, key)));
      if (most > NEAR_ENOUGH || (plays && notes.length === 0)) faults.push(`${song ?? "no song"}, ${name}: ${most.toFixed(0)} cents off`);
    }
    audio.stop();
  }
  expect({ faults, areThereMany: heard > 9 * 60 }).toEqual({ faults: [], areThereMany: true });
}, 60_000);

test("in all keys there are a sound stays itself: nothing is played more than two semitones higher or lower than it was made", () => {
  const faults = KEYS.flatMap((key) => {
    const { rates, fanfare, tock } = inTuneWith(key);
    const where = `${key.root} ${key.scale.join(" ")}`;
    const [first, second, third, up, down, last] = fanfare as [number, number, number, number, number, number];
    return [
      ...Object.entries(rates).flatMap(([name, rate]) => {
        const off = Math.max(...(MAIN[name as ToySound] ?? NOTES_IN[name as keyof typeof NOTES_IN]).map((hertz) => centsOff(hertz * rate, key)));
        return rate >= LEAST_RATE && rate <= MOST_RATE && off <= NEAR_ENOUGH ? [] : [`${where}, ${name}: ${rate.toFixed(3)}, ${off.toFixed(0)} cents off`];
      }),
      ...(first === second && second === third && up > third && down < up && last > down ? [] : [`${where}: the fanfare goes ${fanfare.map((rate) => rate.toFixed(2)).join(" ")}`]),
      ...Array.from({ length: 12 }, (_, i) => i - 6).flatMap((step) => (tock(step + 1) > tock(step) && Math.abs(tock(step + 5) / tock(step) - 2) < 1e-9 ? [] : [`${where}: tock ${step}`])),
    ];
  });
  expect({ faults, keys: KEYS.length }).toEqual({ faults: [], keys: 48 });
});

test("a bell that is struck five times is never the same bell twice in a row, and in key each time", async () => {
  const world = await openPaper();
  world.audio.play("grand");
  const key: Key = { root: 43, scale: MINOR };
  const hits = Array.from({ length: 30 }, () => notesWhen(world, (audio) => audio.impact(0.3, 3, "brass"))[0]!);
  expect({ repeated: hits.filter((hertz, i) => hertz === hits[i - 1]).length, off: Math.max(...hits.map((hertz) => centsOff(hertz, key))) < NEAR_ENOUGH, reach: Math.max(...hits) / Math.min(...hits) < 1.3 }).toEqual({ repeated: 0, off: true, reach: true });
});

/** Seconds that a note has to last, how many cents it may wander from one window to the next, how much louder than what is beside it it has to be, and how much softer than the loudest moment of the sound it may be, in dB. */
const PITCHED = { seconds: 0.21, wanders: 14, over: 20, under: 20 };
const WINDOW = { every: 0.02, seconds: 0.08 };
/** Whether a sound holds a note: the same one in one window after the other. What slides, wavers or rattles has none. */
function holdsANote(samples: Float32Array): boolean {
  const windows = Array.from({ length: Math.floor((samples.length / RATE - WINDOW.seconds) / WINDOW.every) }, (_, i) => i * WINDOW.every);
  const levels = windows.map((from) => samples.subarray(from * RATE, (from + WINDOW.seconds) * RATE).reduce((most, sample) => Math.max(most, Math.abs(sample)), 0));
  const least = Math.max(...levels) * 10 ** (-PITCHED.under / 20);
  let held: { hertz: number; since: number }[] = [];
  return windows.some((from, i) => {
    const notes = levels[i]! < least ? [] : partialsOf(samples, RATE, { from, seconds: WINDOW.seconds, least: 100, reach: 6 }).filter(({ over }) => over >= PITCHED.over);
    held = notes.map(({ hertz }) => ({ hertz, since: held.find((before) => Math.abs(1200 * Math.log2(hertz / before.hertz)) < PITCHED.wanders)?.since ?? from }));
    return held.some(({ since }) => from + WINDOW.seconds - since > PITCHED.seconds);
  });
}
/** The library is slower the more there is. */
const TOGETHER = 8;
test.skipIf(whyNothingIsHeard)("what holds a note and isn't tuned is a thing: the telephone and the horn", async () => {
  // A duck sings the note that it is told, for just about as long as counts here: the next test is about that.
  const once = ALL_EFFECTS.filter(({ name, ends }) => !ends && name !== "quack");
  const each = 1.2;
  const holds: string[] = [];
  for (let first = 0; first < once.length; first += TOGETHER) {
    const some = once.slice(first, first + TOGETHER);
    const [left] = await hear(GameAudio, some.length * each, (audio, at) => {
      audio.setVolume(0, 1, 0);
      for (const [i, { plays }] of some.entries()) at(i * each, () => void plays(audio));
    }, { isDry: true });
    holds.push(...some.filter((_, i) => holdsANote(left!.subarray(i * each * RATE, (i + 1) * each * RATE))).map(({ name }) => name.replace(/ \d$/, "")));
  }
  // The machine that says no does so in two notes that are over before anybody could sing them.
  expect([...new Set(holds)].sort()).toEqual([...["toot", "kettle", "fanfare", "plate", "bell", "confirm", "read"], "horn", "ring"].sort());
}, 120_000);

test("a duck sings the note that it is told, for as long as a duck can, and nothing in it is shrill", async () => {
  const { context, sources } = onPaper();
  const audio = new GameAudio(context);
  await audio.whenToysSound;
  const faults: string[] = [];
  const ducks = { lowDuck: samplesOf("lowDuck"), highDuck: samplesOf("highDuck") };
  const made = new Map([...(audio as unknown as { made: Map<ToySound, object> }).made].map(([name, buffer]) => [buffer, name]));
  for (const [name, samples] of Object.entries(ducks)) {
    const spectrum = spectrumOf(samples, 0.04 * RATE, 0.18 * RATE);
    // The most there is in an octave.
    const most = (from: number) => 20 * Math.log10(Math.max(...spectrum.subarray(Math.round(from / hertzOfBin(1, RATE, spectrum.length)), Math.round((from * 2) / hertzOfBin(1, RATE, spectrum.length)))));
    if (most(2000) - most(4000) < 6 || most(4000) - most(8000) < 6) faults.push(`${name} is shrill`);
    if (samples.length / RATE > 0.4) faults.push(`${name} takes too long`);
  }
  for (let midi = 48; midi <= 84; midi++) {
    audio.quack(frequency(midi));
    const source = sources.at(-1)!;
    const name = made.get(source.buffer!) as keyof typeof ducks;
    const lowest = partialsOf(ducks[name], RATE, { from: 0.04, seconds: 0.18, reach: 14, least: 100 })[0]!.hertz * source.setting("playbackRate").value;
    if (Math.abs(1200 * Math.log2(lowest / frequency(midi))) > NEAR_ENOUGH) faults.push(`${midi}: ${lowest.toFixed(0)} Hz instead of ${frequency(midi).toFixed(0)}`);
  }
  expect(faults).toEqual([]);
});
