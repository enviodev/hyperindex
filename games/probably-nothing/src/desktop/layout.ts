/** The share of the picture that the window shows, across or down, whichever it shows more of. The view starts to go back from there, with the frame of the television just out of sight. */
export const SEEN = 0.92;

export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Layout {
  width: number;
  height: number;
  isTall: boolean;
  /** 4 to 3, like the glass, and bigger than the window. */
  picture: { width: number; height: number };
  /** How deep the strip of tape at the top is. */
  tape: number;
  /** The rails, and how much there is below them. */
  rail: number;
  ground: number;
  /** From wagon to wagon. */
  pitch: number;
  block: number;
  small: number;
  titleSize: number;
  title: number;
  about: number;
  status: number;
  start: Spot;
  /** From the beginning, for somebody who has been here. */
  again: Spot | null;
  /** The way to the settings, on the strip of tape. */
  settings: Spot;
  object: { x: number; y: number; size: number } | null;
  train: { x: number; y: number };
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
export const tapeOf = (height: number) => clamp(height * 0.062, 44, 60);

/** Where everything is, in the pixels of the window. */
export function layoutOf(width: number, height: number, { hasObject = false, isBack = false } = {}): Layout {
  const isTall = height > width * 1.1;
  const tape = tapeOf(height);
  const ground = clamp(height * 0.1, 42, 84);
  const rail = height - ground;
  const pitch = isTall ? clamp((width - 24) / 6.3, 48, 84) : clamp(height * 0.105, 48, 92);
  const block = isTall ? clamp((width - 36) / 5, 64, 120) : clamp(height * 0.15, 64, 150);
  const small = clamp(height * 0.035, 19, 34);
  const titleSize = isTall ? Math.min(width * 0.245, height * 0.125) : clamp(height * 0.155, 50, 170);
  const middle = width / 2;
  const startX = middle - (block * 5) / 2;
  const side = Math.max(6, width * 0.025);
  const objectSize = !hasObject ? 0 : isTall ? clamp(height * 0.12, 72, 130) : Math.min(block * 1.25, startX - block * 0.12 - side);
  // From the top: title, what it is, the object, the button, from the beginning, what goes on. Each gets its share of what is left over.
  const heights = [isTall ? titleSize * 1.92 : titleSize * 0.95, small * 1.25, isTall ? objectSize : 0, block + 10, isBack ? 46 : 0, small * 2.5] as const;
  const count = heights.filter((each) => each > 0).length;
  const spare = rail - pitch - tape - heights.reduce((sum, each) => sum + each, 0);
  const gap = clamp(spare / count, 0, height * 0.045);
  let y = tape + Math.max(0, (spare - gap * (count - 1)) / 2);
  const [title, about, over, startY, againY, status] = heights.map((each) => {
    const top = y;
    if (each) y += each + gap;
    return top;
  }) as [number, number, number, number, number, number];
  return {
    width, height, isTall, tape, rail, ground, pitch, block, small, titleSize, title, about, status,
    picture: { width: Math.max(width, (height * 4) / 3) / SEEN, height: Math.max(height, (width * 3) / 4) / SEEN },
    start: { x: startX, y: startY, width: block * 5, height: block },
    again: isBack ? { x: middle - 110, y: againY, width: 220, height: 46 } : null,
    settings: { x: width - 122, y: 0, width: 118, height: tape },
    object: !hasObject ? null : isTall ? { x: middle - objectSize / 2, y: over, size: objectSize } : { x: startX - objectSize - block * 0.12, y: startY + (block - objectSize) / 2, size: objectSize },
    train: { x: middle - pitch * 3.1, y: rail - pitch },
  };
}
/** Where a block sits on its wagon. */
export const seatOf = ({ train, pitch }: Layout, index: number) => ({ x: train.x + (index + 0.13) * pitch, y: train.y - pitch * 0.08, size: pitch * 0.74 });
/** Where it says who made it, and can be pressed. */
export const makerSpot = ({ width, height, ground }: Layout) => ({ x: width / 2 - 100, y: height - Math.max(44, ground - 14), width: 200, height: 44 });
