// Things sound like what they are made of, and falls sound like what is underneath.
import { expect, test } from "vitest";
import { GameAudio } from "../src/engine/audio.ts";
import { atOnce } from "../src/engine/in-slices.ts";
import { MADE_OF, type MadeOf, TOY_SOUNDS } from "../src/engine/toy-sounds.ts";
import { hear, onPaper, RATE, whyNothingIsHeard } from "./heard.ts";
import { hertzOfBin, spectrumOf } from "./shared/partials.ts";

const MATERIALS = Object.keys(MADE_OF) as MadeOf[];
const powerOf = (values: Iterable<number>) => [...values].reduce((sum, value) => sum + value * value, 0);
/** Where half of the power is behind one. */
function middleOf(values: ArrayLike<number>, share = 0.5): number {
  const all = powerOf(Array.from(values)) * share;
  for (let i = 0, sum = 0; i < values.length; i++) if ((sum += values[i]! ** 2) >= all) return i;
  return values.length;
}

test("any two materials can be told apart: by half an octave, or by one being much longer than the other", () => {
  const each = MATERIALS.map((madeOf) => {
    const samples = atOnce(TOY_SOUNDS[madeOf].make(RATE));
    const spectrum = spectrumOf(samples, 0, samples.length);
    return { madeOf, middle: hertzOfBin(middleOf(spectrum), RATE, spectrum.length), seconds: middleOf(samples, 0.95) / RATE };
  });
  const pairs = each.flatMap((one, i) => each.slice(i + 1).map((other) => [one, other] as const));
  const alike = pairs.filter(([one, other]) => Math.abs(Math.log2(one.middle / other.middle)) < 0.5 && Math.max(one.seconds / other.seconds, other.seconds / one.seconds) < 1.6);
  expect({ pairs: pairs.length, alike: alike.map(([one, other]) => `${one.madeOf} (${one.middle.toFixed(0)} Hz, ${one.seconds.toFixed(3)} s) and ${other.madeOf} (${other.middle.toFixed(0)} Hz, ${other.seconds.toFixed(3)} s)`) }).toEqual({ pairs: 21, alike: [] });
});

/** Hertz from which on it is the edge of a sound, how much of that a soft floor takes away, and where there is nothing left of it anyway, in dB. */
const EDGE = { from: 1000, less: 6, none: -70 };
const EACH = 1;
const TOGETHER = 14;
test.skipIf(whyNothingIsHeard)("a soft floor is soft: a fall on it has at least 6 dB less above 1 kHz than the same fall on boards", async () => {
  const falls = MATERIALS.flatMap((madeOf) => [1, 3, 6].flatMap((speed) => (["wood", "felt"] as const).map((on) => ({ madeOf, speed, on }))));
  const edges: number[] = [];
  for (let first = 0; first < falls.length; first += TOGETHER) {
    const some = falls.slice(first, first + TOGETHER);
    const [heard] = await hear(GameAudio, some.length * EACH, (audio, at) => {
      audio.setVolume(0, 1, 0);
      for (const [i, { madeOf, speed, on }] of some.entries()) at(i * EACH, () => audio.impact(0.2, speed, madeOf, 0, on));
    }, { isDry: true });
    for (const [i] of some.entries()) {
      const spectrum = spectrumOf(heard!, i * EACH * RATE, 0.6 * RATE);
      edges.push(10 * Math.log10(powerOf(spectrum.subarray(Math.round(EDGE.from / hertzOfBin(1, RATE, spectrum.length)))) / spectrum.length));
    }
  }
  const hard = falls.flatMap(({ madeOf, speed }, i) => (i % 2 === 0 && edges[i]! - edges[i + 1]! < EDGE.less && edges[i + 1]! > EDGE.none ? [`${madeOf} at ${speed} m/s: ${(edges[i]! - edges[i + 1]!).toFixed(1)} dB`] : []));
  expect({ falls: falls.length, hard }).toEqual({ falls: 42, hard: [] });
}, 60_000);

test("no two hits are alike, cloth and paper answer whatever falls on them, and rubber squeaks if it falls fast", async () => {
  const { context, sources, clock } = onPaper();
  const audio = new GameAudio(context);
  await audio.whenToysSound;
  const pitchesOf = (plays: () => void): number[] => {
    clock.now += 1;
    const before = sources.length;
    plays();
    return sources.slice(before).map((source) => source.setting("playbackRate").value);
  };
  const alike = MATERIALS.filter((madeOf) => {
    const pitches = Array.from({ length: 5 }, () => pitchesOf(() => audio.hit(madeOf, 0.35, 1.12))[0]!);
    // Brass goes to notes of the song, which are up to two semitones away.
    const reach = madeOf === "brass" ? 1.3 : 1.07;
    return new Set(pitches).size < 5 && (madeOf !== "brass" || pitches.some((pitch, i) => pitch === pitches[i - 1])) || pitches.some((pitch) => pitch / 1.12 > reach || pitch / 1.12 < 1 / reach);
  });
  const many = (madeOf: MadeOf, speed: number, on: MadeOf) => pitchesOf(() => audio.impact(0.2, speed, madeOf, 0, on)).length;
  expect({
    alike,
    boards: many("wood", 3, "wood"), felt: many("wood", 3, "felt"), paper: many("wood", 3, "paper"),
    rubber: { slowly: many("rubber", 1.5, "wood"), fast: many("rubber", 3, "wood"), fastOnFelt: many("rubber", 3, "felt") },
  }).toEqual({ alike: [], boards: 1, felt: 2, paper: 2, rubber: { slowly: 1, fast: 2, fastOnFelt: 2 } });
});
