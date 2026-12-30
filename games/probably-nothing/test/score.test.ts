// The music of the rides, read note by note: what it has to be so that nobody is annoyed by it. Whether it is lovely, only somebody who hears it can say.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import { AHEAD, type Drive, heardOn, PICTURE } from "../scripts/band-on-a-ride.ts";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { BAND_SOUNDS } from "../src/engine/band-sounds.ts";
import { atOnce } from "../src/engine/in-slices.ts";
import { Random } from "../src/engine/math.ts";
import { barOf, isInChord, midiOf, type Note, type Now, PHRASE_BARS, type Score, SCORES, SONGS_OF_TODAY, type Sounding, TUNE_BARS, turnOf } from "../src/engine/score.ts";
import { drawTheme, musicLevel, THEME_SECONDS } from "../src/engine/theme.ts";
import { TUNE_OF_THE_ROOM } from "../src/engine/tune.ts";
import { sightSpots } from "../src/ride/sights/index.ts";
import { kitties } from "../src/ride/sights/in-kitties.ts";
import { peg } from "../src/ride/sights/in-peg.ts";
import { oneSmallDoor } from "../src/ride/sights/one-small-door.ts";
import { secondWindow } from "../src/ride/sights/queue-of-cats.ts";
import { USUAL } from "../src/settings.ts";
import { voiceKey } from "../src/story/lines.ts";
import { STORY } from "../src/story/script.ts";
import { loudnessOf, onPaper, RATE } from "./heard.ts";

type RideId = keyof typeof SCORES;
const rides = Object.keys(SCORES) as RideId[];
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8"));
const recorded = Object.assign({}, ...Object.values(read<Record<string, object>>("audio/voices.json"))) as Record<string, [start: number, seconds: number]>;
const seedsOf = (id: string) => read<{ blocks: { hash: string }[] }>(`data/level-${id}.json`).blocks.map(({ hash }) => hash);
const scenesOf = (id: string) => sightSpots(id).map(({ hall }) => hall);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const hertzOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// ---- What is there already ----

/** How strong one pitch is in a stretch of sound. */
function strengthOf(samples: Float32Array, rate: number, hertz: number, from: number, count: number): number {
  let [real, imaginary] = [0, 0];
  for (let i = 0; i < count; i++) {
    const [weight, turn] = [1 - Math.cos((2 * Math.PI * i) / count), (2 * Math.PI * hertz * i) / rate];
    real += (samples[from + i] ?? 0) * weight * Math.cos(turn);
    imaginary += (samples[from + i] ?? 0) * weight * Math.sin(turn);
  }
  return (2 * Math.hypot(real, imaginary)) / count;
}

test("the tune that is written down is the one that the room plays, and the room still plays it as it did", () => {
  const { samples, rate } = atOnce(drawTheme());
  const eighth = THEME_SECONDS / TUNE_OF_THE_ROOM.length / 8;
  const window = Math.round(0.1 * rate);
  const [scale, highest] = [[0, 2, 4, 5, 7, 9, 11], 9];
  const midi = (degree: number) => 72 + scale[((degree % 7) + 7) % 7]! + 12 * Math.floor(degree / 7);
  // Struck louder than the box's own low notes, which go along in the same octave.
  const isStruck = (degree: number, at: number) => strengthOf(samples, rate, hertzOf(midi(degree)), at, window) - strengthOf(samples, rate, hertzOf(midi(degree)), at - window, window) > 0.09;
  const heard = TUNE_OF_THE_ROOM.map((_, bar) =>
    Array.from({ length: 8 }, (_, step) => {
      const at = Math.round((bar * 8 + step) * eighth * rate) + 260;
      const struck = Array.from({ length: highest + 4 }, (_, i) => i - 3).filter((degree) => isStruck(degree, at));
      return struck.length ? struck.join("+") : ".";
    }).join(" "),
  );
  expect({ heard, samples: digest([...samples.filter((_, i) => i % 7 === 0)]) }).toEqual({ heard: TUNE_OF_THE_ROOM.map(({ melody }) => melody), samples: "46e2db1062302834" });
});

const HASHES = [...seedsOf("genesis").slice(0, 2), ...seedsOf("peg").slice(3, 5)];
type Struck = [plays: string, midi: number, seconds: number, volume: number];
const inOrder = (struck: Struck[]) => struck.map(([plays, midi, seconds, volume]): Struck => [plays, midi, Number(seconds.toFixed(4)), Number(volume.toFixed(4))]).sort((one, other) => one[2] - other[2] || String(one).localeCompare(String(other)));

/** What the game asks its instruments for today. */
function asTheGamePlaysIt(song: SongId, hash: string, seconds: number): Struck[] {
  const { context, clock } = onPaper();
  // Whoever is loading makes no toys, and none are needed here.
  const audio = new GameAudio(context, { isLoading: true });
  const struck: Struck[] = [];
  Object.assign(audio, {
    piano: (midi: number, at: number, volume: number) => struck.push(["felt", midi, at, volume]),
    string: (midi: number, at: number, volume: number) => struck.push(["bass", midi, at, volume]),
    pad: (midi: number, at: number, _length: number, volume: number) => struck.push(["pad", midi, at, volume]),
  });
  audio.setHash(hash);
  audio.play(song);
  for (; clock.now < seconds + 0.3; clock.now += PICTURE) audio.update();
  return inOrder(struck.map(([plays, midi, at, volume]): Struck => [plays, midi, at - 0.3, volume]).filter(([, , at]) => at < seconds - 0.05));
}
const HERE: Now = { hall: 0, sinceTurn: -Infinity, isStanding: false, voice: "free", phrase: null, seed: "" };
function asItIsWritten(score: Score, hash: string, seconds: number): Struck[] {
  const eighth = 30 / score.bpm;
  const bars = Math.ceil(seconds / eighth / score.eighths);
  const now = { ...HERE, seed: hash };
  const struck = Array.from({ length: bars }, (_, bar) => barOf(score, bar, now).map((note): Struck => [note.plays, midiOf(score, note, now), (bar * score.eighths + note.at) * eighth + note.late, note.volume])).flat();
  return inOrder(struck.filter(([, , at]) => at < seconds - 0.05));
}

test("the songs of today are in the new engine, note for note", () => {
  const SECONDS = 72;
  const songs = Object.entries(SONGS_OF_TODAY) as [keyof typeof SONGS_OF_TODAY, Score][];
  const written = songs.map(([song, score]) => [song, HASHES.map((hash) => asItIsWritten(score, hash, SECONDS))]);
  const played = songs.map(([song]) => [song, HASHES.map((hash) => asTheGamePlaysIt(song, hash, SECONDS))]);
  expect({ written, digest: digest(written) }).toEqual({ written: played, digest: "225dd28ef8180ade" });
});

// ---- The new scores ----

/** Everything that a ride can have to play: each hall, driving and standing, over both halves of the tune and the pauses in between. */
function everyBar(id: RideId): { hall: number; isStanding: boolean; now: Now; chord: number; notes: Note[] }[] {
  const score: Score = SCORES[id];
  return seedsOf(id).slice(0, CHAPTERS.find((chapter) => chapter.id === id)!.boxes.length).flatMap((seed, hall) =>
    [false, true].flatMap((isStanding) =>
      Array.from({ length: 2 * PHRASE_BARS }, (_, bar) => {
        const phrase = isStanding ? null : { half: Math.floor(bar / PHRASE_BARS) as 0 | 1, bar: bar % PHRASE_BARS };
        const now: Now = { hall, sinceTurn: hall - turnOf(score, scenesOf(id)), isStanding, voice: "free", phrase, seed };
        return { hall, isStanding, now, chord: score.harmony(bar, now).chord, notes: barOf(score, bar, now) };
      }),
    ),
  );
}
const NOTES_ON_WHITE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MODES: Record<string, readonly number[]> = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const isStrong = ({ at }: Note) => at % 4 === 0;

test("every note is in the key that the score names, and on the strong beats most of them are in the chord", () => {
  const faults = rides.flatMap((id) => {
    const score: Score = SCORES[id];
    const [tonic, mode] = score.key.split(" ") as [string, string];
    const bars = everyBar(id);
    const outOfKey = bars.flatMap(({ notes, now }) => notes.filter((note) => !MODES[mode]!.includes((((midiOf(score, note, now) - (score.semitones?.(now) ?? 0) - NOTES_ON_WHITE[tonic]!) % 12) + 12) % 12)));
    const strongTune = bars.flatMap(({ notes, chord }) => notes.filter((note) => note.part === "tune" && isStrong(note)).map((note) => isInChord(note.degree, chord)));
    const share = strongTune.filter(Boolean).length / strongTune.length;
    return [...(outOfKey.length ? [`${id}: ${outOfKey.length} notes out of key`] : []), ...(share < 0.8 ? [`${id}: only ${share} of the strong notes of the tune are in the chord`] : [])];
  });
  expect(faults).toEqual([]);
});

test("whoever plays together on a strong beat doesn't rub: at most one time in twenty are two of the tune a step apart", () => {
  const shares = rides.map((id) => {
    const beats = everyBar(id).flatMap(({ notes, now }) => [0, 4].map((at) => notes.filter((note) => note.part === "tune" && note.at === at).map((note) => midiOf(SCORES[id], note, now) % 12)));
    const rubs = beats.filter((pitches) => pitches.some((one) => pitches.some((other) => [1, 2, 10, 11].includes((((one - other) % 12) + 12) % 12))));
    return [id, rubs.length / beats.length] as const;
  });
  expect(shares.filter(([, share]) => share > 0.05)).toEqual([]);
});

test("nothing goes round and round: no two or four bars come three times in a row, and a ride has a dozen different ones", () => {
  const faults = rides.flatMap((id) => {
    const bars = everyBar(id).map(({ hall, isStanding, notes }) => ({ where: `${id} hall ${hall}${isStanding ? " standing" : ""}`, bar: JSON.stringify(notes.map(({ at, degree, octave, plays }) => [at, degree, octave, plays])) }));
    const nags = [2, 4].flatMap((long) => {
      const phrases = bars.map((_, i) => bars.slice(i, i + long).map(({ bar }) => bar).join());
      return bars.filter((_, i) => phrases[i + 2 * long]?.length && phrases[i] === phrases[i + long] && phrases[i] === phrases[i + 2 * long]).map(({ where }) => `${where}: the same ${long} bars three times`);
    });
    const different = new Set(bars.map(({ bar }) => bar)).size;
    return [...nags, ...(different < 12 ? [`${id}: only ${different} different bars`] : [])];
  });
  expect(faults).toEqual([]);
});

test("on the way the tune never comes home: no phrase ends from the seventh step up to the eighth", () => {
  const homecomings = rides.flatMap((id) => {
    const eighths = everyBar(id).flatMap(({ notes, isStanding, hall }, bar) => (isStanding ? [] : notes.filter(({ part }) => part === "tune").map(({ at, degree, octave, side }) => ({ hall, side, at: bar * 8 + at, step: degree + octave * 7 }))));
    return [...new Set(eighths.map(({ side }) => side))].flatMap((voice) => {
      const melody = eighths.filter(({ side }) => side === voice).sort((one, other) => one.at - other.at);
      return melody.filter(({ step, at }, i) => (((step % 7) + 7) % 7) === 0 && melody[i - 1]?.step === step - 1 && (melody[i + 1]?.at ?? Infinity) - at >= 3).map(({ hall }) => `${id} hall ${hall}`);
    });
  });
  expect(homecomings).toEqual([]);
});

test("no two rides sound alike: they differ in at least three of key, tempo, meter, lead and twist", () => {
  const traits = ({ key, bpm, eighths, lead, twist }: Score) => [key, bpm, eighths, lead, twist];
  const alike = rides.flatMap((one, i) => rides.slice(i + 1).filter((other) => traits(SCORES[one]).filter((trait, at) => trait !== traits(SCORES[other])[at]).length < 3).map((other) => `${one} and ${other}`));
  expect(alike).toEqual([]);
});

test("the twist comes with its scene, and is heard", () => {
  const sceneAt = (id: RideId, { sights }: typeof kitties) => sights.find(({ hall }) => hall === turnOf(SCORES[id], scenesOf(id)))?.load;
  const tuneIn = (id: RideId, hall: number, bar: number) => everyBar(id).filter((entry) => entry.hall === hall && !entry.isStanding)[bar]!.notes.filter(({ part, plays }) => part === "tune" && plays !== "woodenBar");
  expect({
    genesisLearns: Array.from({ length: 8 }, (_, hall) => tuneIn("genesis", hall, 0).length),
    kittiesQueue: [0, 1, 2].map((bar) => new Set(tuneIn("kitties", 5, bar).map(({ side }) => side)).size),
    kittiesAtTwoWindows: new Set(tuneIn("kitties", 6, 0).map(({ side }) => side)).size,
    pegSinks: everyBar("peg").filter(({ isStanding }) => !isStanding).filter((_, bar) => bar % (2 * PHRASE_BARS) === 0).map(({ now }) => midiOf(SCORES.peg, { degree: 0, octave: 0 }, now) - SCORES.peg.root + 0),
    isAtItsScene: { kitties: sceneAt("kitties", kitties) === secondWindow, peg: sceneAt("peg", peg) === oneSmallDoor },
  }).toEqual({
    genesisLearns: [1, 2, 3, 4, 5, 5, 5, 5],
    kittiesQueue: [1, 2, 3],
    kittiesAtTwoWindows: 2,
    pegSinks: [0, 0, 0, 0, 0, 0, -1, -2],
    isAtItsScene: { kitties: true, peg: true },
  });
});

// ---- The band listens ----

/** Drives past the lines of every ride, with the lengths that they really have, and now and then a wait. */
function driveThrough(id: (typeof CHAPTERS)[number]["id"], chance: number, bandStopsAt?: number): Drive {
  const random = new Random(`${id} ${chance}`);
  const seeds = seedsOf(id === "dyor" ? "genesis" : id);
  const lines: Drive["lines"][number][] = [];
  const stands: Drive["stands"][number][] = [];
  let now = random.range(0, 6);
  for (const [i, { lines: said }] of STORY[id].ride.entries()) {
    const to = now + said.reduce((sum, line) => sum + recorded[voiceKey(...line)]![1] + 0.35, -0.35);
    lines.push({ from: now, to, ...(i === bandStopsAt ? { bandStops: true } : {}) });
    if (random.chance(0.6)) stands.push({ from: now - 0.5, to: to + random.range(0, 9) });
    // Whoever looks about gets the next one at once.
    now = to + (random.chance(0.25) ? random.range(0.4, 3) : random.range(3.6, 40));
  }
  const seconds = now + 20;
  return { halls: seeds.slice(0, 11).map((seed, hall, { length }) => ({ starts: (seconds * hall) / length, seed })), scenes: scenesOf(id), lines, stands, seconds };
}
const chances = Array.from({ length: 12 }, (_, i) => i);
const drives = CHAPTERS.flatMap(({ id }) => chances.map((chance) => driveThrough(id, chance)));
const starts = (notes: readonly Sounding[]) => notes.map((note) => note.starts);
const holesIn = (notes: readonly Sounding[]) => starts(notes).slice(1).map((at, i) => at - starts(notes)[i]!);

/** At most one line in so many is answered. In genesis it is one in two, or hardly anybody would hear the tune being learnt. */
const ONE_IN: Record<RideId, number> = { genesis: 2, kitties: 3, peg: Infinity };

test("no note of the tune is heard over a voice, hardly one answers, and there is never a hole", () => {
  const results = rides.map((id) => {
    const heard = drives.map((drive) => ({ drive, notes: heardOn(drive, SCORES[id]).notes }));
    const near = (notes: readonly Sounding[], { from, to }: { from: number; to: number }) => notes.filter(({ part, starts }) => part === "tune" && starts > from && starts < to);
    const answered = (drive: Drive, notes: readonly Sounding[]) => drive.lines.filter(({ to }, i) => near(notes, { from: to, to: Math.min(to + 1.9, (drive.lines[i + 1]?.from ?? Infinity) - 0.1) }).length > 0).length;
    return {
      id,
      overAVoice: heard.flatMap(({ drive, notes }) => drive.lines.flatMap(({ from, to }) => near(notes, { from: from - 0.1, to: to + 0.5 }))).length,
      tooManyAnswers: heard.filter(({ drive, notes }) => answered(drive, notes) > Math.ceil(drive.lines.length / ONE_IN[id])).length,
      isEverAnswered: heard.some(({ drive, notes }) => answered(drive, notes) > 0),
      longestHole: Math.max(...heard.flatMap(({ notes }) => holesIn(notes))) <= 4.02,
      hasTune: heard.every(({ notes }) => notes.some(({ part }) => part === "tune")),
    };
  });
  expect(results).toEqual(rides.map((id) => ({ id, overAVoice: 0, tooManyAnswers: 0, isEverAnswered: id !== "peg", longestHole: true, hasTune: true })));
});

test("under a voice there are at most half as many notes as usual, and all of them softer", () => {
  const faults = rides.flatMap((id) => {
    const score: Score = SCORES[id];
    return Array.from({ length: 8 }, (_, bar) => {
      const now: Now = { ...HERE, seed: seedsOf(id)[bar]! };
      const [free, spoken] = [barOf(score, bar, now), barOf(score, bar, { ...now, voice: "speaks" })];
      const [middle, under] = [free, spoken].map((notes) => notes.filter(({ part }) => part === "middle").length) as [number, number];
      const loudest = (notes: Note[]) => Math.max(...notes.filter(({ part }) => part === "ground").map(({ volume }) => volume));
      return under <= Math.ceil(middle / 2) && loudest(spoken) <= loudest(free) * 0.7 && !spoken.some(({ part }) => part === "tune") ? [] : [`${id} bar ${bar}`];
    }).flat();
  });
  expect(faults).toEqual([]);
});

test("when the band stops, nobody plays for a second or so, and all come back on a beat", () => {
  const PHASES = 100;
  // Those of the seven rides that have such a line.
  const tempos = [96, 100, 104, 112];
  const faults = tempos.flatMap((bpm) =>
    Array.from({ length: PHASES }, (_, phase) => {
      const score: Score = { ...SCORES.genesis, bpm };
      const beat = 60 / bpm;
      const to = 12 + (phase / PHASES) * beat;
      const drive: Drive = { halls: [{ starts: 0, seed: seedsOf("genesis")[0]! }], scenes: [], lines: [{ from: 8, to, bandStops: true }], stands: [], seconds: 24 };
      const { notes, silences } = heardOn(drive, score, { picture: 1 / 120 });
      const stop = silences.find(({ parts }) => parts === "all")!.from;
      const before = Math.max(...starts(notes).filter((at) => at < stop));
      const back = Math.min(...starts(notes).filter((at) => at >= stop));
      const offBeat = Math.abs((back - 0.1) / beat - Math.round((back - 0.1) / beat)) * beat;
      const isRight = back - stop >= 0.9 && back - stop <= 1.8 && offBeat < 0.005 && before < stop && stop - to <= beat / 2 + 0.02 && back - to >= 1.2;
      return isRight ? [] : [{ bpm, phase, hole: back - stop, offBeat, after: stop - to }];
    }).flat(),
  );
  expect(faults).toEqual([]);
});

test("the band stops once in a ride, and whoever speaks into the stop ends it", () => {
  const drive: Drive = { halls: [{ starts: 0, seed: "0x1234567" }], scenes: [], lines: [{ from: 5, to: 8, bandStops: true }, { from: 8.6, to: 12 }, { from: 20, to: 23, bandStops: true }], stands: [], seconds: 40 };
  const { notes, silences } = heardOn(drive, SCORES.genesis);
  expect({ stops: silences.filter(({ parts }) => parts === "all").length, playsAgainSoon: starts(notes).some((at) => at > 8.5 && at < 8.5 + 60 / SCORES.genesis.bpm + 0.05), longestHole: Math.max(...holesIn(notes)) < 2.6 }).toEqual({ stops: 1, playsAgainSoon: true, longestHole: true });
});

const inShort = (notes: readonly Sounding[]) => notes.map(({ plays, midi, starts, volume }) => `${plays} ${midi} ${starts.toFixed(3)} ${volume.toFixed(3)}`);
const allScores: [name: string, score: Score][] = [...Object.entries(SCORES), ...Object.entries(SONGS_OF_TODAY)];

test("however far ahead the notes are handed out, the same are heard", () => {
  const faults = allScores.flatMap(([name, score]) =>
    drives.filter((_, i) => i % 13 === 0).flatMap((drive, i) => {
      const [soon, usual, far] = [0.2, 1.2, 4].map((ahead) => inShort(heardOn(drive, score, { ahead }).notes).join());
      return soon === usual && usual === far ? [] : [`${name}, drive ${i}`];
    }),
  );
  expect(faults).toEqual([]);
});

test("a page that stands still while an answer is due only leaves some notes out", () => {
  const faults = allScores.flatMap(([name, score]) =>
    Array.from({ length: 16 }, (_, phase) => {
      const to = 14 + (phase / 16) * (240 / score.bpm);
      const drive: Drive = { halls: [{ starts: 0, seed: HASHES[0]! }], scenes: [], lines: [{ from: 4, to: 6 }, { from: 10, to }], stands: [], seconds: 60 };
      const afterwards = (notes: readonly Sounding[]) => inShort(notes.filter(({ starts }) => starts > to + 3.1)).join();
      const wakesUp = heardOn(drive, score, { standsStill: (second) => second > to + 0.1 && second < to + 3 }).notes;
      const madeUpFor = wakesUp.filter(({ starts }) => starts > to + 0.1 + AHEAD + PICTURE && starts < to + 2.99);
      return afterwards(wakesUp) === afterwards(heardOn(drive, score).notes) && madeUpFor.length === 0 ? [] : [`${name} at ${phase}`];
    }).flat(),
  );
  expect(faults).toEqual([]);
});

test("a chord is never changed under a bar that has begun", () => {
  const faults = (["genesis", "peg"] as const).flatMap((id) =>
    drives.filter((_, i) => i % 13 === 0).flatMap((drive) => {
      // An answer may, for it brings its own.
      const ground = heardOn({ ...drive, stands: [] }, { ...SCORES[id], answersOneIn: Infinity }).notes.filter(({ part }) => part === "ground");
      let chord: number[] = [];
      const stepOf = ({ degree }: Note) => ((degree % 7) + 7) % 7;
      return ground.flatMap((note) => {
        if (note.plays === "pad") chord = ground.filter(({ plays, starts }) => plays === "pad" && starts === note.starts).map(stepOf);
        return note.at > 0 && !chord.includes(stepOf(note)) ? [`${id} at ${note.starts.toFixed(1)}`] : [];
      });
    }),
  );
  expect(faults).toEqual([]);
});

test("the songs of today leave out their tune from the first word to half a second after the last, and nothing else changes", () => {
  const drive: Drive = { halls: [{ starts: 0, seed: HASHES[0]! }], scenes: [], lines: [{ from: 10.4, to: 15.1 }, { from: 30, to: 31 }], stands: [{ from: 12, to: 20 }], seconds: 45 };
  const faults = Object.entries(SONGS_OF_TODAY).filter(([, score]) => {
    const undisturbed = heardOn({ ...drive, lines: [] }, score).notes;
    const wanted = undisturbed.filter(({ part, starts }) => part !== "tune" || !drive.lines.some(({ from, to }) => starts > from - 0.12 && starts < to + 0.53));
    return inShort(heardOn(drive, score).notes).join() !== inShort(wanted).join();
  });
  expect(faults.map(([song]) => song)).toEqual([]);
});

test("a wagon that stands hears one instrument, and when it goes on so does the tune", () => {
  const drive: Drive = { halls: [{ starts: 0, seed: "0x1234567" }], scenes: [], lines: [], stands: [{ from: 10, to: 30 }], seconds: 45 };
  const heard = rides.map((id) => {
    const { notes } = heardOn(drive, SCORES[id]);
    const bar = (30 / SCORES[id].bpm) * 8;
    const tune = notes.filter(({ part }) => part === "tune");
    return { id, instruments: new Set(notes.filter(({ starts }) => starts > 10 + bar && starts < 30).map(({ plays, part }) => `${part} ${plays}`)).size, waits: tune.some(({ starts }) => starts > 10 + bar && starts < 30), goesOn: tune.some(({ starts }) => starts > 30 && starts < 30 + bar * 5.1) };
  });
  expect(heard).toEqual(rides.map((id) => ({ id, instruments: 1, waits: false, goesOn: true })));
});

test("whoever is interrupted goes on where they were, and only somebody who still learns it begins again", () => {
  // Free from the start for two bars and a bit, then again after a short line.
  const firstBars = rides.map((id) => {
    const bar = (30 / SCORES[id].bpm) * 8;
    const line = { from: 0.1 + bar * 2.5, to: 0.1 + bar * 2.5 + 2 };
    const drive: Drive = { halls: [{ starts: 0, seed: "0x1234567" }], scenes: [], lines: [line], stands: [], seconds: 40 };
    const lead = heardOn(drive, SCORES[id]).notes.filter(({ part, plays, side }) => part === "tune" && plays === SCORES[id].lead && side === (id === "kitties" ? -0.5 : side));
    return { id, first: lead[0]!.degree, next: lead.find(({ starts }) => starts > line.to + 3.5)!.degree };
  });
  // The first note of the first bar is 2, that of the second 5 and that of the third 3.
  expect(firstBars).toEqual([{ id: "genesis", first: 2, next: 5 }, { id: "kitties", first: 2, next: 3 }, { id: "peg", first: 2, next: 3 }]);
});

// ---- What they play on ----

test("every instrument is in tune, loud enough, and begins and ends without a crack", () => {
  const pitchesOf = (plays: string) => [...new Set(rides.flatMap((id) => everyBar(id).flatMap(({ notes, now }) => notes.filter((note) => note.plays === plays).map((note) => midiOf(SCORES[id], note, now)))))];
  const faults = Object.entries(BAND_SOUNDS).flatMap(([plays, draws]) => {
    const all = pitchesOf(plays).sort((one, other) => one - other);
    return [all[0]!, all[Math.floor(all.length / 2)]!, all.at(-1)!].flatMap((midi) => {
      const samples = draws(RATE, hertzOf(midi), 1.2);
      const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
      const from = Math.round(0.02 * RATE);
      const count = Math.min(samples.length - from, Math.round(1.2 * RATE));
      const cents = Array.from({ length: 81 }, (_, i) => i - 40);
      const loudest = cents.reduce((best, cent) => {
        const strength = strengthOf(samples, RATE, hertzOf(midi + cent / 100), from, count);
        return strength > best.strength ? { cent, strength } : best;
      }, { cent: 0, strength: 0 });
      return Math.abs(loudest.cent) <= 8 && peak > 0.7 && peak < 0.9 && Math.abs(samples[0]!) < 0.02 && Math.abs(samples.at(-1)!) < 0.001 ? [] : [{ plays, midi, cents: loudest.cent, peak, first: samples[0], last: samples.at(-1) }];
    });
  });
  expect(faults).toEqual([]);
});

test("every pitch can be heard on a telephone, whose loudspeaker is silent below 120 hertz", () => {
  const low = rides.flatMap((id) => everyBar(id).flatMap(({ notes, now }) => notes.filter((note) => hertzOf(midiOf(SCORES[id], note, now)) < 120 && note.part !== "ground").map(({ plays }) => `${id} ${plays}`)));
  expect(new Set(low)).toEqual(new Set());
});

// ---- How loud it is ----

/** In the middle of the room, where both loudspeakers have all of it to the same amount. */
function loudness(notes: readonly Sounding[], from: number, to: number): number {
  const samples = new Float32Array(Math.round((to - from) * RATE));
  for (const { plays, midi, seconds, starts, volume } of notes) {
    const tone = toneOf(plays, midi, seconds);
    const at = Math.round((starts - from) * RATE);
    for (let i = Math.max(0, -at); i < tone.length && at + i < samples.length; i++) samples[at + i]! += tone[i]! * volume * musicLevel(USUAL.music);
  }
  return loudnessOf([samples]).whole;
}
const tones = new Map<string, Float32Array>();
function toneOf(plays: Sounding["plays"], midi: number, seconds: number): Float32Array {
  const key = `${plays} ${midi} ${seconds}`;
  const tone = tones.get(key) ?? BAND_SOUNDS[plays](RATE, hertzOf(midi), seconds);
  tones.set(key, tone);
  return tone;
}

test("it makes room for a voice, no ride is louder than another, and the tune stands out", () => {
  const drive = (id: RideId): Drive => ({ halls: seedsOf(id).slice(0, 6).map((seed, hall) => ({ starts: hall * 0.01, seed })), scenes: scenesOf(id), lines: [{ from: 40, to: 60 }], stands: [], seconds: 60 });
  const loud = rides.map((id) => {
    const { notes } = heardOn(drive(id), SCORES[id]);
    const phrase = (30 / SCORES[id].bpm) * 8 * TUNE_BARS;
    const of = (part: Note["part"]) => loudness(notes.filter((note) => note.part === part), 0.1, 0.1 + phrase);
    return { id, all: loudness(notes, 0.1, 0.1 + phrase), tuneOverMiddle: of("tune") - of("middle"), tuneOverGround: of("tune") - of("ground"), underAVoice: loudness(notes, 44, 60) };
  });
  expect(loud.filter(({ all, tuneOverMiddle, tuneOverGround, underAVoice }) => all < -32 || all > -28 || tuneOverMiddle < 3 || tuneOverGround < 1 || underAVoice > -35 || underAVoice < -42)).toEqual([]);
});
