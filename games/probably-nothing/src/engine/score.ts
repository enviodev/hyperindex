// The music of the rides as numbers: which notes a bar has, and which of them are played while somebody speaks, thinks or
// looks. Nothing here touches the browser, so a test can read every bar, and scripts/play-score.ts can write it to a file.
import { Random } from "./math.ts";
import { notesOf, TUNE_ON_THE_WAY } from "./tune.ts";

export type Part = "ground" | "middle" | "tune";
export type Instrument = "pad" | "bowed" | "bass" | "felt" | "plucked" | "woodenBar" | "tine";
/** Whether somebody speaks, has only just finished, or neither. */
export type Voice = "speaks" | "rests" | "free";

export interface Note {
  /** Eighths from the start of the bar. */
  at: number;
  /** Seconds after that: nobody plays quite evenly. */
  late: number;
  /** Of the scale, from 0. */
  degree: number;
  octave: number;
  eighths: number;
  volume: number;
  plays: Instrument;
  part: Part;
  /** -1 left to 1 right. */
  side: number;
}
/** Where the free playing has got to: eight bars of one half of the tune, and four without it. */
export interface Phrase {
  half: 0 | 1;
  bar: number;
}
export interface Now {
  hall: number;
  /** Halls since the one in which this ride's music changes, less than 0 before it. */
  sinceTurn: number;
  isStanding: boolean;
  voice: Voice;
  /** Null while there is no tune to be played. */
  phrase: Phrase | null;
  /** The hash of the box one is in. */
  seed: string;
}
type Harmony = { chord: number };
export interface Score {
  key: string;
  bpm: number;
  /** In a bar. */
  eighths: number;
  /** MIDI note of the first step of the scale. */
  root: number;
  scale: readonly number[];
  lead: Instrument;
  /** What this ride does with the tune, in words. */
  twist: string;
  /** At most one line in so many is answered with a bar of the tune. None where people lose what they have. */
  answersOneIn: number;
  /** Whoever is interrupted in this hall begins again from the first bar, and doesn't go on from there. */
  startsOver?(hall: number): boolean;
  /** The older songs play on whoever speaks, and are only turned down. */
  listens: boolean;
  /** Of the scenes of the ride, counted from 1: the one with which its music changes. */
  turnsAtScene?: number;
  /** By how much all of it has moved. */
  semitones?(now: Now): number;
  harmony(bar: number, now: Now): Harmony;
  ground(bar: number, now: Now, harmony: Harmony): Note[];
  middle(bar: number, now: Now, harmony: Harmony): Note[];
  tune(now: Now, harmony: Harmony): Note[];
}

export const TUNE_BARS = 8;
export const PHRASE_BARS = 12;
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const PHRYGIAN = [0, 1, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const LYDIAN = [0, 2, 4, 6, 7, 9, 11];

/** Every note that is played in this bar as things are now. */
export function barOf(score: Score, bar: number, now: Now): Note[] {
  const harmony = score.harmony(bar, now);
  const ground = score.ground(bar, now, harmony);
  if (!score.listens) return [...ground, ...score.middle(bar, now, harmony), ...score.tune(now, harmony)];
  if (now.voice === "rests") return ground;
  const middle = score.middle(bar, now, harmony);
  if (now.voice === "speaks") return [...ground, ...middle.filter((_, i) => i % 2 === 0)].map((note) => ({ ...note, volume: note.volume * UNDER_VOICE }));
  if (now.isStanding) return middle;
  return [...ground, ...middle, ...score.tune(now, harmony)];
}
const UNDER_VOICE = 0.6;

export function midiOf(score: Score, { degree, octave }: Pick<Note, "degree" | "octave">, now: Now): number {
  const { length } = score.scale;
  return score.root + score.scale[((degree % length) + length) % length]! + 12 * (Math.floor(degree / length) + octave) + (score.semitones?.(now) ?? 0);
}
export const isInChord = (degree: number, chord: number): boolean => [0, 2, 4].includes((((degree - chord) % 7) + 7) % 7);

/** The steps of a chord from `lowest` upwards, so that one chord goes over into the next without a leap. */
function chordFrom(lowest: number, chord: number, count: number): number[] {
  const found: number[] = [];
  for (let degree = lowest; found.length < count; degree++) if (isInChord(degree, chord)) found.push(degree);
  return found;
}
const isOnBeat = (at: number) => at % 4 === 0;
const unevenly = (bar: number, at: number) => (at === 0 ? 0 : ((bar + at * 3) % 5) * 0.003);

type Figure = readonly [string, string];
/** Which of the figures is played: all of them in turn, in an order of this box's own. */
function figureNow(figures: readonly Figure[], bar: number, seed: string): string {
  const pair = Math.floor(bar / 2);
  const order = new Random(`${seed} ${Math.floor(pair / figures.length)}`).shuffle([...figures.keys()]);
  return figures[order[pair % figures.length]!]![bar % 2]!;
}
interface Playing {
  plays: Instrument;
  part: Part;
  lowest: number;
  octave: number;
  volume: number;
  side?: number;
  /** For a string that is damped before the next one is struck. */
  isShort?: boolean;
}
/** A figure says which notes of the chord are struck, counted from the lowest: "02" is two at once. */
function played(figure: string, bar: number, { chord }: Harmony, { plays, part, lowest, octave, volume, side = 0, isShort = false }: Playing): Note[] {
  const tones = chordFrom(lowest, chord, 5);
  const steps = figure.split(" ");
  return steps.flatMap((step, at) => {
    if (step === ".") return [];
    const next = steps.findIndex((other, i) => i > at && other !== ".");
    const eighths = isShort ? 1 : (next < 0 ? steps.length : next) - at;
    return [...step].map((which) => ({ at, late: unevenly(bar, at), degree: tones[Number(which)]!, octave, eighths, volume: volume * (isOnBeat(at) ? 1.15 : 0.9), plays, part, side }));
  });
}

/** One bar of the tune, the way somebody plays it. */
function sung(melody: string, bar: number, { plays, octave, volume, side = 0 }: Omit<Playing, "part" | "lowest" | "isShort">): Note[] {
  return notesOf(melody).map(({ at, degree, eighths }) => ({ at, late: unevenly(bar, at), degree, octave, eighths, volume: volume * (isOnBeat(at) ? 1.15 : 0.95), plays, part: "tune", side }));
}
const tuneAt = ({ half, bar }: Phrase) => TUNE_ON_THE_WAY[half * TUNE_BARS + bar]!;
/** The tune has chords of its own. After it, four others go round that don't begin with the first: it would be home. After a line the first one waits. */
const under = (wanders: readonly number[], insteadOf: Readonly<Record<number, number>> = {}) => (bar: number, { voice, phrase }: Now): Harmony => {
  if (voice === "rests") return { chord: 0 };
  if (voice === "speaks" || !phrase) return { chord: wanders[bar % wanders.length]! };
  if (phrase.bar >= TUNE_BARS) return { chord: wanders[phrase.bar - TUNE_BARS]! };
  const { chord } = tuneAt(phrase);
  return { chord: insteadOf[chord] ?? chord };
};

// ---- The rides ----

const KNOWS_IT_ALL_FROM = 5;
/** Toy blocks, and somebody who learns a tune on a musical box: a note more of each bar in every hall. */
const genesis: Score = {
  key: "C major", bpm: 96, eighths: 8, root: 60, scale: MAJOR, lead: "tine", twist: "the tune is learnt, a note more in each hall", answersOneIn: 2, listens: true,
  startsOver: (hall) => hall < KNOWS_IT_ALL_FROM,
  harmony: under([5, 3, 1, 4]),
  ground: (bar, _now, harmony) => [
    ...played("0 . . . 2 . . .", bar, harmony, { plays: "woodenBar", part: "ground", lowest: -3, octave: -1, volume: 0.27 }),
    ...played("012 . . . . . . .", bar, harmony, { plays: "pad", part: "ground", lowest: -3, octave: 0, volume: 0.02 }),
  ],
  middle: (bar, { seed }, harmony) => played(figureNow(GENESIS_FIGURES, bar, seed), bar, harmony, { plays: "woodenBar", part: "middle", lowest: -3, octave: 0, volume: 0.17, side: -0.25 }),
  tune({ hall, phrase }) {
    if (!phrase || phrase.bar >= TUNE_BARS) return [];
    const all = sung(tuneAt(phrase).melody, phrase.bar, { plays: "tine", octave: 1, volume: 0.36, side: 0.12 });
    if (hall >= KNOWS_IT_ALL_FROM) return all;
    const known = all.slice(0, hall + 1);
    // While there is room for it, the blocks say it after the musical box.
    const saidAgain = hall < 2 ? known.map((note) => ({ ...note, at: note.at + 4, octave: 0, plays: "woodenBar" as const, volume: note.volume * 0.7, side: -0.25 })) : [];
    return [...known, ...saidAgain].filter(({ at }) => at < 8);
  },
};
const GENESIS_FIGURES: readonly Figure[] = [
  ["0 . 1 . 2 . 1 .", "0 . 1 . 3 . 2 ."],
  [". 1 . 2 . 1 3 .", ". 1 . 2 . 3 . 1"],
  ["0 . . 2 . . 1 .", "3 . . 2 . . 1 ."],
  ["2 1 . 2 . . 1 .", "2 3 . 2 . . 1 2"],
];

/** Where each of the three stands in the queue, and which octave is theirs. */
const QUEUE = [{ side: -0.5, octave: 1, volume: 0.24 }, { side: 0, octave: 0, volume: 0.21 }, { side: 0.5, octave: 1, volume: 0.16 }] as const;
/** Everybody waits for whoever is in front: each says the same a bar after the last. Then there is a second window. */
const kitties: Score = {
  key: "D major", bpm: 112, eighths: 8, root: 62, scale: MAJOR, lead: "plucked", twist: "a round for three, in a queue, until two may play at once", answersOneIn: 3, listens: true, turnsAtScene: 3,
  harmony: under([5, 1, 3, 4]),
  ground: (bar, _now, harmony) => played(bar % 2 ? "0 . . . 2 . 1 ." : "0 . . . 2 . . .", bar, harmony, { plays: "plucked", part: "ground", lowest: -3, octave: -1, volume: 0.34, isShort: true }),
  middle: (bar, { seed }, harmony) => played(figureNow(KITTIES_FIGURES, bar, seed), bar, harmony, { plays: "plucked", part: "middle", lowest: -2, octave: 0, volume: 0.14, side: 0.2, isShort: true }),
  tune({ sinceTurn, phrase }, { chord }) {
    if (!phrase) return [];
    if (sinceTurn >= 0) {
      if (phrase.bar >= TUNE_BARS) return [];
      const [left, , right] = QUEUE;
      const first = sung(tuneAt(phrase).melody, phrase.bar, { ...left, plays: "plucked" });
      return [...first, ...first.map((note) => ({ ...note, degree: chordBelow(note.degree, chord), side: right.side }))];
    }
    return QUEUE.flatMap(({ side, octave, volume }, waits) => {
      const theirs = phrase.bar - waits;
      if (theirs < 0 || theirs >= TUNE_BARS) return [];
      const said = tuneAt({ ...phrase, bar: theirs });
      const moves = nearest(chord - said.chord);
      return sung(said.melody, phrase.bar, { plays: "plucked", octave, volume, side }).map((note) => ({ ...note, degree: note.degree + moves }));
    });
  },
};
const KITTIES_FIGURES: readonly Figure[] = [
  [". . 12 . . . 12 .", ". . 12 . . . 12 3"],
  [". . 12 . . 3 12 .", ". 3 12 . . . 12 ."],
  ["0 . 12 . 0 . 12 .", "0 . 13 . 0 . 12 ."],
  [". 1 . 2 . 3 . 2", ". 3 . 2 . 1 . ."],
];
/** The same step, moved up or down by the shorter way. */
const nearest = (steps: number) => ((((steps + 3) % 7) + 7) % 7) - 3;
const chordBelow = (degree: number, chord: number) => {
  let below = degree - 2;
  while (!isInChord(below, chord)) below--;
  return below;
};

/** One musical box in an empty room, and a bow that holds each note for it. When everybody wants their dollar back, all of it sinks. */
const peg: Score = {
  key: "A minor", bpm: 60, eighths: 8, root: 57, scale: MINOR, lead: "tine", twist: "all of it sinks by a semitone in each hall", answersOneIn: Infinity, listens: true, turnsAtScene: 2,
  semitones: ({ sinceTurn }) => -Math.max(0, sinceTurn + 1),
  harmony: under([5, 3, 0, 4], { 1: 6 }),
  ground: (bar, _now, harmony) => [
    ...played("012 . . . . . . .", bar, harmony, { plays: "pad", part: "ground", lowest: -3, octave: 0, volume: 0.035 }),
    ...played("0 . . . 1 . . .", bar, harmony, { plays: "bass", part: "ground", lowest: -3, octave: 0, volume: 0.15 }),
  ],
  middle: (bar, { seed }, harmony) => played(figureNow(PEG_FIGURES, bar, seed), bar, harmony, { plays: "felt", part: "middle", lowest: -1, octave: 0, volume: 0.07, side: -0.2 }),
  tune({ phrase }) {
    if (!phrase || phrase.bar >= TUNE_BARS) return [];
    const { melody } = tuneAt(phrase);
    return [...sung(melody, phrase.bar, { plays: "tine", octave: 1, volume: 0.27, side: 0.15 }), ...sung(melody, phrase.bar, { plays: "bowed", octave: 0, volume: 0.1, side: 0.15 }).filter(({ eighths }) => eighths > 1)];
  },
};
const PEG_FIGURES: readonly Figure[] = [
  ["0 . 1 . 2 . 1 .", "0 . 2 . 3 . 2 ."],
  ["0 . . 1 . . 2 .", "3 . . 2 . . 1 ."],
  ["3 . 2 . 1 . . .", "3 . . . 2 . 1 ."],
  ["0 . 2 . . . 1 .", "2 . 1 . 0 . . ."],
];

export const SCORES = { genesis, kitties, peg } satisfies Record<string, Score>;

// ---- The songs that the rides have today ----

interface SongOfToday {
  key: string;
  bpm: number;
  root: number;
  scale: readonly number[];
  /** One for every two bars. */
  chords: readonly number[];
  /** Notes in a bar, out of eight. */
  busy: number;
}
/** The tune is the hash of the box: it goes round every two bars, for as long as one is in there. */
function songOfToday({ key, bpm, root, scale, chords, busy }: SongOfToday): Score {
  const chordAt = (step: number) => chords[Math.floor(step / 16) % chords.length]!;
  return {
    key, bpm, eighths: 8, root, scale, lead: "felt", twist: "none", answersOneIn: Infinity, listens: false,
    harmony: (bar) => ({ chord: chordAt(bar * 8) }),
    ground: (bar, _now, { chord }) => {
      const string = (at: number, above: number, volume: number): Note => ({ at, late: 0, degree: chord + above, octave: -1, eighths: 8, volume, plays: "bass", part: "ground", side: 0 });
      if (bar % 2) return busy > 3 ? [string(2, 4, 0.12)] : [];
      return [...[0, 2, 4].map((above): Note => ({ ...string(0, above, 0.05), octave: 0, eighths: 16, plays: "pad" })), string(0, 0, 0.2)];
    },
    middle: (bar, { seed }) => {
      const hex = seed.replace(/^0x/, "");
      return Array.from({ length: 8 }, (_, at): Note[] => {
        const step = bar * 8 + at;
        const digit = parseInt(hex[((step % 16) * 3 + 7) % hex.length] ?? "0", 16);
        if ((digit + step * 3) % 8 >= busy) return [];
        // The last one before a new chord has that chord already.
        const degree = chordAt(step + 1) + [0, 2, 4, 6, 7, 9, 11, 14][digit % 8]!;
        return [{ at, late: digit * 0.0015, degree, octave: 1, eighths: 1, volume: 0.06 + (isOnBeat(at) ? 0.03 : 0), plays: "felt", part: "middle", side: 0 }];
      }).flat();
    },
    tune: () => [],
  };
}
export const SONGS_OF_TODAY = {
  bright: songOfToday({ key: "C lydian", bpm: 96, root: 48, scale: LYDIAN, chords: [0, 4, 1, 5], busy: 4 }),
  silly: songOfToday({ key: "D major", bpm: 112, root: 50, scale: MAJOR, chords: [0, 5, 3, 4], busy: 6 }),
  grand: songOfToday({ key: "G minor", bpm: 104, root: 43, scale: MINOR, chords: [0, 5, 2, 6], busy: 6 }),
  grief: songOfToday({ key: "A minor", bpm: 60, root: 45, scale: MINOR, chords: [0, 5, 3, 4], busy: 2 }),
  engine: songOfToday({ key: "E phrygian", bpm: 100, root: 40, scale: PHRYGIAN, chords: [0, 0, 1, 0], busy: 5 }),
  uneasy: songOfToday({ key: "F sharp phrygian", bpm: 72, root: 42, scale: PHRYGIAN, chords: [0, 1, 0, 6], busy: 2 }),
  together: songOfToday({ key: "C major", bpm: 84, root: 48, scale: MAJOR, chords: [0, 4, 5, 3], busy: 6 }),
} satisfies Record<string, Score>;

// ---- Whoever plays them ----

/** What the band is told in every picture. */
export interface Hears {
  /** It has to be told that somebody "speaks" this long before the first word: `WORDS_COME_AFTER`. It "rests" from the last word on. */
  voice: Voice;
  /** After this line everybody stops, as if they had heard it. */
  bandStops?: boolean;
  isStanding: boolean;
  hall: number;
  seed: string;
}
/** A note with everything that somebody needs to play it. */
export interface Sounding extends Note {
  /** Seconds on the clock that the band was started by. */
  starts: number;
  seconds: number;
  midi: number;
}
/** These parts are silent from there on, with what still rings and what was handed out for later, until their next note is handed out. */
export interface Silence {
  parts: "tune" | "all";
  from: number;
}
export const WORDS_COME_AFTER = 0.1;
/** Seconds from the last word: how soon the tune may answer, and how long nobody plays when the band stops. */
const ANSWERS_AFTER = 0.5;
const STOPS_FOR = 1.2;
const HAIR = 1e-6;

/** Plays a score, and listens. The same calls make the same music, so a ride can be played in a test. */
export class Band {
  private readonly score: Score;
  private readonly turnsAt: number;
  private readonly eighth: number;
  private barStarts: number;
  private step = 0;
  private bar = 0;
  /** As it was when this bar began: a hall or a stop never cuts a bar in two. */
  private inThisBar: Pick<Hears, "isStanding" | "hall" | "seed"> | null = null;
  private phrase: Phrase | null = null;
  /** Where the tune goes on when there is time for it again. */
  private goesOnAt: Phrase = { half: 0, bar: 0 };
  private voice: Voice = "free";
  private stopsAfterThis = false;
  private hasStopped = false;
  private isWaiting = false;
  /** One of the first two lines may be answered already. */
  private linesSinceAnswer = 1;
  private answersFrom: number | null = null;

  /** `scenes` are the halls that have one, in order. */
  constructor(score: Score, { scenes, starts }: { scenes: readonly number[]; starts: number }) {
    this.score = score;
    this.eighth = 30 / score.bpm;
    this.turnsAt = turnOf(score, scenes);
    this.barStarts = starts;
  }

  /** Call every frame. Hands out what begins before `until`, a little ahead of time and each note once. */
  next(now: number, until: number, hears: Hears): { notes: Sounding[]; silence: Silence | null } {
    const silence = this.score.listens ? this.listen(now, hears) : null;
    const notes: Sounding[] = [];
    // A page that was asleep doesn't play what it has missed.
    if (this.nextStarts < now - 0.5) this.beginBar(now + 0.05);
    for (; this.nextStarts < until; this.step++) {
      if (this.step === this.score.eighths) this.beginBar(this.nextStarts);
      if (this.step === 0) this.lookRound(hears);
      this.isWaiting = false;
      notes.push(...this.playStep());
    }
    return { notes, silence };
  }
  private get nextStarts(): number {
    return this.barStarts + this.step * this.eighth;
  }
  private beginBar(starts: number): void {
    this.barStarts = starts;
    this.step = 0;
    this.bar++;
  }
  private listen(now: number, { voice, bandStops = false }: Hears): Silence | null {
    const before = this.voice;
    this.voice = voice;
    if (voice === "speaks") {
      this.stopsAfterThis = bandStops;
      if (before === "speaks") return null;
      this.breakOff();
      this.answersFrom = null;
      // Whoever speaks into the stop has ended it.
      if (this.isWaiting) this.barStarts = this.beatFrom(now + HAIR);
      return { parts: "tune", from: now };
    }
    if (before !== "speaks") return null;
    this.linesSinceAnswer++;
    if (this.stopsAfterThis && !this.hasStopped) {
      this.hasStopped = true;
      const last = this.nextStarts - this.eighth;
      const from = last >= now ? last : this.nextStarts;
      this.beginBar(this.beatFrom(now + STOPS_FOR));
      this.isWaiting = true;
      return { parts: "all", from };
    }
    if (this.linesSinceAnswer >= this.score.answersOneIn) {
      const half = (this.score.eighths / 2) * this.eighth;
      this.answersFrom = this.barStarts + Math.ceil((now + ANSWERS_AFTER - this.barStarts) / half - HAIR) * half;
    }
    return null;
  }
  /** In the middle of a bar. The next time it goes on from the pair of bars that it was in. */
  private breakOff(): void {
    if (!this.phrase) return;
    const { half, bar } = this.phrase;
    if (this.score.startsOver?.(this.inThisBar!.hall)) this.goesOnAt = { half: 0, bar: 0 };
    else if (bar < TUNE_BARS) this.goesOnAt = { half, bar: bar - (bar % 2) };
    else this.goesOnAt = { half: half ? 0 : 1, bar: 0 };
    this.phrase = null;
  }
  private beatFrom(earliest: number): number {
    const beat = 2 * this.eighth;
    return this.barStarts + Math.ceil((earliest - this.barStarts) / beat - HAIR) * beat;
  }
  /** At the start of a bar: where are we, and is it time for the tune? */
  private lookRound({ isStanding, hall, seed }: Hears): void {
    this.inThisBar = { isStanding, hall, seed };
    if (this.voice !== "free" || this.answersFrom !== null || isStanding) return void (this.phrase = null);
    this.phrase = this.goesOnAt;
    const { half, bar } = this.phrase;
    this.goesOnAt = bar + 1 < PHRASE_BARS ? { half, bar: bar + 1 } : { half: half ? 0 : 1, bar: 0 };
  }
  private playStep(): Sounding[] {
    const { score, step, eighth, answersFrom } = this;
    const { isStanding, hall, seed } = this.inThisBar!;
    const now: Now = { hall, sinceTurn: hall - this.turnsAt, isStanding, voice: answersFrom === null || this.voice === "speaks" ? this.voice : "rests", phrase: this.phrase, seed };
    const starts = this.nextStarts;
    const notes = barOf(score, this.bar, now).filter(({ at }) => at === step);
    if (answersFrom !== null && starts > answersFrom - HAIR) {
      const at = Math.round((starts - answersFrom) / eighth);
      const first: Phrase = { half: 0, bar: 0 };
      notes.push(...score.tune({ ...now, voice: "free", phrase: first }, { chord: 0 }).filter((note) => note.at === at));
      this.linesSinceAnswer = 0;
      if (at === score.eighths - 1) {
        this.answersFrom = null;
        // The answer was the first bar, and the tune takes it from there.
        this.goesOnAt = { ...first, bar: 1 };
      }
    }
    return notes.map((note) => ({ ...note, starts: starts + note.late, seconds: note.eighths * eighth, midi: midiOf(score, note, now) }));
  }
}
/** The hall with which the music of a ride changes. */
export const turnOf = ({ turnsAtScene }: Score, scenes: readonly number[]): number => (turnsAtScene === undefined ? Infinity : (scenes[turnsAtScene - 1] ?? Infinity));
