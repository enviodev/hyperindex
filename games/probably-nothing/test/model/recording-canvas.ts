import { parseFont, widthOf } from "./font-widths.ts";

/** Words as they were written on a canvas, in its pixels from the top left corner. `x`, `y` is the middle of them. */
export interface Lettering {
  text: string;
  family: string;
  weight: number;
  /** How high the letters are, however the canvas was stretched as they were written. */
  pixels: number;
  x: number;
  y: number;
  width: number;
  /** Radians. */
  turned: number;
  color: string;
  /** What was last filled below them, if that was one plain colour. */
  ground: string | null;
}
type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
const STILL: Matrix = [1, 0, 0, 1, 0, 0];
const times = ([a, b, c, d, e, f]: Matrix, [A, B, C, D, E, F]: Matrix): Matrix => [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
const at = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f });

interface Pen {
  fillStyle: unknown;
  strokeStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  lineWidth: number;
  matrix: Matrix;
}
interface Filled {
  color: string | null;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const papers = new WeakMap<object, Paper>();
/** What was written on a canvas that `recordsWords` has been given. Null for any other picture. */
export const paperOf = (canvas: unknown): Paper | null => (typeof canvas === "object" && canvas !== null ? (papers.get(canvas) ?? null) : null);
/** Gives a canvas of the page a pen that paints nothing, and remembers every word. */
export function recordsWords<T extends HTMLCanvasElement>(canvas: T): T {
  const paper = new Paper(canvas);
  papers.set(canvas, paper);
  Object.defineProperties(canvas, {
    width: { get: () => paper.width, set: (width: number) => (paper.width = width) },
    height: { get: () => paper.height, set: (height: number) => (paper.height = height) },
    getContext: { value: (kind: string) => (kind === "2d" ? paper.pen : null) },
    toDataURL: { value: () => "data:," },
    toBlob: { value: (done: (blob: Blob) => void) => done(new Blob()) },
  });
  return canvas;
}

/** Enough of a canvas for whatever draws in the game. It remembers the words that are on it now, and what those are written on. */
export class Paper {
  private wide = 300;
  private high = 150;
  letterings: Lettering[] = [];
  private filled: Filled[] = [];
  readonly pen: object;

  constructor(canvas: HTMLCanvasElement) {
    this.pen = this.makePen(canvas);
  }
  get width(): number {
    return this.wide;
  }
  /** Any size wipes it, the same one too. */
  set width(width: number) {
    this.wide = Math.floor(width);
    this.wipe();
  }
  get height(): number {
    return this.high;
  }
  set height(height: number) {
    this.high = Math.floor(height);
    this.wipe();
  }

  private wipe(): void {
    this.letterings = [];
    this.filled = [];
  }
  private fill(color: unknown, matrix: Matrix, [x, y, width, height]: readonly [number, number, number, number]): void {
    const corners = [at(matrix, x, y), at(matrix, x + width, y), at(matrix, x, y + height), at(matrix, x + width, y + height)];
    const [xs, ys] = [corners.map((corner) => corner.x), corners.map((corner) => corner.y)];
    const box = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    this.filled.push({ color: typeof color === "string" ? color : null, ...box });
    // Whatever was written there can't be read any more.
    this.letterings = this.letterings.filter((words) => !(words.x > box.left && words.x < box.right && words.y > box.top && words.y < box.bottom));
  }

  private makePen(canvas: HTMLCanvasElement): object {
    const paper = this;
    let pen: Pen = { fillStyle: "#000000", strokeStyle: "#000000", font: "10px sans-serif", textAlign: "start", textBaseline: "alphabetic", globalAlpha: 1, lineWidth: 1, matrix: STILL };
    const kept: Pen[] = [];
    let path: { x: number; y: number }[] = [];
    let box: [number, number, number, number] | null = null;
    const move = (by: Matrix) => void (pen.matrix = times(pen.matrix, by));
    const gradient = { addColorStop() {} };
    const pixels = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(Math.max(0, Math.floor(width) * Math.floor(height) * 4)) });
    const write = (text: string, x: number, y: number, squeezedTo = Infinity) => {
      const { family, weight, pixels: size } = parseFont(pen.font);
      const [a, b, c, d] = pen.matrix;
      const width = Math.min(squeezedTo, widthOf(String(text), pen.font));
      const left = pen.textAlign === "center" ? x - width / 2 : pen.textAlign === "right" || pen.textAlign === "end" ? x - width : x;
      // The middle of small letters is about a third of a letter above the line that they stand on.
      const middle = { middle: 0, top: size / 2, hanging: size / 2, bottom: -size / 2, alphabetic: -size * 0.32 }[pen.textBaseline] ?? 0;
      const spot = at(pen.matrix, left + width / 2, y + middle);
      const ground = paper.filled.findLast((one) => spot.x >= one.left && spot.x <= one.right && spot.y >= one.top && spot.y <= one.bottom);
      if (String(text).trim() && pen.globalAlpha > 0.05) paper.letterings.push({ text: String(text), family, weight, pixels: size * Math.hypot(c, d), ...spot, width: width * Math.hypot(a, b), turned: Math.atan2(b, a), color: typeof pen.fillStyle === "string" ? pen.fillStyle : "", ground: ground?.color ?? null });
    };
    const does: Record<string, unknown> = {
      canvas,
      save: () => void kept.push({ ...pen }),
      restore: () => void (pen = kept.pop() ?? pen),
      translate: (x: number, y: number) => move([1, 0, 0, 1, x, y]),
      scale: (x: number, y: number) => move([x, 0, 0, y, 0, 0]),
      rotate: (angle: number) => move([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]),
      transform: (...by: Matrix) => move(by),
      setTransform: (...to: Matrix) => void (pen.matrix = to.length === 6 ? to : STILL),
      resetTransform: () => void (pen.matrix = STILL),
      beginPath: () => void ([path, box] = [[], null]),
      moveTo: (x: number, y: number) => void path.push({ x, y }),
      lineTo: (x: number, y: number) => void path.push({ x, y }),
      rect: (...to: [number, number, number, number]) => void (box = to),
      roundRect: (x: number, y: number, width: number, height: number) => void (box = [x, y, width, height]),
      fill: () => box && paper.fill(pen.fillStyle, pen.matrix, box),
      fillRect: (...to: [number, number, number, number]) => paper.fill(pen.fillStyle, pen.matrix, to),
      clearRect: (...to: [number, number, number, number]) => paper.fill(null, pen.matrix, to),
      fillText: write,
      measureText: (text: string) => {
        const { pixels: size } = parseFont(pen.font), width = widthOf(String(text), pen.font);
        return { width, actualBoundingBoxAscent: size * 0.7, actualBoundingBoxDescent: size * 0.2, fontBoundingBoxAscent: size * 0.9, fontBoundingBoxDescent: size * 0.3, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width };
      },
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      createConicGradient: () => gradient,
      createPattern: () => ({ setTransform() {} }),
      getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
      createImageData: pixels,
      isPointInPath: () => false,
    };
    return new Proxy(does, {
      get: (_, name) => (name in does ? does[name as string] : name in pen ? pen[name as keyof Pen] : () => {}),
      set: (_, name, value) => {
        if (name in pen) (pen as unknown as Record<PropertyKey, unknown>)[name] = value;
        return true;
      },
    });
  }
}
