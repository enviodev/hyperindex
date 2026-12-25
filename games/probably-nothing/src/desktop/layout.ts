import type { PaperId } from "../story/desktop-words.ts";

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
  icon: number;
  icons: (Spot & { id: PaperId })[];
  title: number;
  about: number;
  status: number;
  start: Spot;
  object: { x: number; y: number; size: number } | null;
  train: { x: number; y: number };
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
const ICONS_TALL: PaperId[] = ["explorer", "cold", "press"];
const ICONS_WIDE: PaperId[] = ["explorer", "cold", "press", "socks", "solitaire"];

/** Where everything is, in the pixels of the window. */
export function layoutOf(width: number, height: number, hasObject: boolean): Layout {
  const isTall = height > width * 1.1;
  const tape = clamp(height * 0.062, 44, 60);
  const ground = clamp(height * 0.1, 42, 84);
  const rail = height - ground;
  const pitch = isTall ? clamp((width - 24) / 6.3, 48, 84) : clamp(height * 0.105, 48, 92);
  const block = isTall ? clamp((width - 36) / 5, 64, 120) : clamp(height * 0.15, 64, 150);
  const small = clamp(height * 0.035, 19, 34);
  const titleSize = isTall ? Math.min(width * 0.245, height * 0.125) : clamp(height * 0.155, 50, 170);
  const iconRow = isTall ? clamp(height * 0.125, 84, 130) : 0;
  const middle = width / 2;
  const startX = middle - (block * 5) / 2;
  const icon = isTall ? iconRow - 26 : clamp(height * 0.13, 58, 104);
  const cell = isTall ? { width: Math.min(150, (width - 8) / 3), height: iconRow } : { width: Math.max(112, icon * 1.5), height: icon + 28 };
  const side = Math.max(6, width * 0.025);
  // Beside the button, it has what the icons leave.
  const objectSize = !hasObject ? 0 : isTall ? clamp(height * 0.12, 72, 130) : Math.min(block * 1.25, startX - block * 0.12 - side - cell.width);
  // From the top: title, what it is, the object, the button, what goes on, the icons. Each gets its share of what is left over.
  const heights = [isTall ? titleSize * 1.92 : titleSize * 0.95, small * 1.25, isTall ? objectSize : 0, block + 10, small * 2.5, iconRow] as const;
  const count = heights.filter((each) => each > 0).length;
  const spare = rail - pitch - tape - heights.reduce((sum, each) => sum + each, 0);
  const gap = clamp(spare / count, 0, height * 0.045);
  let y = tape + Math.max(0, (spare - gap * (count - 1)) / 2);
  const [title, about, over, startY, status, row] = heights.map((each) => {
    const top = y;
    if (each) y += each + gap;
    return top;
  }) as [number, number, number, number, number, number];
  const step = (rail - tape - 12) / 3;
  return {
    width, height, isTall, tape, rail, ground, pitch, block, small, titleSize, icon, title, about, status,
    picture: { width: Math.max(width, (height * 4) / 3) / SEEN, height: Math.max(height, (width * 3) / 4) / SEEN },
    icons: isTall
      ? ICONS_TALL.map((id, i) => ({ id, x: middle + (i - 1.5) * cell.width, y: row, ...cell }))
      : ICONS_WIDE.map((id, i) => ({ id, x: i < 3 ? side : width - side - cell.width, y: tape + 8 + (i % 3) * step + (step - cell.height) / 2, ...cell })),
    start: { x: startX, y: startY, width: block * 5, height: block },
    object: !hasObject ? null : isTall ? { x: middle - objectSize / 2, y: over, size: objectSize } : { x: startX - objectSize - block * 0.12, y: startY + (block - objectSize) / 2, size: objectSize },
    train: { x: middle - pitch * 3.1, y: rail - pitch },
  };
}
/** Where a block sits on its wagon. */
export const seatOf = ({ train, pitch }: Layout, index: number) => ({ x: train.x + (index + 0.13) * pitch, y: train.y - pitch * 0.08, size: pitch * 0.74 });
/** Where the line about Envio is, and can be pressed. */
export const makerSpot = ({ width, height, ground }: Layout) => ({ x: Math.max(4, width / 2 - 190), y: height - Math.max(44, ground - 14), width: Math.min(380, width - 8), height: 44 });
