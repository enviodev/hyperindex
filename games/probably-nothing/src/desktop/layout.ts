import { OPENING, TUBE } from "../world/television-size.ts";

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
  /** There is no room for two lines where one will do. */
  isLow: boolean;
  /** The television's own glass, with the middle of this one in its middle: as high, and as wide as it is in the room. */
  tube: { width: number; height: number };
  /** The strip of tape at the top. It keeps clear of the round corners. */
  tape: Spot;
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
  /** From the beginning, for somebody who has been here. Beside the button where the glass is low. */
  again: Spot | null;
  /** On the strip of tape: the sound, on or off, and the way to the settings. */
  sound: Spot;
  settings: Spot;
  object: { x: number; y: number; size: number } | null;
  train: { x: number; y: number };
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
export const tapeOf = (height: number) => clamp(height * 0.062, 44, 60);

/** How far a corner of that radius reaches in from the side, so deep below the edge. */
export const cornerAt = (radius: number, depth: number): number => (depth >= radius ? 0 : radius - Math.sqrt(radius ** 2 - (radius - depth) ** 2));
const LOW = 420;

/** Where everything is, in the pixels of the glass. `corner` is how round its corners are. */
export function layoutOf(width: number, height: number, { hasObject = false, isBack = false, corner = 0 } = {}): Layout {
  const isTall = height > width * 1.1;
  const isLow = !isTall && height < LOW;
  const tube = { width: (height * TUBE.width) / OPENING.height, height: (height * TUBE.height) / OPENING.height };
  /** What is still free once the frame of the television has come to where it is in the room. */
  const free = Math.min(width, (height * OPENING.width) / OPENING.height);
  const middle = width / 2;
  const deep = tapeOf(height);
  const tapeTop = Math.max(5, height * 0.01);
  const long = free - 2 * (cornerAt(corner, tapeTop + 2) + 7);
  const tape = { x: middle - long / 2, y: tapeTop, width: long, height: deep };
  const ground = clamp(height * 0.1, 44, 84);
  const rail = height - ground;
  const pitch = isTall ? clamp((width - 24) / 6.3, 44, 84) : clamp(height * 0.105, 40, 92);
  const block = isTall ? clamp((width - 36) / 5, 64, 120) : clamp(height * 0.15, 64, 150);
  const small = clamp(height * 0.035, 19, 34);
  const titleSize = isTall ? Math.min(width * 0.245, height * 0.125) : clamp(height * 0.155, 50, 170);
  const startX = middle - (block * 5) / 2;
  const side = middle - free / 2 + Math.max(6, free * 0.025);
  const objectSize = !hasObject ? 0 : isTall ? clamp(height * 0.12, 72, 130) : Math.min(block * 1.25, startX - block * 0.12 - side);
  // From the top: title, what it is, the object, the button, from the beginning, what goes on. Each gets its share of what is left over.
  const heights = [isTall ? titleSize * 1.92 : titleSize * 0.95, small * 1.25, isTall ? objectSize : 0, block + 10, isBack && !isLow ? 46 : 0, small * (isLow ? 1.25 : 2.5)] as const;
  const count = heights.filter((each) => each > 0).length;
  const spare = rail - pitch - tapeTop - deep - heights.reduce((sum, each) => sum + each, 0);
  const gap = clamp(spare / count, 0, height * 0.045);
  let y = tapeTop + deep + Math.max(0, (spare - gap * (count - 1)) / 2);
  const [title, about, over, startY, againY, status] = heights.map((each) => {
    const top = y;
    if (each) y += each + gap;
    return top;
  }) as [number, number, number, number, number, number];
  return {
    width, height, isTall, isLow, tube, tape, rail, ground, pitch, block, small, titleSize, title, about, status,
    start: { x: startX, y: startY, width: block * 5, height: block },
    again: !isBack ? null : isLow ? { x: startX + block * 5 + 14, y: startY + (block - 46) / 2, width: 122, height: 46 } : { x: middle - 110, y: againY, width: 220, height: 46 },
    settings: { x: tape.x + tape.width - 106, y: tapeTop, width: 106, height: deep },
    sound: { x: tape.x + tape.width - 106 - 52, y: tapeTop, width: 48, height: deep },
    object: !hasObject ? null : isTall ? { x: middle - objectSize / 2, y: over, size: objectSize } : { x: startX - objectSize - block * 0.12, y: startY + (block - objectSize) / 2, size: objectSize },
    train: { x: middle - pitch * 3.1, y: rail - pitch },
  };
}
/** Where a block sits on its wagon. */
export const seatOf = ({ train, pitch }: Layout, index: number) => ({ x: train.x + (index + 0.13) * pitch, y: train.y - pitch * 0.08, size: pitch * 0.74 });
/** Where it says who made it, and can be pressed. */
export const makerSpot = ({ width, height, ground }: Layout) => ({ x: width / 2 - 100, y: height - Math.max(44, ground - 14), width: 200, height: 44 });
