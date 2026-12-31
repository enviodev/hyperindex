// What the toys do is in the key of the band: how fast each sound has to be played for that. Numbers only.

export interface Key {
  /** MIDI note of the tonic. */
  root: number;
  /** Semitones above it. */
  scale: readonly number[];
}
export const MINOR = [0, 2, 3, 5, 7, 8, 10];
export const PHRYGIAN = [0, 1, 3, 5, 7, 8, 10];
export const MAJOR = [0, 2, 4, 5, 7, 9, 11];
export const LYDIAN = [0, 2, 4, 6, 7, 9, 11];

export const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const semitonesOf = (ratio: number) => 12 * Math.log2(ratio);
const ratioOf = (semitones: number) => 2 ** (semitones / 12);

/** The notes that one hears in each, in hertz, played as it was made. Whatever isn't in here is a thing and not a note: a telephone, a horn, a spring, a duck, a cork, a knock on a floor. */
export const NOTES_IN = {
  toot: [622, 784],
  plate: [880, 1318, 1760],
  bell: [1568, 4704],
  brass: [930, 2790],
  tock: [1180],
  hum: [185],
} as const satisfies Record<string, readonly number[]>;
export type TunedSound = keyof typeof NOTES_IN;

/** Cents that a note may be off. Trained ears need about ten to notice in a short one. */
const NEAR_ENOUGH = 9;
/** Semitones. */
const STEP = 0.1;
/** Semitones either way: there is a place for every sound within two of them in every key, and further off it would sound like another thing. */
const REACH = 3;

/** Cents from a note to the nearest one of the key. */
export function centsOff(hertz: number, { root, scale }: Key): number {
  const above = (((semitonesOf(hertz / frequency(root)) % 12) + 12) % 12) * 100;
  return Math.min(...scale.map((step) => Math.min(Math.abs(above - step * 100), 1200 - Math.abs(above - step * 100))));
}
/** How fast to play a sound so that each of its notes is in the key: the rate nearest to `near`, and of two that are equally near the one that is more in tune. */
export function tuning(notes: readonly number[], key: Key, near = 1): number {
  const offAt = (semitones: number) => Math.max(...notes.map((hertz) => centsOff(hertz * near * ratioOf(semitones), key)));
  for (let away = 0; away <= REACH / STEP; away++) {
    const [best] = [away * STEP, -away * STEP].map((semitones) => ({ semitones, off: offAt(semitones) })).sort((one, other) => one.off - other.off);
    if (best!.off > NEAR_ENOUGH) continue;
    // A hair further on it may be right in the middle of the note.
    const [further] = [best!, { semitones: best!.semitones + Math.sign(best!.semitones) * STEP, off: offAt(best!.semitones + Math.sign(best!.semitones) * STEP) }].sort((one, other) => one.off - other.off);
    return near * ratioOf(further!.semitones);
  }
  return near;
}

/** The five notes of a key that never quarrel, in semitones above the tonic. */
const fiveOf = ({ scale }: Key) => (scale.includes(3) ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9]);
/** How fast to play a sound of one note for the note that is `step` of the five above the one nearest to its own. */
function climbs(hertz: number, key: Key): (step: number) => number {
  const five = fiveOf(key);
  const midi = (nth: number) => key.root + five[((nth % 5) + 5) % 5]! + 12 * Math.floor(nth / 5);
  const own = 69 + semitonesOf(hertz / 440);
  let first = 0;
  while (Math.abs(midi(first + 1) - own) < Math.abs(midi(first) - own)) first++;
  return (step) => frequency(midi(first + step)) / hertz;
}

/** Root three times, the fourth, the second and the fifth: which toots, in semitones above the first. Where the whistle doesn't fit there it takes the nearest place where it does. */
const FANFARE = [0, 0, 0, 5, 2, 7];

/** How fast everything is played in one key. */
export interface Tuned {
  rates: Readonly<Record<TunedSound, number>>;
  tock: (step: number) => number;
  fanfare: readonly number[];
}
export function inTuneWith(key: Key): Tuned {
  const rates = Object.fromEntries(Object.entries(NOTES_IN).map(([sound, notes]) => [sound, tuning(notes, key)])) as Record<TunedSound, number>;
  const tock = climbs(NOTES_IN.tock[0], key);
  return { rates: { ...rates, tock: tock(0) }, tock, fanfare: FANFARE.map((semitones) => tuning(NOTES_IN.toot, key, rates.toot * ratioOf(semitones))) };
}
