import sharp from "sharp";

/** What can be said about a picture without looking at it. Shares are 0 to 1. */
export interface Measured {
  width: number;
  height: number;
  /** Middle brightness, 0 to 255. */
  brightness: number;
  /** How far apart its darkest and its brightest twentieth are, 0 to 255. */
  contrast: number;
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
  const share = (count: number) => Math.round((count / pixels) * 1000) / 1000;
  return { width, height, brightness: Math.round(sum / pixels), contrast: at(0.95) - at(0.05), burntOut: share(burntOut), black: share(black), isBlank: at(0.999) - at(0.001) <= ONE_COLOR };
}

/** How much two pictures of the same size differ, 0 to 1. 0 is a picture that stands still. */
export async function difference(one: Buffer | string, other: Buffer | string): Promise<number> {
  const [a, b] = await Promise.all([one, other].map((picture) => sharp(picture).removeAlpha().raw().toBuffer()));
  if (a!.length !== b!.length) throw new Error("Only pictures of the same size can be compared.");
  let sum = 0;
  for (let i = 0; i < a!.length; i++) sum += Math.abs(a![i]! - b![i]!);
  return sum / a!.length / 255;
}
