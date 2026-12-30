// The page may stand still while a ride loads or a phone gasps. The tune goes on, and gives way when somebody speaks.
import { expect, test } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { goOnPaper, hear, onPaper, type Paper, type PaperNode, peakOf, RATE, shareOf, whyNothingIsHeard } from "./heard.ts";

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
/** 60 decibels less: nobody hears it any more. */
const NOTHING = 10 ** (-60 / 20);
const GIVES_WAY = 0.15;
const SPEAKS = 1.5;

test("the tune gives way as soon as somebody speaks, though more than a second of it was planned, and comes back once they have spoken", () => {
  const faults: string[] = [];
  let planned = 0;
  for (const song of SONGS) {
    for (let phase = 0; phase < PHASES; phase++) {
      const { paper, audio } = openPaper();
      const begins = 1 + eighthOf(song) * phase;
      // The slow songs play two notes in two bars, and then the same again.
      const goesOnFor = 0.5 + eighthOf(song) * 17;
      audio.play(song);
      goOnPaper(paper, audio, begins + SPEAKS + goesOnFor, (at) => at(begins, () => audio.speak(audio.context.createBuffer(1, 2000, 1000), 0, SPEAKS, "radio", 0)));
      const tune = paper.sources.filter(isOfTheTune);
      const isHeard = (from: number, to: number) => tune.some((note) => steps(from, to, 0.05).some((second) => second >= note.startsAt! && second < note.stopsAt && shareOf(note, second) > NOTHING));
      if (tune.some(({ startsAt }) => startsAt! >= begins && startsAt! < begins + SPEAKS)) planned++;
      if (isHeard(begins + 1 / 30 + GIVES_WAY, begins + SPEAKS)) faults.push(`${song} at ${phase}: goes on over the voice`);
      if (!isHeard(begins + SPEAKS + 0.5, begins + SPEAKS + goesOnFor)) faults.push(`${song} at ${phase}: doesn't come back`);
    }
  }
  expect({ faults, wereNotesTakenBack: planned > (SONGS.length * PHASES) / 2 }).toEqual({ faults: [], wereNotesTakenBack: true });
}, 60_000);

test("the musical box gives way with the tune, and has no note of it twice, however short the word was", async () => {
  const { paper, audio } = openPaper();
  await audio.whenToysSound;
  audio.musicBox(1);
  const faults: string[] = [];
  for (const song of SONGS) {
    for (let phase = 0; phase < PHASES; phase++) {
      const [begins, says] = [1 + eighthOf(song) * phase, 0.3];
      const from = paper.clock.now;
      paper.sources.length = 0;
      audio.play(song);
      goOnPaper(paper, audio, begins + 1 + eighthOf(song) * 17, (at) => at(begins, () => audio.speak(audio.context.createBuffer(1, 1000, 1000), 0, says, "intercom", 0)));
      const isTine = ({ kind, stopsAt }: PaperNode) => kind === "BufferSource" && stopsAt === Infinity;
      const heard = paper.sources.filter((note) => isTine(note) && shareOf(note, note.startsAt! + 0.001) > NOTHING).map(({ startsAt }) => startsAt! - from);
      if (heard.length === 0) faults.push(`${song} at ${phase}: silent`);
      if (new Set(heard.map((second) => second.toFixed(3))).size < heard.length) faults.push(`${song} at ${phase}: some twice`);
      if (heard.some((second) => second > begins + 1 / 30 + GIVES_WAY && second < begins + says)) faults.push(`${song} at ${phase}: goes on over the voice`);
      audio.stop();
    }
  }
  expect(faults).toEqual([]);
}, 60_000);

test.skipIf(whyNothingIsHeard)("the tune gives way in what comes out of the speakers", async () => {
  const each = 4;
  const heard = await hear(GameAudio, SONGS.length * each, (audio, at) => {
    audio.setVolume(1, 1, 1);
    audio.setHash(HASH);
    for (const [i, song] of SONGS.entries()) {
      at(i * each, () => audio.play(song));
      at(i * each + 2, () => audio.speak(audio.context.createBuffer(1, 2 * RATE, RATE), 0, SPEAKS, "intercom", 0));
    }
  }, { isDry: true, without: ["triangle", "sawtooth"] });
  const faults = SONGS.flatMap((song, i) => {
    const spoken = i * each + 2 + 1 / 30;
    const [before, meanwhile] = [peakOf(heard, spoken - 1.6, spoken), peakOf(heard, spoken + GIVES_WAY, spoken + SPEAKS)];
    return before > -45 && meanwhile < -60 ? [] : [`${song}: ${before.toFixed(0)} dB before, ${meanwhile.toFixed(0)} dB meanwhile`];
  });
  expect(faults).toEqual([]);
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
