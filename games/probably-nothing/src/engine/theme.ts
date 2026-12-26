// The tune of the first screen and of the room that it stands in: a musical box, on a slow bed of strings. It is worked out
// as numbers once and then goes round by itself, so that it plays on while the page is too busy to put in the next note.

const RATE = 22050;
const BEATS_A_MINUTE = 84;
/** Seconds of half a beat. */
const STEP = 30 / BEATS_A_MINUTE;
const STEPS_IN_BAR = 8;
const RINGS = 2.2;

const NOTES = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 } as const;
const midi = (name: string) => 12 * (Number(name[1]) + 1) + NOTES[name[0] as keyof typeof NOTES];

type Bar = readonly [chord: keyof typeof CHORDS, melody: string];
const CHORDS = {
  C: ["c3", "g3", "e4"], Am: ["a2", "e3", "c4"], F: ["f2", "c3", "a3"], G: ["g2", "d3", "b3"], Em: ["e3", "b3", "g4"], Dm: ["d3", "a3", "f4"],
} as const;
const ASKS: readonly Bar[] = [
  ["C", "e5 . g5 . c6 . b5 g5"], ["Am", "a5 . . g5 e5 . . ."], ["F", "f5 . a5 . c6 . a5 f5"], ["G", "g5 . . d5 . . . ."],
  ["Em", "e5 . g5 . b5 . g5 e5"], ["Am", "a5 . g5 . e5 . c5 ."],
];
const GOES_ON: readonly Bar[] = [["Dm", "d5 . f5 . e5 . d5 ."], ["C", "e5 . . . . . g4 ."]];
const COMES_HOME: readonly Bar[] = [["G", "d5 . f5 . e5 . d5 b4"], ["C", "c5 . . . . . . ."]];
const LOOKS_AWAY: readonly Bar[] = [
  ["F", "a5 . . c6 a5 . f5 ."], ["C", "g5 . . c6 g5 . e5 ."], ["Dm", "f5 . . a5 f5 . d5 ."], ["Am", "e5 . . . c5 . e5 ."],
  ["F", "a5 . . c6 d6 . c6 ."], ["Em", "b5 . . g5 e5 . . ."], ["Dm", "f5 . e5 . d5 . f5 ."], ["G", "g5 . . . . . d5 ."],
];
const BARS: readonly Bar[] = [...ASKS, ...GOES_ON, ...ASKS, ...COMES_HOME, ...LOOKS_AWAY, ...ASKS, ...COMES_HOME];
/** Seconds until it begins again. */
export const THEME_SECONDS = BARS.length * STEPS_IN_BAR * STEP;

const frequencyOf = (note: number) => 440 * 2 ** ((note - 69) / 12);

/** A steel tongue, plucked. */
function tongue(hertz: number): Float32Array {
  const samples = new Float32Array(Math.round(RINGS * RATE));
  for (const [ratio, share, ring] of [[1, 1, 0.62], [2, 0.2, 0.3], [6.27, 0.07, 0.035]] as const) {
    if (hertz * ratio > RATE / 2.2) continue;
    // A sine that dies away, each number out of the two before it: there are too many for asking the sine every time.
    const [turn, shrinks] = [(2 * Math.PI * hertz * ratio) / RATE, Math.exp(-1 / RATE / ring)];
    const [once, twice] = [2 * shrinks * Math.cos(turn), -shrinks * shrinks];
    let [last, before] = [0, -Math.sin(turn) * share / shrinks];
    for (let i = 0; i < samples.length; i++) {
      samples[i]! += last;
      [last, before] = [once * last + twice * before, last];
    }
  }
  // It ends in nothing, and doesn't begin with a crack.
  const fades = RATE * 0.2;
  for (let i = 0; i < fades; i++) samples[samples.length - 1 - i]! *= i / fades;
  return samples;
}

/** Strings under one bar and into the next. */
function bowed(notes: readonly number[]): Float32Array {
  const samples = new Float32Array(Math.round((STEPS_IN_BAR * STEP + 0.7) * RATE));
  for (const note of notes) {
    const turn = (2 * Math.PI * frequencyOf(note)) / RATE;
    for (let i = 0; i < samples.length; i++) samples[i]! += (Math.sin(turn * i) + 0.3 * Math.sin(turn * 2.003 * i)) * 0.03 * Math.sin((Math.PI * i) / samples.length) ** 2;
  }
  return samples;
}

/** The whole tune and the beginning again, over what still rings of the end: from `loopStart` to `loopEnd` it goes round without a seam. */
export function drawTheme(): { samples: Float32Array<ArrayBuffer>; rate: number; loopStart: number; loopEnd: number } {
  const overlap = 3;
  const samples = new Float32Array(Math.round((THEME_SECONDS + overlap) * RATE));
  const tongues = new Map<number, Float32Array>();
  const pluck = (note: number, seconds: number, volume: number) => {
    let tone = tongues.get(note);
    if (!tone) tongues.set(note, (tone = tongue(frequencyOf(note))));
    const from = Math.round(seconds * RATE);
    const count = Math.min(tone.length, samples.length - from);
    for (let i = 0; i < count; i++) samples[from + i]! += tone[i]! * volume;
  };
  const strings = Object.fromEntries(Object.entries(CHORDS).map(([chord, notes]) => [chord, bowed(notes.map(midi))])) as Record<keyof typeof CHORDS, Float32Array>;
  const bar = STEPS_IN_BAR * STEP;
  for (let at = 0; at * bar < THEME_SECONDS + overlap; at++) {
    const [chord, melody] = BARS[at % BARS.length]!;
    const [low, fifth, third] = CHORDS[chord].map(midi) as [number, number, number];
    const from = Math.round(at * bar * RATE);
    const under = strings[chord];
    for (let i = 0; i < under.length && from + i < samples.length; i++) samples[from + i]! += under[i]!;
    for (const [step, note] of [[0, low], [2, fifth], [4, third], [6, fifth]] as const) pluck(note + 12, (at * STEPS_IN_BAR + step) * STEP, 0.09);
    // Nobody turns a handle quite evenly.
    for (const [step, name] of melody.split(" ").entries()) if (name !== ".") pluck(midi(name), (at * STEPS_IN_BAR + step) * STEP + (((at % BARS.length) + step * 3) % 5) * 0.003, step % 4 === 0 ? 0.26 : 0.2);
  }
  // The box stands in a small room.
  const echo = Math.round(0.21 * RATE);
  for (let i = echo; i < samples.length; i++) samples[i]! += samples[i - echo]! * 0.16;
  return { samples, rate: RATE, loopStart: overlap, loopEnd: THEME_SECONDS + overlap };
}

/** The gain for a choice of 0 to 1. */
export const musicLevel = (chosen: number): number => chosen * 0.65;

/** Plays it. The first screen begins, and the game takes over what is playing. */
export class Theme {
  private readonly level: GainNode;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;

  constructor(context: AudioContext) {
    this.level = context.createGain();
  }
  /** From here on it is only heard there. */
  leadTo(...nodes: AudioNode[]): void {
    this.level.disconnect();
    for (const node of nodes) this.level.connect(node);
  }
  /** From its first note, unless it is playing. */
  play(seconds = 0.05): void {
    if (this.source) return;
    const { context, gain } = this.level;
    if (!this.buffer) {
      const { samples, rate } = drawTheme();
      this.buffer = context.createBuffer(1, samples.length, rate);
      this.buffer.copyToChannel(samples, 0);
    }
    this.source = context.createBufferSource();
    Object.assign(this.source, { buffer: this.buffer, loop: true, loopStart: this.buffer.duration - THEME_SECONDS, loopEnd: this.buffer.duration });
    this.source.connect(this.level);
    gain.cancelScheduledValues(context.currentTime);
    gain.setValueAtTime(0, context.currentTime);
    gain.linearRampToValueAtTime(1, context.currentTime + seconds);
    this.source.start();
  }
  fade(seconds: number): void {
    if (!this.source) return;
    const { context, gain } = this.level;
    gain.cancelScheduledValues(context.currentTime);
    gain.setTargetAtTime(0, context.currentTime, seconds / 4);
    this.source.stop(context.currentTime + seconds);
    this.source = null;
  }
}
