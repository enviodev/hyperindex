import type { GameAudio } from "../../src/engine/audio.ts";
import { EFFECTS } from "../../src/engine/loudness.ts";
import { volumesOf, USUAL } from "../../src/settings.ts";
import { hear, loudnessOf, peakOf, RATE } from "../heard.ts";

type Audio = Parameters<typeof hear>[0];
/** A sound, by its name and which of them it is. */
export interface Asked {
  name: string;
  target: number;
  role: string;
  plays: (audio: GameAudio) => unknown;
  ends?: (audio: GameAudio) => void;
}
export const ALL_EFFECTS: readonly Asked[] = Object.entries(EFFECTS).flatMap(([name, levels]) => levels.map((level, i) => ({ name: levels.length > 1 ? `${name} ${i + 1}` : name, ...level })));

/** Seconds that each has to itself, and the first of them that count. What goes on until it is ended fades in, and the giant breathes for nine. */
const timesOf = ({ name, ends }: Pick<Asked, "name" | "ends">) => (ends ? { has: 7, from: 3, to: 5.5 } : { has: name === "giantBreath" ? 10 : 3.6, from: 0, to: Infinity });
/** So many at a time: the library is slower the more there is. */
const TOGETHER = 10;
/** The loudest 400 ms of each at the usual settings, in LUFS, and its highest sample, in dBFS. `through` is what it is heard by, if not by ears. */
export async function howLoud(Audio: Audio, asked: readonly Pick<Asked, "name" | "plays" | "ends">[], { before = () => {}, through = (heard) => heard, seed = 1 }: { before?: (audio: GameAudio) => void; through?: (heard: Float32Array[]) => Float32Array[]; seed?: number } = {}): Promise<Record<string, { most: number; peak: number }>> {
  const loud: Record<string, { most: number; peak: number }> = {};
  for (let first = 0; first < asked.length; first += TOGETHER) {
    const some = asked.slice(first, first + TOGETHER).map((one) => ({ ...one, ...timesOf(one) }));
    // A second for the room to become the one it is.
    const starts = some.map((_, i) => 1 + some.slice(0, i).reduce((sum, { has }) => sum + has, 0));
    const seconds = starts.at(-1)! + some.at(-1)!.has;
    const heard = through(await hear(Audio, seconds, (audio, at) => {
      audio.setVolume(...volumesOf(USUAL));
      audio.setRoom("nursery");
      before(audio);
      for (const [i, { plays, ends, to }] of some.entries()) {
        at(starts[i]!, () => void plays(audio));
        if (ends) at(starts[i]! + to, () => ends(audio));
      }
    }, { seed }));
    // A piece at a time, for all that is given goes through the ears.
    for (const [i, { name, has, from, to }] of some.entries()) {
      const its = heard.map((samples) => samples.slice((starts[i]! + from) * RATE, (starts[i]! + Math.min(to, has)) * RATE));
      loud[name] = { most: loudnessOf(its).most, peak: peakOf(its) };
    }
  }
  return loud;
}

/** What the small speaker of a phone leaves: nothing under 400 Hz. Two filters after one another. */
export function onAPhone(heard: Float32Array[]): Float32Array[] {
  const turn = (2 * Math.PI * 400) / RATE;
  const [cos, alpha] = [Math.cos(turn), Math.sin(turn) / Math.SQRT2];
  const [b, a1, a2] = [(1 + cos) / 2 / (1 + alpha), (-2 * cos) / (1 + alpha), (1 - alpha) / (1 + alpha)];
  const filtered = (samples: Float32Array) => {
    const out = new Float32Array(samples.length);
    let [x1, x2, y1, y2] = [0, 0, 0, 0];
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i]!;
      const y = b * (x - 2 * x1 + x2) - a1 * y1 - a2 * y2;
      [x2, x1, y2, y1] = [x1, x, y1, y];
      out[i] = y;
    }
    return out;
  };
  return heard.map(filtered);
}
