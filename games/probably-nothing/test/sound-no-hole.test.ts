// The page may stand still while a ride loads or a phone gasps. The tune goes on, and only gets softer when somebody speaks.
import { expect, test } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { goOnPaper, hear, onPaper, type Paper, type PaperNode, peakOf, RATE, whyNothingIsHeard } from "./heard.ts";

const TEMPO = { bright: 96, silly: 112, grand: 104, grief: 60, engine: 100, uneasy: 72, together: 84 } as const satisfies Partial<Record<SongId, number>>;
const SONGS = Object.keys(TEMPO) as (keyof typeof TEMPO)[];
const HASH = "0x9b1a7c30e5f2d4c8b6a19e3f7d5c2b4a68091f3e";
/** Seconds until a song that is asked for begins, and how many times of its bar something happens at. */
const BEGINS = 0.3;
const PHASES = 16;
const eighthOf = (song: keyof typeof TEMPO) => 30 / TEMPO[song];

function openPaper(): { paper: Paper; audio: GameAudio } {
  const paper = onPaper();
  // Whoever is loading makes no toys, and none are needed here.
  const audio = new GameAudio(paper.context, { isLoading: true });
  audio.setHash(HASH);
  audio.isLoading = false;
  return { paper, audio };
}
const hertzOf = (note: PaperNode) => note.setting("frequency").valueAt(note.startsAt!);
/** Every note once, by its lowest partial: what it is and when, counted from the song's beginning, in tenths of a millisecond. */
const notesOf = (paper: Paper, from: number): [note: string, at: number][] => paper.sources.filter(({ kind, startsAt }) => kind === "Oscillator" && startsAt! >= from).map((note) => [`${note.type} ${hertzOf(note).toFixed(1)} ${note.setting("detune").value}`, Math.round((note.startsAt! - from) * 1e4)]);

interface Pause {
  at: number;
  seconds: number;
}
/** Plays a song for as long as asked. Notes are dropped from the paper before that. */
function playWith(world: ReturnType<typeof openPaper>, song: SongId, seconds: number, pause: Pause | null, isLoading = false): [string, number][] {
  const { paper, audio } = world;
  audio.stop();
  paper.sources.length = 0;
  const from = paper.clock.now + BEGINS;
  audio.play(song);
  goOnPaper(paper, audio, seconds + BEGINS, (at) => {
    if (isLoading && pause) at(pause.at - 0.1, () => (audio.isLoading = true));
  }, (second) => pause !== null && second >= pause.at && second < pause.at + pause.seconds);
  audio.isLoading = false;
  return notesOf(paper, from);
}
const steps = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

/** For how many pauses something is missing, or there twice. */
function faultsWith(pauses: readonly number[], isLoading: boolean): Record<string, number> {
  const world = openPaper();
  const found: Record<string, number> = { missed: 0, doubled: 0 };
  for (const song of SONGS) {
    const last = 1 + eighthOf(song) * PHASES + pauses.at(-1)! + 0.5;
    const even = playWith(world, song, last, null);
    for (const pause of pauses) {
      for (let phase = 0; phase < PHASES; phase++) {
        const at = 1 + eighthOf(song) * phase;
        const until = (at + pause + 0.5) * 1e4;
        const count = (notes: [string, number][]) => {
          const counts = new Map<string, number>();
          for (const [name, when] of notes) if (when < until) counts.set(`${name} ${when}`, (counts.get(`${name} ${when}`) ?? 0) + 1);
          return counts;
        };
        const [wanted, heard] = [count(even), count(playWith(world, song, at + pause + 0.6, { at, seconds: pause }, isLoading))];
        for (const [name, times] of wanted) if ((heard.get(name) ?? 0) < times) found["missed"]!++;
        for (const [name, times] of heard) if (times > (wanted.get(name) ?? 0)) found["doubled"]!++;
      }
    }
  }
  return found;
}

test("a page that stands still for up to a second leaves no hole in the tune and piles nothing up, and none for 3.5 seconds while a place loads", () => {
  expect({ onTheWay: faultsWith(steps(0, 1, 0.05), false), loading: faultsWith(steps(0, 3.5, 0.25), true) }).toEqual({ onTheWay: { missed: 0, doubled: 0 }, loading: { missed: 0, doubled: 0 } });
}, 120_000);

test("after a longer pause the beat is where it was, and nothing is made up for", () => {
  const world = openPaper();
  const faults = SONGS.flatMap((song) =>
    [1.5, 4, 9.7, 30].flatMap((seconds) => {
      const even = new Set(playWith(world, song, 45, null).map((note) => note.join(" ")));
      const heard = playWith(world, song, 45, { at: 2.03, seconds });
      const strange = heard.filter((note) => !even.has(note.join(" "))).length;
      const twice = heard.length - new Set(heard.map((note) => note.join(" "))).size;
      const after = heard.filter(([, at]) => at > (2.03 + seconds) * 1e4).length;
      return strange || twice || !after ? [`${song}, ${seconds} s: ${strange} where there were none, ${twice} twice, ${after} afterwards`] : [];
    }),
  );
  expect(faults).toEqual([]);
}, 60_000);

/** The tune is made of sines, and the ground under it of anything but. */
const isOfTheTune = ({ kind, type }: PaperNode) => kind === "Oscillator" && type === "sine";
const SPEAKS = 1.5;

test("the tune goes on under a voice, without a hole and with no note twice, on the musical box too", async () => {
  const faults: string[] = [];
  for (const level of [0, 1]) {
    const { paper, audio } = openPaper();
    await audio.whenToysSound;
    audio.musicBox(level);
    const sung = (song: SongId, speaksAt: number | null) => {
      const from = paper.clock.now;
      paper.sources.length = 0;
      audio.play(song);
      const voices = new Set<PaperNode>();
      goOnPaper(paper, audio, 7, (at) => {
        if (speaksAt !== null) at(speaksAt, () => {
          const before = new Set(paper.sources);
          audio.speak(audio.context.createBuffer(1, 2000, 1000), 0, SPEAKS, "intercom", 0);
          for (const node of paper.sources) if (!before.has(node)) voices.add(node);
        });
      });
      audio.stop();
      // What was in already when the song before this was put away isn't a part of it.
      return paper.sources.filter((node) => !voices.has(node)).map(({ kind, startsAt }) => ({ kind, at: startsAt! - from })).toSorted((one, other) => one.kind.localeCompare(other.kind) || one.at - other.at);
    };
    for (const song of SONGS) for (let phase = 0; phase < PHASES; phase += 3) {
      const [even, spoken] = [sung(song, null), sung(song, 1 + eighthOf(song) * phase)];
      if (even.length === 0 || even.length !== spoken.length || even.some(({ kind, at }, i) => kind !== spoken[i]!.kind || Math.abs(at - spoken[i]!.at) > 1e-3)) faults.push(`${song} at ${phase}, musical box ${level}`);
    }
  }
  expect(faults).toEqual([]);
}, 60_000);

test.skipIf(whyNothingIsHeard)("the song is softer under a voice, and never gone", async () => {
  const each = 4;
  const songs = (speaks: boolean) => hear(GameAudio, SONGS.length * each, (audio, at) => {
    audio.setVolume(1, 1, 1);
    audio.setHash(HASH);
    for (const [i, song] of SONGS.entries()) {
      at(i * each, () => audio.play(song));
      if (speaks) at(i * each + 1.5, () => audio.speak(audio.context.createBuffer(1, 2 * RATE, RATE), 0, SPEAKS, "intercom", 0));
    }
  }, { isDry: true });
  const [alone, under] = [await songs(false), await songs(true)];
  const softer = SONGS.map((_, i) => {
    const [from, to] = [i * each + 2, i * each + 1.5 + SPEAKS];
    return Math.round(peakOf(under, from, to) - peakOf(alone, from, to));
  });
  // 0.42 is 7.5 dB.
  expect({ softer, wanted: softer.every((decibels) => decibels <= -6 && decibels >= -9) }).toEqual({ softer, wanted: true });
}, 60_000);

test.skipIf(whyNothingIsHeard)("long after a voice the song is as loud as it was before", async () => {
  const [speaks, seconds] = [8, 28];
  const heard = await hear(GameAudio, seconds, (audio, at) => {
    audio.setVolume(1, 1, 1);
    audio.setHash(HASH);
    audio.play("bright");
    at(speaks, () => audio.speak(audio.context.createBuffer(1, 2 * RATE, RATE), 0, SPEAKS, "radio", 0));
  });
  // The duck has let go of the music five seconds after the last word.
  const louder = peakOf(heard, speaks + SPEAKS + 4, seconds) - peakOf(heard, 0, speaks);
  expect(Math.abs(louder)).toBeLessThan(3);
}, 60_000);

test("every note belongs to the chord of its own bar, and so does the note of a lamp", () => {
  const wrong: string[] = [];
  let notes = 0;
  for (const song of SONGS) {
    const { paper, audio } = openPaper();
    // Then all that the tune plays is the first note of the chord, an octave above the lowest of the pad.
    audio.setHash("0x0");
    const eighth = eighthOf(song);
    const lamps: { second: number; from: number }[] = [];
    audio.play(song);
    goOnPaper(paper, audio, 64 * eighth, (at) => {
      for (let step = 0; step < 63; step++) {
        at(BEGINS + (step + 0.6) * eighth, () => {
          lamps.push({ second: paper.clock.now, from: paper.sources.length });
          audio.read(0);
        });
      }
    });
    const read = new Set(lamps.map(({ from }) => paper.sources[from]!));
    const pads = paper.sources.filter(({ type }) => type === "sawtooth");
    const rootAt = (second: number) => {
      const bar = Math.floor((second - BEGINS) / eighth / 16 + 1e-6);
      return Math.min(...pads.filter(({ startsAt }) => Math.floor((startsAt! - BEGINS) / eighth / 16 + 1e-6) === bar).map(hertzOf));
    };
    // The first partial of each: the others are a little sharp, and a lamp's come right after its own first.
    const ofALamp = new Set([...read].flatMap((note) => paper.sources.slice(paper.sources.indexOf(note), paper.sources.indexOf(note) + 4)));
    const tune = paper.sources.filter((note) => isOfTheTune(note) && !ofALamp.has(note)).filter((_, i) => i % 4 === 0);
    for (const [name, among, octaves] of [["tune", tune, 2], ["lamp", [...read], 4]] as const) {
      for (const note of among) {
        notes++;
        const step = Math.round((note.startsAt! - BEGINS) / eighth);
        if (Math.abs(hertzOf(note) / rootAt(note.startsAt!) - octaves) > 1e-6) wrong.push(`${song}, ${name}, step ${step}`);
      }
    }
  }
  expect({ wrong, areThereMany: notes > 63 * SONGS.length }).toEqual({ wrong: [], areThereMany: true });
}, 60_000);
