import { clamp, Random, smoothstep } from "./math.ts";

/**
 * The sounds of small wooden, brass and rubber things, worked out as numbers. Each is what a real one
 * does: something is struck, rubbed or blown, and a body rings the way that body can. Nothing here
 * touches the browser, so a test can look at it.
 */

/** One way a body can ring: how high, for how long until it is a thousandth as loud, and how loud. */
type Mode = readonly [hertz: number, seconds: number, share: number];

const WOOD_BLOCK: Mode[] = [[655, 0.075, 0.8], [1180, 0.09, 1], [1905, 0.055, 0.5], [3130, 0.034, 0.32], [4720, 0.02, 0.16]];
const WOODEN_BOX: Mode[] = [[172, 0.13, 0.9], [318, 0.12, 1], [507, 0.1, 0.7], [846, 0.07, 0.4], [1390, 0.05, 0.22]];
const GLASS_MARBLE: Mode[] = [[3340, 0.03, 0.5], [5210, 0.04, 1], [7460, 0.026, 0.6], [9900, 0.016, 0.3]];
const SMALL_BRASS: Mode[] = [[1730, 0.05, 0.35], [2890, 0.07, 0.8], [4180, 0.055, 1], [6350, 0.04, 0.6], [8870, 0.022, 0.3]];
const BRASS_BOWL: Mode[] = [[930, 0.9, 1], [1846, 0.62, 0.55], [2611, 0.5, 0.65], [4320, 0.32, 0.4], [6127, 0.2, 0.22]];
const STUFFED: Mode[] = [[98, 0.12, 0.8], [187, 0.09, 1], [343, 0.05, 0.6], [610, 0.03, 0.25]];

export const MADE_OF = { wood: WOOD_BLOCK, box: WOODEN_BOX, glass: GLASS_MARBLE, brass: BRASS_BOWL, felt: STUFFED } as const;
export type MadeOf = keyof typeof MADE_OF;

/** How long two things touch for. A hard thing lets go sooner, and rings higher for it. */
const TOUCH_SECONDS: Record<MadeOf, number> = { wood: 0.00034, box: 0.0008, glass: 0.00014, brass: 0.00024, felt: 0.0036 };

class Sound {
  readonly samples: Float32Array<ArrayBuffer>;
  readonly rate: number;
  private readonly random: Random;
  constructor(rate: number, seconds: number, seed: string) {
    this.rate = rate;
    this.samples = new Float32Array(Math.ceil(rate * seconds));
    this.random = new Random(seed);
  }
  noise(): number {
    return this.random.next() * 2 - 1;
  }
  range(low: number, high: number): number {
    return this.random.range(low, high);
  }
  add(make: (t: number, i: number) => number): this {
    for (let i = 0; i < this.samples.length; i++) this.samples[i]! += make(i / this.rate, i);
    return this;
  }
  /** A body that rings when it is driven. */
  through(push: Float32Array, modes: readonly Mode[], volume = 1, pitch = 1): this {
    for (const [hertz, seconds, share] of modes) {
      const angle = (2 * Math.PI * hertz * pitch) / this.rate;
      if (angle > 2.8) continue;
      const shrink = 0.001 ** (1 / (seconds * this.rate));
      const [once, twice] = [2 * shrink * Math.cos(angle), -shrink * shrink];
      const gain = Math.sin(angle) * share * volume;
      let [last, before] = [0, 0];
      for (let i = 0; i < this.samples.length; i++) {
        const now = push[i]! * gain + once * last + twice * before;
        before = last;
        last = now;
        this.samples[i]! += now;
      }
    }
    return this;
  }
  /** One touch: a short push, rough because no surface is smooth. */
  touch(push: Float32Array, at: number, seconds: number, strength: number, rough = 0.35): void {
    const length = Math.max(2, Math.round(seconds * this.rate));
    const start = Math.round(at * this.rate);
    // As much push however long it takes, or a slow touch would be louder than a quick one.
    const height = (strength * 2) / length;
    for (let i = 0; i < length && start + i < push.length; i++) push[start + i]! += height * Math.sin((Math.PI * (i + 0.5)) / length) ** 2 * (1 + this.noise() * rough);
  }
  silence(): Float32Array {
    return new Float32Array(this.samples.length);
  }
  /** As loud as asked, with its ends smoothed so that neither clicks. Without a fade it is left to join up with itself. */
  finish(peak: number, fadeSeconds = 0.012): Float32Array<ArrayBuffer> {
    const { samples } = this;
    let most = 1e-9;
    let mean = 0;
    for (const sample of samples) mean += sample / samples.length;
    for (let i = 0; i < samples.length; i++) most = Math.max(most, Math.abs((samples[i]! -= mean)));
    const fade = fadeSeconds * this.rate;
    for (let i = 0; i < samples.length; i++) samples[i]! *= (peak / most) * (fade ? Math.min(1, i / 8, (samples.length - 1 - i) / fade) : 1);
    return samples;
  }
}

/** Air through something: noise around one pitch. */
function breath(sound: Sound, hertz: number, width: number): () => number {
  let [low, band] = [0, 0];
  const step = 2 * Math.sin((Math.PI * hertz) / sound.rate);
  return () => {
    low += step * band;
    band += step * (sound.noise() - low - width * band);
    return band * width;
  };
}

/** Something small and hard lands on something bigger. */
export function hit(rate: number, madeOf: MadeOf): Float32Array<ArrayBuffer> {
  const modes = MADE_OF[madeOf];
  const sound = new Sound(rate, Math.max(...modes.map(([, seconds]) => seconds)) * 1.1 + 0.03, madeOf);
  const push = sound.silence();
  sound.touch(push, 0.001, TOUCH_SECONDS[madeOf], 1);
  // The shelf, the floor or the table answers.
  if (madeOf === "glass" || madeOf === "wood") sound.through(push, WOODEN_BOX, madeOf === "glass" ? 0.16 : 0.3);
  if (madeOf === "felt") {
    // Stuffing gives, with a breath of cloth.
    const cloth = breath(sound, 420, 1.4);
    sound.add((t) => cloth() * 0.5 * Math.min(1, t / 0.006) * Math.exp(-t / 0.028));
  }
  return sound.through(push, modes).finish(0.9);
}

/** Two wooden blocks meet, face to face: a hollow knock, and the second edge a moment later. */
export function tock(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 0.24, "tock");
  const push = sound.silence();
  sound.touch(push, 0.001, 0.00036, 1);
  sound.touch(push, 0.0165, 0.0003, 0.3);
  sound.through(push, WOOD_BLOCK).through(push, WOOD_BLOCK, 0.45, 1.117);
  return sound.through(push, WOODEN_BOX, 0.4).finish(0.9);
}

/** The spring behind a door, twanged: it wags slower and wider than it rings, and the wagging bends every note in it. */
export function boing(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 1.15, "boing");
  const coils = [[1, 1, 0.34], [2.07, 0.62, 0.27], [3.21, 0.5, 0.2], [4.63, 0.3, 0.14], [6.4, 0.2, 0.1], [8.7, 0.1, 0.07]] as const;
  const phases = coils.map(() => 0);
  let wag = 0;
  sound.add((t) => {
    // It wags faster as it settles, the way a coin does.
    wag += (2 * Math.PI * (15 + 9 * Math.min(1, t))) / rate;
    const width = Math.exp(-t / 0.36);
    const hertz = 172 * (1 + 0.24 * width * Math.sin(wag)) * (1 + 0.35 * Math.exp(-t / 0.05));
    let sum = 0;
    for (const [i, [ratio, share, ring]] of coils.entries()) {
      phases[i]! += (2 * Math.PI * hertz * ratio) / rate;
      sum += share * Math.sin(phases[i]!) * Math.exp(-t / ring);
    }
    return sum * (0.62 + 0.38 * Math.cos(wag)) * Math.min(1, t / 0.002);
  });
  const push = sound.silence();
  sound.touch(push, 0.001, 0.0009, 1);
  return sound.through(push, WOODEN_BOX, 0.7).finish(0.85, 0.12);
}

/** Dry wood that turns under a weight: it sticks, slips, and sticks again, never evenly. */
export function creak(rate: number): Float32Array<ArrayBuffer> {
  const seconds = 1;
  const sound = new Sound(rate, seconds + 0.12, "creak");
  const push = sound.silence();
  let wander = 0;
  for (let t = 0.01; t < seconds; ) {
    const part = t / seconds;
    wander = clamp(wander + sound.range(-0.12, 0.12), -0.4, 0.4);
    // It starts slowly, hurries through the middle, and gives up.
    const slips = (26 + 74 * Math.sin(Math.PI * part ** 0.8) ** 1.5) * (1 + wander);
    const force = Math.sin(Math.PI * clamp(part, 0.02, 0.98)) ** 0.6 * sound.range(0.55, 1);
    sound.touch(push, t, 0.0007, force, 0.8);
    t += (1 / slips) * sound.range(0.88, 1.12);
  }
  const plank: Mode[] = [[410, 0.05, 0.7], [735, 0.045, 1], [1260, 0.035, 0.85], [2140, 0.022, 0.5], [3320, 0.014, 0.26]];
  return sound.through(push, plank).finish(0.7);
}

/** A cork out of a bottle: the air inside rings, higher as the way out opens. */
export function pop(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 0.2, "pop");
  const air = breath(sound, 1500, 0.9);
  let phase = 0;
  sound.add((t) => {
    phase += (2 * Math.PI * (340 + 620 * (1 - Math.exp(-t / 0.014)))) / rate;
    const ring = Math.min(1, t / 0.0012) * Math.exp(-t / 0.021);
    return Math.sin(phase) * ring + Math.sin(phase * 2.31) * ring * 0.18 * Math.exp(-t / 0.01) + air() * 0.9 * Math.exp(-t / 0.007);
  });
  return sound.finish(0.9);
}

/** One tooth of a brass ratchet: the pawl rides up, falls, and bounces once against a wooden case. */
export function tooth(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 0.13, "tooth");
  const push = sound.silence();
  sound.touch(push, 0.001, 0.00025, 0.16);
  sound.touch(push, 0.0095, 0.0003, 1);
  sound.touch(push, 0.0172, 0.00025, 0.24);
  return sound.through(push, SMALL_BRASS).through(push, WOODEN_BOX, 0.28, 1.5).finish(0.8);
}

/** A rubber duck: a reed that buzzes in a small hollow body. It is squeezed, and then it breathes in. */
export function squeak(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 0.46, "squeak");
  const push = sound.silence();
  const puff = (from: number, seconds: number, low: number, high: number, volume: number) => {
    const air = breath(sound, 2600, 1.1);
    let phase = 0;
    for (let i = 0; i < seconds * rate; i++) {
      const part = i / (seconds * rate);
      const hertz = low + (high - low) * Math.sin(Math.PI * part ** 0.7) + 9 * sound.noise();
      phase += hertz / rate;
      const swell = smoothstep(0, 0.12, part) * (1 - smoothstep(0.62, 1, part)) * volume;
      // The reed is shut for most of each turn, and lets one puff through.
      const reed = Math.max(0, Math.sin(2 * Math.PI * phase)) ** 3 - 0.21;
      push[Math.round(from * rate) + i]! += swell * (reed + air() * 0.22);
    }
  };
  puff(0.004, 0.17, 720, 1130, 1);
  puff(0.225, 0.19, 640, 830, 0.36);
  // Rubber is lossy: broad humps, no ringing.
  const rubber: Mode[] = [[980, 0.009, 1], [2150, 0.007, 1.2], [3700, 0.005, 0.6]];
  return sound.through(push, rubber).finish(0.75);
}

/** Paper with something alive in it: a hum behind a comb, that shivers. Four seconds that join up with themselves. */
export function hum(rate: number): Float32Array<ArrayBuffer> {
  const seconds = 4;
  const sound = new Sound(rate, seconds, "hum");
  // Every pitch and every wobble turns a whole number of times, or the loop would click.
  return sound
    .add((t) => {
      const turn = 2 * Math.PI * t;
      const phase = turn * 185 + 1.3 * Math.sin(turn * 5.5) + 2.2 * Math.sin(turn * 0.5);
      const shiver = 0.68 + 0.2 * Math.sin(turn * 11) + 0.12 * Math.sin(turn * 7.25 + 1);
      const voice = Math.sin(phase) + 0.5 * Math.sin(phase * 2 + 0.6) + 0.22 * Math.sin(phase * 3 + 1.1);
      // The paper only buzzes at the top of each swing.
      const paper = Math.max(0, Math.sin(phase + 0.4) - 0.72) * (Math.sin(phase * 9) + 0.6 * Math.sin(phase * 14 + 2)) * 1.5;
      return shiver * (voice * 0.5 + paper);
    })
    .finish(0.6, 0);
}

/** One steel tine of a musical box, in a wooden case. At its own pitch it is the A above the middle of a piano. */
export function tine(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 1.9, "tine");
  const push = sound.silence();
  sound.touch(push, 0.004, 0.0004, 1, 0.2);
  // A bar held at one end: its upper notes are nowhere near a chord, and die at once.
  const steel: Mode[] = [[440, 1.9, 1], [881.6, 1.1, 0.16], [2758, 0.24, 0.5], [7722, 0.05, 0.14]];
  const catching = sound.silence();
  sound.touch(catching, 0.001, 0.0002, 0.1);
  return sound.through(push, steel).through(push, WOODEN_BOX, 0.2).through(catching, SMALL_BRASS, 1.2).finish(0.8, 0.3);
}

/** A wooden whistle with two holes a third apart, blown by somebody without much breath. */
export function toot(rate: number): Float32Array<ArrayBuffer> {
  const sound = new Sound(rate, 0.82, "toot");
  const air = breath(sound, 1500, 0.5);
  const pipes = [{ hertz: 622, phase: 0 }, { hertz: 784, phase: 0 }];
  return sound
    .add((t) => {
      const blow = smoothstep(0, 0.06, t) * (1 - smoothstep(0.5, 0.78, t));
      // It climbs onto its note, wavers, and sags when the breath runs out.
      const bend = 1 - 0.075 * Math.exp(-t / 0.035) + 0.006 * Math.sin(2 * Math.PI * 6.3 * t) * smoothstep(0.1, 0.3, t) - 0.09 * smoothstep(0.46, 0.8, t);
      let sum = 0;
      for (const pipe of pipes) {
        pipe.phase += (2 * Math.PI * pipe.hertz * bend) / rate;
        // A stopped pipe has the odd harmonics, and hardly any others.
        sum += Math.sin(pipe.phase) + 0.05 * Math.sin(pipe.phase * 2) + 0.17 * Math.sin(pipe.phase * 3) * blow + 0.04 * Math.sin(pipe.phase * 5);
      }
      const chiff = Math.exp(-(((t - 0.018) / 0.014) ** 2));
      return blow * (sum * 0.42 + air() * 0.5) + air() * chiff * 0.9;
    })
    .finish(0.7);
}
