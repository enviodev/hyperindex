import sharp from "sharp";

/** What can be said about a picture without looking at it. Shares are 0 to 1. */
export interface Measured {
  width: number;
  height: number;
  /** Middle brightness, 0 to 255. */
  brightness: number;
  /** How far apart its darkest and its brightest twentieth are, 0 to 255. */
  contrast: number;
  /** How much brighter its brightest tenth is than its middle, 0 to 255. A sunbeam makes that, and a hall lit evenly has none of it. */
  sunniness: number;
  /** White or a full colour without any drawing in it. */
  burntOut: number;
  /** Too dark to make anything out. */
  black: number;
  /** All of it is one colour. */
  isBlank: boolean;
}

const NEARLY = { white: 250, black: 8 };
/** The brightnesses of an empty picture are no further apart than this. */
const ONE_COLOR = 3;

export async function measure(picture: Buffer | string): Promise<Measured> {
  const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const counts = new Uint32Array(256);
  let [sum, burntOut, black] = [0, 0, 0];
  for (let i = 0; i < data.length; i += channels) {
    const [red, green, blue] = [data[i]!, data[i + 1]!, data[i + 2]!];
    const bright = Math.round(red * 0.3 + green * 0.59 + blue * 0.11);
    counts[bright]!++;
    sum += bright;
    if (red >= NEARLY.white && green >= NEARLY.white) burntOut++;
    if (bright <= NEARLY.black) black++;
  }
  const pixels = width * height;
  const at = (share: number) => {
    let seen = 0;
    return counts.findIndex((count) => (seen += count) >= pixels * share);
  };
  const middle = at(0.5);
  let [left, brightest] = [pixels * 0.1, 0];
  for (let bright = 255; left > 0; bright--) {
    const taken = Math.min(left, counts[bright]!);
    brightest += taken * bright;
    left -= taken;
  }
  const share = (count: number) => Math.round((count / pixels) * 1000) / 1000;
  return { width, height, brightness: Math.round(sum / pixels), contrast: at(0.95) - at(0.05), sunniness: Math.round(brightest / (pixels * 0.1) - middle), burntOut: share(burntOut), black: share(black), isBlank: at(0.999) - at(0.001) <= ONE_COLOR };
}

/** How much two pictures of the same size differ, 0 to 1. 0 is a picture that stands still. */
export async function difference(one: Buffer | string, other: Buffer | string): Promise<number> {
  const [a, b] = await Promise.all([one, other].map((picture) => sharp(picture).removeAlpha().raw().toBuffer()));
  if (a!.length !== b!.length) throw new Error("Only pictures of the same size can be compared.");
  let sum = 0;
  for (let i = 0; i < a!.length; i++) sum += Math.abs(a![i]! - b![i]!);
  return sum / a!.length / 255;
}

/** Brightness as light adds up, 0 to 1: the relative luminance of WCAG 2.2. */
const lightOf = (red: number, green: number, blue: number): number => {
  const [r, g, b] = [red, green, blue].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** How much the ink of a line of writing stands out from its paper, as WCAG 2.2 has it: from 1, for nothing, to 21. `line` has its corners in pixels of the picture, one after the other. Nothing outside of them counts: the edge of a tag is drawn darker than any ink. */
export async function inkOf(picture: Buffer | string, line: readonly { x: number; y: number }[]): Promise<number> {
  const { data, info: { width, height, channels } } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [xs, ys] = [line.map(({ x }) => x), line.map(({ y }) => y)];
  const lights: number[] = [];
  for (let y = Math.max(0, Math.ceil(Math.min(...ys))); y <= Math.min(height - 1, Math.max(...ys)); y++) for (let x = Math.max(0, Math.ceil(Math.min(...xs))); x <= Math.min(width - 1, Math.max(...xs)); x++) {
    const sides = line.map((from, i) => {
      const to = line[(i + 1) % line.length]!;
      return Math.sign((to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x));
    });
    if (sides.includes(1) && sides.includes(-1)) continue;
    const i = (y * width + x) * channels;
    lights.push(lightOf(data[i]!, data[i + 1]!, data[i + 2]!));
  }
  if (lights.length === 0) throw new Error("The line of writing is outside of the picture.");
  lights.sort((a, b) => a - b);
  // Letters are a small part of it.
  const [ink, paper] = [0.03, 0.9].map((share) => lights[Math.floor(lights.length * share)]!);
  return (paper! + 0.05) / (ink! + 0.05);
}
/** In the order of `quartersOf`. */
export const QUARTERS = ["upper left", "upper right", "lower left", "lower right"] as const;
/** How bright each quarter of a picture is, 0 to 1. */
export async function quartersOf(picture: Buffer | string): Promise<number[]> {
  const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sums = [0, 0, 0, 0];
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * info.channels;
    sums[(y * 2 < info.height ? 0 : 2) + (x * 2 < info.width ? 0 : 1)]! += lightOf(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  return sums.map((sum) => (sum * 4) / (info.width * info.height));
}
/** A flash is a pair of opposing changes of a tenth, of which the darker one is below 0.8: WCAG 2.3.1. */
const FLASH = { change: 0.1, darker: 0.8 };
/** The most flashes in any one second, of a quarter of the picture whose brightness is given every so many seconds. With a smaller `change` it also counts what nobody would call a flash, such as a lamp that flickers. */
export function flashesIn(brightness: readonly number[], every: number, change = FLASH.change): number {
  const turns: number[] = [];
  let [low, high] = [brightness[0]!, brightness[0]!];
  let goes: "up" | "down" | null = null;
  for (const [i, now] of brightness.entries()) {
    [low, high] = [Math.min(low, now), Math.max(high, now)];
    if (goes !== "up" && now - low >= change && low < FLASH.darker) [goes, high] = ["up", now], turns.push(i * every);
    else if (goes !== "down" && high - now >= change && now < FLASH.darker) [goes, low] = ["down", now], turns.push(i * every);
  }
  return Math.floor(Math.max(0, ...turns.map((from) => turns.filter((at) => at >= from && at < from + 1).length)) / 2);
}

/** Of 255, over four neighbours, for an edge. And the share of that between the middle two from which on there is no tone between. */
const EDGE = { step: 70, hard: 0.88 };
/**
 * The share of a picture's edges that go in stairs, without a tone between: hardly any is drawn smoothly. Only an edge that
 * leans gives it away, for one straight up is hard either way: from one row to the next it jumps by a whole pixel.
 */
export async function stairsIn(picture: Buffer | string): Promise<{ share: number; edges: number }> {
  const { data, info: { width, height } } = await sharp(picture).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  let [stairs, edges] = [0, 0];
  const lookAlong = (rows: number, columns: number, at: (row: number, column: number) => number) => {
    /** What an edge between a place and the next goes up or down by, if that is where it is steepest, and whether it does at once. */
    const edgeAt = (row: number, column: number): { goes: number; isHard: boolean } | null => {
      const [before, from, to, after] = [at(row, column - 1), at(row, column), at(row, column + 1), at(row, column + 2)];
      const [all, middle] = [after - before, to - from];
      if (Math.abs(all) < EDGE.step || Math.abs(middle) < Math.abs(from - before) || Math.abs(middle) < Math.abs(after - to)) return null;
      return { goes: Math.sign(all), isHard: middle / all >= EDGE.hard };
    };
    for (let row = 0; row + 1 < rows; row++) for (let column = 2; column + 4 < columns; column++) {
      const edge = edgeAt(row, column);
      if (!edge || edgeAt(row + 1, column)?.goes === edge.goes) continue;
      const next = [edgeAt(row + 1, column - 1), edgeAt(row + 1, column + 1)].find((other) => other?.goes === edge.goes);
      if (!next) continue;
      edges++;
      if (edge.isHard && next.isHard) stairs++;
    }
  };
  lookAlong(height, width, (row, column) => data[row * width + column]!);
  lookAlong(width, height, (row, column) => data[column * width + row]!);
  return { share: edges === 0 ? 0 : stairs / edges, edges };
}

/** The share of a picture that its largest patch without any drawing has: a wall that is burnt to one flat colour, for instance. */
export async function largestPatch(picture: Buffer | string): Promise<number> {
  const across = 160;
  const { data, info: { width, height, channels } } = await sharp(picture).removeAlpha().resize(across).raw().toBuffer({ resolveWithObject: true });
  const seen = new Uint8Array(width * height);
  const isSame = (a: number, b: number) => [0, 1, 2].every((c) => Math.abs(data[a * channels + c]! - data[b * channels + c]!) <= 1);
  let largest = 0;
  for (let start = 0; start < seen.length; start++) {
    if (seen[start]) continue;
    const patch = [start];
    seen[start] = 1;
    for (let next = 0; next < patch.length; next++) {
      const at = patch[next]!;
      for (const [beside, isIn] of [[at - 1, at % width > 0], [at + 1, at % width < width - 1], [at - width, at >= width], [at + width, at < seen.length - width]] as const) {
        if (!isIn || seen[beside] || !isSame(at, beside)) continue;
        seen[beside] = 1;
        patch.push(beside);
      }
    }
    largest = Math.max(largest, patch.length);
  }
  return largest / seen.length;
}

/** Of some places, -1 to 1 on both axes with y up, the share at which two pictures of the same size differ, or right beside which they do. */
export async function changedAt(one: Buffer, other: Buffer, places: readonly { x: number; y: number }[]): Promise<number> {
  const [a, b] = await Promise.all([one, other].map((picture) => sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  const { width, height, channels } = a!.info;
  const differs = (x: number, y: number) => [0, 1, 2].some((channel) => Math.abs((a!.data[(y * width + x) * channels + channel] ?? 0) - (b!.data[(y * width + x) * channels + channel] ?? 0)) > SEEN_APART);
  const beside = [-2, -1, 0, 1, 2];
  return places.filter(({ x, y }) => {
    const [across, down] = [Math.floor(((x + 1) / 2) * width), Math.floor(((1 - y) / 2) * height)];
    return beside.some((right) => beside.some((below) => across + right >= 0 && across + right < width && differs(across + right, down + below)));
  }).length / places.length;
}
/** Of 255, in one of the three colours. */
const SEEN_APART = 6;
