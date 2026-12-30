import { atOnce } from "./in-slices.ts";
import { Random, smoothstep } from "./math.ts";
import type { Instrument } from "./score.ts";
import { TOY_SOUNDS } from "./toy-sounds.ts";

/**
 * What the band plays on, worked out as numbers like the small things in toy-sounds.ts. Each is drawn at the pitch that is
 * asked for. The game needs one for every third of an octave, and plays it a little faster or slower for the notes between.
 */
type Draws = (rate: number, hertz: number, seconds: number) => Float32Array<ArrayBuffer>;
type Overtone = readonly [ratio: number, share: number, ring: number];

const FADES = 0.03;
/** Ends in nothing, begins without a crack, and is as loud as it says. */
function finish(samples: Float32Array<ArrayBuffer>, rate: number, peak: number, attack: number): Float32Array<ArrayBuffer> {
  const [rises, falls] = [Math.max(1, attack * rate), FADES * rate];
  for (let i = 0; i < rises && i < samples.length; i++) samples[i]! *= i / rises;
  for (let i = 0; i < falls && i < samples.length; i++) samples[samples.length - 1 - i]! *= i / falls;
  let loudest = 0;
  for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample));
  for (let i = 0; i < samples.length; i++) samples[i]! *= peak / loudest;
  return samples;
}
/** `ring` is how long an overtone takes to be a third as loud. */
function rings(rate: number, hertz: number, seconds: number, overtones: readonly Overtone[]): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const [ratio, share, ring] of overtones) {
    if (hertz * ratio > rate / 2.2) continue;
    // A sine that dies away, each number out of the two before it.
    const [turn, shrinks] = [(2 * Math.PI * hertz * ratio) / rate, Math.exp(-1 / rate / ring)];
    const [once, twice] = [2 * shrinks * Math.cos(turn), -shrinks * shrinks];
    let [last, before] = [0, (-Math.sin(turn) * share) / shrinks];
    for (let i = 0; i < samples.length; i++) {
      samples[i]! += last;
      [last, before] = [once * last + twice * before, last];
    }
  }
  return samples;
}
/** What a finger, a hammer or a stick adds in the first moment. */
function knock(samples: Float32Array, rate: number, { volume, seconds, softness }: { volume: number; seconds: number; softness: number }, seed: string): void {
  const random = new Random(seed);
  let low = 0;
  for (let i = 0; i < seconds * 5 * rate && i < samples.length; i++) {
    low += (random.next() * 2 - 1 - low) * softness;
    samples[i]! += low * volume * Math.exp(-i / rate / seconds);
  }
}

/** Felt on strings: a soft first tone, and overtones that are quickly gone. */
const felt: Draws = (rate, hertz) => {
  const samples = rings(rate, hertz, 2.6, [[1, 1, 0.5], [2.001, 0.42, 0.27], [3.004, 0.16, 0.15], [4.01, 0.05, 0.09]]);
  knock(samples, rate, { volume: 0.5, seconds: 0.008, softness: 0.08 }, "felt");
  return finish(samples, rate, 0.8, 0.005);
};
const bass: Draws = (rate, hertz) => {
  const samples = rings(rate, hertz, 2.6, [[1, 1, 0.55], [2, 0.3, 0.3], [3, 0.16, 0.12], [5, 0.05, 0.05]]);
  return finish(samples, rate, 0.8, 0.012);
};
/** A bar of a toy xylophone, hollowed out underneath until its second tone is two octaves above the first. */
const woodenBar: Draws = (rate, hertz) => {
  const slow = Math.min(1.6, Math.sqrt(440 / hertz));
  const samples = rings(rate, hertz, 0.9, [[1, 1, 0.13 * slow], [3.98, 0.32, 0.045 * slow], [9.7, 0.12, 0.012]]);
  knock(samples, rate, { volume: 0.7, seconds: 0.003, softness: 0.35 }, "stick");
  return finish(samples, rate, 0.8, 0.0012);
};
/** The same steel tongue that the whistle and the machine have. */
const tine: Draws = (rate, hertz) => {
  const drawn = atOnce(TOY_SOUNDS.tine.make(rate));
  const faster = hertz / 440;
  const samples = new Float32Array(Math.floor((drawn.length - 1) / faster));
  for (let i = 0; i < samples.length; i++) {
    const at = i * faster;
    const [from, part] = [Math.floor(at), at % 1];
    samples[i] = drawn[from]! * (1 - part) + drawn[from + 1]! * part;
  }
  return finish(samples, rate, 0.8, 0.0005);
};

/** A string on a small box, plucked with a finger: a burst of noise that goes round and loses its edges (Karplus and Strong). */
const plucked: Draws = (rate, hertz, held) => {
  const seconds = Math.min(1.2, held + 0.35);
  const samples = new Float32Array(Math.round(seconds * rate));
  const round = rate / hertz;
  // Half a sample of the way round is the filter's, and the rest of what isn't whole goes to one that changes no tone.
  const whole = Math.floor(round - 0.6);
  const part = round - 0.5 - whole;
  const allPass = (1 - part) / (1 + part);
  const string = new Float32Array(whole);
  const random = new Random("finger");
  let soft = 0;
  for (let i = 0; i < whole; i++) string[i] = soft += (random.next() * 2 - 1 - soft) * 0.45;
  const mean = string.reduce((sum, sample) => sum + sample, 0) / whole;
  // Plucked a fifth of the way along, a string has no fifth overtone.
  const plucks = Float32Array.from(string, (sample, i) => sample - mean - (string[(i + Math.round(whole / 5)) % whole]! - mean) * 0.8);
  const keeps = 0.001 ** (1 / (hertz * 1.5));
  let [last, into, out] = [0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const now = plucks[i % whole]!;
    samples[i] = now;
    const smooth = (now + last) * 0.5 * keeps;
    last = now;
    out = allPass * (smooth - out) + into;
    into = smooth;
    plucks[i % whole] = out;
  }
  // A finger on the string ends it, sooner than it would by itself.
  for (let i = 0; i < samples.length; i++) samples[i]! *= 1 - smoothstep(held, held + 0.3, i / rate);
  knock(samples, rate, { volume: 0.12, seconds: 0.012, softness: 0.06 }, "box");
  return finish(samples, rate, 0.8, 0.001);
};

const LOOKS_EVERY = 256;
/** Tones that are held, added up from their overtones: `sharpness` in hertz is from where on they get weaker. */
function held(rate: number, hertz: number, seconds: number, { voices, sharpness, overtone }: { voices: readonly number[]; sharpness: (part: number) => number; overtone: (n: number) => number }): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const cents of voices) {
    const tone = hertz * 2 ** (cents / 1200);
    for (let n = 1; n <= 14 && tone * n < 5000; n++) {
      // Each number of a sine out of the two before it, as above, with a loudness that is looked up once in a while.
      const once = 2 * Math.cos((2 * Math.PI * tone * n) / rate);
      let [last, before] = [0, -Math.sin((2 * Math.PI * tone * n) / rate)];
      const loudness = (i: number) => overtone(n) / Math.sqrt(1 + ((tone * n) / sharpness(i / samples.length)) ** 4);
      for (let from = 0, loud = loudness(0); from < samples.length; from += LOOKS_EVERY) {
        const grows = (loudness(from + LOOKS_EVERY) - loud) / LOOKS_EVERY;
        for (let i = from; i < from + LOOKS_EVERY && i < samples.length; i++, loud += grows) {
          samples[i]! += last * loud;
          [last, before] = [once * last - before, last];
        }
      }
    }
  }
  return samples;
}
/** Two reeds that aren't quite in tune, and open slowly. It goes on into the next chord. */
const pad: Draws = (rate, hertz, length) => {
  const samples = held(rate, hertz, length * 1.2, { voices: [-7, 6], sharpness: (part) => 380 + 420 * Math.sin(Math.PI * part), overtone: (n) => 1 / n });
  for (let i = 0; i < samples.length; i++) {
    const t = i / samples.length;
    samples[i]! *= smoothstep(0, 0.3, t) * (1 - smoothstep(0.75, 1, t));
  }
  return finish(samples, rate, 0.8, 0.01);
};
/** A bow on one string, that comes in after the note and leaves before the next. */
const bowed: Draws = (rate, hertz, length) => {
  const seconds = length + 0.3;
  const samples = held(rate, hertz, seconds, { voices: [-3, 3], sharpness: () => 900, overtone: (n) => (n % 2 ? 1 : 0.5) / n ** 1.3 });
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    samples[i]! *= smoothstep(0.02, 0.35, t) * (1 - smoothstep(length - 0.05, seconds, t));
  }
  return finish(samples, rate, 0.8, 0.01);
};

export const BAND_SOUNDS: Record<Instrument, Draws> = { pad, bowed, bass, felt, plucked, woodenBar, tine };
