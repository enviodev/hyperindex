// The tune of the room, written down as steps of a scale and not as notes, so that it can be played in any key: 0 is the
// first step, 7 the same an octave up, -1 the one below. A dot goes on with the note before it. Eight eighths to a bar.

export interface TuneBar {
  /** The step of the scale that its chord stands on. */
  readonly chord: number;
  readonly melody: string;
}
const bar = (chord: number, melody: string): TuneBar => ({ chord, melody });

export const TUNE = {
  asks: [
    bar(0, "2 . 4 . 7 . 6 4"), bar(5, "5 . . 4 2 . . ."), bar(3, "3 . 5 . 7 . 5 3"), bar(4, "4 . . 1 . . . ."),
    bar(2, "2 . 4 . 6 . 4 2"), bar(5, "5 . 4 . 2 . 0 ."),
  ],
  goesOn: [bar(1, "1 . 3 . 2 . 1 ."), bar(0, "2 . . . . . -3 .")],
  /** Only in the room, on the first screen and at the very end: on the way it is always missed. */
  comesHome: [bar(4, "1 . 3 . 2 . 1 -1"), bar(0, "0 . . . . . . .")],
  looksAway: [
    bar(3, "5 . . 7 5 . 3 ."), bar(0, "4 . . 7 4 . 2 ."), bar(1, "3 . . 5 3 . 1 ."), bar(5, "2 . . . 0 . 2 ."),
    bar(3, "5 . . 7 8 . 7 ."), bar(2, "6 . . 4 2 . . ."), bar(1, "3 . 2 . 1 . 3 ."), bar(4, "4 . . . . . 1 ."),
  ],
} as const satisfies Record<string, readonly TuneBar[]>;

/** What the room and the first screen play, from the first bar to where it goes round. */
export const TUNE_OF_THE_ROOM: readonly TuneBar[] = [...TUNE.asks, ...TUNE.goesOn, ...TUNE.asks, ...TUNE.comesHome, ...TUNE.looksAway, ...TUNE.asks, ...TUNE.comesHome];
/** What is played on the way: the question, and then the part that looks away. It never comes home. */
export const TUNE_ON_THE_WAY: readonly TuneBar[] = [...TUNE.asks, ...TUNE.goesOn, ...TUNE.looksAway];

export interface MelodyNote {
  /** Eighths from the start of the bar. */
  at: number;
  degree: number;
  eighths: number;
}
export function notesOf(melody: string): MelodyNote[] {
  const steps = melody.split(" ");
  return steps.flatMap((step, at) => {
    if (step === ".") return [];
    const next = steps.findIndex((other, i) => i > at && other !== ".");
    return [{ at, degree: Number(step), eighths: (next < 0 ? steps.length : next) - at }];
  });
}
