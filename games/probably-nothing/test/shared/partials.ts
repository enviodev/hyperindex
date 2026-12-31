// Which notes are in a sound: a Fourier transform, and the peaks in what comes out of it.

/** The strength at each multiple of rate / 2 / its length, of `length` samples from `from`, faded at both ends. */
export function spectrumOf(samples: Float32Array, from: number, length: number): Float64Array {
  const [first, many] = [Math.round(from), Math.min(Math.round(length), samples.length - Math.round(from))];
  // More than there are samples, and the bins are nearer to each other than notes are.
  const size = 2 ** Math.ceil(Math.log2(many * 1.9));
  const [real, imaginary] = [new Float64Array(size), new Float64Array(size)];
  for (let i = 0; i < many; i++) real[i] = samples[first + i]! * Math.sin((Math.PI * (i + 0.5)) / many) ** 2;
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j]!, real[i]!];
  }
  for (let wide = 2; wide <= size; wide <<= 1) {
    const half = wide >> 1;
    for (let k = 0; k < half; k++) {
      const [cos, sin] = [Math.cos((-2 * Math.PI * k) / wide), Math.sin((-2 * Math.PI * k) / wide)];
      for (let i = k; i < size; i += wide) {
        const [re, im] = [real[i + half]! * cos - imaginary[i + half]! * sin, real[i + half]! * sin + imaginary[i + half]! * cos];
        [real[i + half], imaginary[i + half]] = [real[i]! - re, imaginary[i]! - im];
        [real[i], imaginary[i]] = [real[i]! + re, imaginary[i]! + im];
      }
    }
  }
  return Float64Array.from({ length: size / 2 }, (_, i) => Math.hypot(real[i]!, imaginary[i]!));
}
export const hertzOfBin = (bin: number, rate: number, bins: number) => (bin * rate) / 2 / bins;

export interface Partial {
  hertz: number;
  /** Under the strongest one, in dB. */
  under: number;
  /** Over the middle of what is up to half an octave beside it, in dB. */
  over: number;
}
const inDecibels = (ratio: number) => 20 * Math.log10(ratio);
/** The peaks within `reach` dB of the strongest, from the lowest up. */
export function partialsOf(samples: Float32Array, rate: number, { from = 0, seconds = samples.length / rate, reach = 9, least = 60 }: { from?: number; seconds?: number; reach?: number; least?: number } = {}): Partial[] {
  const strengths = spectrumOf(samples, from * rate, seconds * rate);
  const size = strengths.length * 2;
  const first = Math.ceil((least * size) / rate);
  let most = 0;
  for (let i = first; i < strengths.length; i++) most = Math.max(most, strengths[i]!);
  const partials: Partial[] = [];
  // Bins that one steady note fills by itself: nothing nearer to it is a peak of its own.
  const own = Math.ceil((2 * size) / (seconds * rate));
  for (let i = first; i < strengths.length - 1 && most > 0; i++) {
    const [before, here, after] = [strengths[i - 1]!, strengths[i]!, strengths[i + 1]!];
    if (here < most * 10 ** (-reach / 20) || here < before || here <= after) continue;
    if (strengths.subarray(Math.max(0, i - own), i + own + 1).some((other) => other > here)) continue;
    const beside = [...strengths.subarray(Math.round(i / Math.SQRT2), i - own), ...strengths.subarray(i + own + 1, Math.round(i * Math.SQRT2))].sort((one, other) => one - other);
    const [a, b, c] = [before, here, after].map((strength) => Math.log(strength + 1e-30)) as [number, number, number];
    partials.push({ hertz: hertzOfBin(i + (a - c) / (2 * (a - 2 * b + c)), rate, strengths.length), under: inDecibels(most / here), over: inDecibels(here / ((beside[beside.length >> 1] ?? 0) + most * 1e-6)) });
  }
  return partials;
}
