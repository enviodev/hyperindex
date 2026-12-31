import { parseFont, widthOf } from "./font-widths.ts";
import { colorOf, Gradient, hexOf, lightnessOf, type Matrix, mixed, Outline, type Paint, paintOf, Path, type Point, placed, type Rgba, STILL, times, undone } from "./paints.ts";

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
  /** What they are written with, as it looks on their ground. Empty if nobody knows. */
  color: string;
  /** What is below them, with whatever shines through. Null if that is a photograph or a pattern, or if there is nothing. */
  ground: string | null;
  /** Nobody has filled anything below them: they stand on whatever their picture is stuck on. */
  isOnNothing: boolean;
  /** How much further they could go before one end leaves the paper, as a share of their width. Less than nothing if they are over it. */
  room: number;
}

interface Pen {
  fillStyle: unknown;
  strokeStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  lineWidth: number;
  globalCompositeOperation: string;
  matrix: Matrix;
  /** Nothing is painted outside of all of these. */
  clips: readonly Outline[];
}
/** The boxes that were filled, for whoever wants the plain colours of a picture. */
interface Filled {
  color: string | null;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whatever was painted, the last on top. */
interface Layer {
  outline: Outline;
  clips: readonly Outline[];
  paint: Paint;
}
const NOTHING: Rgba = [0, 0, 0, 0];
/** Of words, from their middle, for what they stand on. */
const ALONG = [-0.45, -0.22, 0, 0.22, 0.45];
/** What is fainter than this is a tint or a stain, and no paper. */
const SOLID = 0.5;
/** Of the height of letters: how far apart those of one word may be written, and from where on that is the gap between two words. */
const LETTERS = { apart: 0.6, gap: 0.14 };
/** Of the height of letters, from their middle to where ink ends. */
const INK_REACHES = 0.3;
/** Of the width of words: nobody asks for more room than this beside them. */
const ROOM_ENOUGH = 0.25;

/** What is to be seen at a place, or null if nobody knows. Nothing at all is see-through. */
function colorAt(layers: readonly Layer[], point: Point): Rgba | null {
  let seen: Rgba | null = NOTHING;
  for (const { outline, clips, paint } of layers) {
    if (!outline.has(point) || !clips.every((clip) => clip.has(point))) continue;
    const color = paint(point);
    if (color === NOTHING || !color || color[3] === 1) seen = color;
    else if (seen) seen = mixed(color, seen);
  }
  return seen;
}

/** Whoever is in here is told of all words, on every canvas, as they are written. A word that comes letter by letter is told of again with each. */
export const readers = new Set<(words: Lettering) => void>();

/** A place on words: `share` of their width from their middle, and so much of their height up or down from it. */
const along = ({ x, y, width, pixels, turned }: Lettering, share: number, down = 0): Point => ({ x: x + Math.cos(turned) * width * share - Math.sin(turned) * pixels * down, y: y + Math.sin(turned) * width * share + Math.cos(turned) * pixels * down });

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
  private layers: Layer[] = [];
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

  /** What is to be seen at a place of it. Null if nobody knows, as on a photograph. */
  colorAt(point: Point): Rgba | null {
    return colorAt(this.layers, point);
  }

  private wipe(): void {
    this.letterings = [];
    this.filled = [];
    this.layers = [];
  }
  /** Only for the list of plain boxes. */
  private fill(color: unknown, matrix: Matrix, [x, y, width, height]: readonly [number, number, number, number]): void {
    const corners = [placed(matrix, x, y), placed(matrix, x + width, y), placed(matrix, x, y + height), placed(matrix, x + width, y + height)];
    const [xs, ys] = [corners.map((corner) => corner.x), corners.map((corner) => corner.y)];
    this.filled.push({ color: typeof color === "string" ? color : null, left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) });
  }

  /** Paints a shape, and whatever is below it can't be seen any more. */
  private lay(layer: Layer): void {
    const { outline, clips, paint } = layer;
    const isIn = (point: Point) => outline.has(point) && clips.every((clip) => clip.has(point));
    const isSolid = (paint({ x: (outline.left + outline.right) / 2, y: (outline.top + outline.bottom) / 2 })?.[3] ?? 1) >= SOLID;
    // Every tag has a place on one large sheet, which is written on again and again.
    if (isSolid && clips.length === 0 && outline.isBox) this.layers = this.layers.filter((one) => !outline.holds(one.outline));
    this.layers.push(layer);
    for (const words of this.letterings) {
      if (isSolid || !ALONG.every((share) => isIn(along(words, share)))) continue;
      // A tint goes over the ink as well.
      const tint = paint(words);
      for (const what of ["color", "ground"] as const) {
        const below = colorOf(words[what] ?? "");
        if (tint && below) words[what] = hexOf(mixed(tint, below));
      }
    }
    if (isSolid) this.letterings = this.letterings.filter((words) => !isIn(words));
  }
  /** As if nothing had ever been painted there. */
  private empty(outline: Outline): void {
    this.letterings = this.letterings.filter((words) => !outline.has(words));
    this.layers = this.layers.filter((one) => !outline.holds(one.outline));
    if (this.layers.length > 0) this.layers.push({ outline, clips: [], paint: () => NOTHING });
  }
  /** Works out what words stand on, and whether they fit on it. */
  private measure(words: Lettering, ink: Paint, clips: readonly Outline[]): void {
    const grounds = ALONG.map((share) => colorAt(this.layers, along(words, share)));
    // A scratch below one letter isn't what a word stands on.
    const ground = grounds.includes(null) ? null : [...(grounds as Rgba[])].sort((one, other) => lightnessOf(one) - lightnessOf(other))[Math.floor(ALONG.length / 2)]!;
    words.isOnNothing = ground !== null && ground[3] < SOLID;
    words.ground = ground && !words.isOnNothing ? hexOf(ground) : null;
    const color = ink(words);
    words.color = color ? hexOf(ground && !words.isOnNothing ? mixed(color, ground) : color) : "";
    const isPaper = ({ outline, paint }: Layer) => outline.has(words) && (paint(words)?.[3] ?? 1) >= SOLID;
    const paper = this.layers.findLast(isPaper)?.outline;
    const isOn = (point: Point) => point.x >= 0 && point.y >= 0 && point.x <= this.wide && point.y <= this.high && clips.every((clip) => clip.has(point)) && (!paper || paper.has(point));
    const fits = (room: number) => [-1, 1].every((end) => [-1, 1].every((up) => isOn(along(words, end * (0.5 + room), up * INK_REACHES))));
    let [least, most] = [-0.5, ROOM_ENOUGH];
    if (fits(most)) least = most;
    else for (let i = 0; i < 10; i++) {
      const middle = (least + most) / 2;
      if (fits(middle)) least = middle;
      else most = middle;
    }
    words.room = least;
  }
  /** Puts what is on another canvas, or on a part of it, on this one. */
  private copy(from: Paper, matrix: Matrix, back: (point: Point) => Point, layer: Layer): void {
    // As they are now: some canvases are drawn on themselves.
    const [written, layers] = [from.letterings.map((words) => ({ ...words })), [...from.layers]];
    this.lay({ ...layer, paint: (point) => colorAt(layers, back(point)) });
    for (const words of written) {
      const [start, end] = [-0.5, 0.5].map((share) => along(words, share)).map(({ x, y }) => placed(matrix, x, y)) as [Point, Point];
      const middle = placed(matrix, words.x, words.y);
      if (!layer.outline.has(middle)) continue;
      const pixels = words.pixels * Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
      // An outline is made by drawing the same picture all round itself.
      if (this.letterings.some((other) => other.text === words.text && Math.hypot(other.x - middle.x, other.y - middle.y) < pixels / 2)) continue;
      this.letterings.push({ ...words, ...middle, pixels, width: Math.hypot(end.x - start.x, end.y - start.y), turned: Math.atan2(end.y - start.y, end.x - start.x) });
    }
  }

  private makePen(canvas: HTMLCanvasElement): object {
    const paper = this;
    let pen: Pen = { fillStyle: "#000000", strokeStyle: "#000000", font: "10px sans-serif", textAlign: "start", textBaseline: "alphabetic", globalAlpha: 1, lineWidth: 1, globalCompositeOperation: "source-over", matrix: STILL, clips: [] };
    const kept: Pen[] = [];
    const path = new Path();
    let box: [number, number, number, number] | null = null;
    /** Whoever writes letter by letter goes on with this one. */
    let spelt: { words: Lettering; start: Point; end: Point; font: string; fillStyle: unknown } | null = null;
    const move = (by: Matrix) => void (pen.matrix = times(pen.matrix, by));
    const lay = (outline: Outline, paint = paintOf(pen.fillStyle, pen.matrix, pen.globalAlpha)) => {
      if (pen.globalCompositeOperation.endsWith("over") || pen.globalCompositeOperation === "source-atop") paper.lay({ outline, clips: pen.clips, paint });
    };
    const boxOutline = (matrix: Matrix, ...to: readonly [number, number, number, number]) => {
      const around = new Path();
      around.box(matrix, ...to);
      return around.outline;
    };
    const pixels = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(Math.max(0, Math.floor(width) * Math.floor(height) * 4)) });
    const write = (text: string, x: number, y: number, squeezedTo = Infinity) => {
      const { family, weight, pixels: size } = parseFont(pen.font);
      const [a, b, c, d] = pen.matrix;
      const width = Math.min(squeezedTo, widthOf(String(text), pen.font));
      const left = pen.textAlign === "center" ? x - width / 2 : pen.textAlign === "right" || pen.textAlign === "end" ? x - width : x;
      // The middle of small letters is about a third of a letter above the line that they stand on.
      const middle = { middle: 0, top: size / 2, hanging: size / 2, bottom: -size / 2, alphabetic: -size * 0.32 }[pen.textBaseline] ?? 0;
      if (!String(text).trim() || pen.globalAlpha <= 0.05) return;
      const [start, end] = [placed(pen.matrix, left, y + middle), placed(pen.matrix, left + width, y + middle)];
      const tall = size * Math.hypot(c, d);
      const gap = spelt && [...String(text)].length === 1 && spelt.font === pen.font && spelt.fillStyle === pen.fillStyle ? Math.hypot(start.x - spelt.end.x, start.y - spelt.end.y) : Infinity;
      const isNext = gap < tall * LETTERS.apart && paper.letterings.at(-1) === spelt!.words;
      const words = isNext ? spelt!.words : { text: "", family, weight, pixels: tall, x: 0, y: 0, width: 0, turned: 0, color: "", ground: null, isOnNothing: false, room: 0 };
      const from = isNext ? spelt!.start : start;
      Object.assign(words, { text: `${words.text}${isNext && gap > tall * LETTERS.gap ? " " : ""}${text}`, x: (from.x + end.x) / 2, y: (from.y + end.y) / 2, width: Math.hypot(end.x - from.x, end.y - from.y), turned: isNext ? Math.atan2(end.y - from.y, end.x - from.x) : Math.atan2(b, a) });
      paper.measure(words, paintOf(pen.fillStyle, pen.matrix, pen.globalAlpha), pen.clips);
      if (!isNext) paper.letterings.push(words);
      spelt = [...String(text)].length === 1 ? { words, start: from, end, font: pen.font, fillStyle: pen.fillStyle } : null;
      for (const read of readers) read(words);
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
      beginPath: () => void (path.begin(), (box = null)),
      moveTo: (x: number, y: number) => path.move(placed(pen.matrix, x, y)),
      lineTo: (x: number, y: number) => path.line(placed(pen.matrix, x, y)),
      rect: (...to: [number, number, number, number]) => (path.box(pen.matrix, ...to), void (box = to)),
      roundRect: (x: number, y: number, width: number, height: number, round: unknown = 0) => (path.box(pen.matrix, x, y, width, height, Number([round].flat()[0])), void (box = [x, y, width, height])),
      arc: (x: number, y: number, r: number, from: number, to: number, isBack?: boolean) => path.arc(pen.matrix, x, y, r, r, 0, from, to, isBack),
      ellipse: (x: number, y: number, wide: number, high: number, turn: number, from: number, to: number, isBack?: boolean) => path.arc(pen.matrix, x, y, wide, high, turn, from, to, isBack),
      quadraticCurveTo: (...numbers: number[]) => path.curve(pen.matrix, ...numbers),
      bezierCurveTo: (...numbers: number[]) => path.curve(pen.matrix, ...numbers),
      // A shape that was made elsewhere isn't known here.
      clip: (shape?: unknown) => void (typeof shape === "object" || (pen.clips = [...pen.clips, path.outline])),
      fill: (shape?: unknown) => {
        if (typeof shape === "object") return;
        lay(path.outline);
        if (box) paper.fill(pen.fillStyle, pen.matrix, box);
      },
      fillRect: (...to: [number, number, number, number]) => {
        lay(boxOutline(pen.matrix, ...to));
        paper.fill(pen.fillStyle, pen.matrix, to);
      },
      drawImage: (image: { width: number; height: number }, ...numbers: number[]) => {
        const { width, height } = image;
        const [fromX, fromY, fromWide, fromHigh, x, y, wide, high] = numbers.length === 8 ? (numbers as [number, number, number, number, number, number, number, number]) : ([0, 0, width, height, numbers[0]!, numbers[1]!, numbers[2] ?? width, numbers[3] ?? height] as const);
        const onto = times(pen.matrix, [wide / fromWide, 0, 0, high / fromHigh, x - (fromX * wide) / fromWide, y - (fromY * high) / fromHigh]);
        const outline = boxOutline(pen.matrix, x, y, wide, high);
        const source = paperOf(image);
        const isPlain = pen.globalCompositeOperation === "source-over" && pen.globalAlpha >= SOLID;
        if (source && isPlain) paper.copy(source, onto, (point) => placed(undone(onto), point.x, point.y), { outline, clips: pen.clips, paint: () => null });
        else if (!source) lay(outline, () => null);
      },
      clearRect: (...to: [number, number, number, number]) => {
        paper.empty(boxOutline(pen.matrix, ...to));
        paper.fill(null, pen.matrix, to);
      },
      fillText: write,
      measureText: (text: string) => {
        const { pixels: size } = parseFont(pen.font), width = widthOf(String(text), pen.font);
        return { width, actualBoundingBoxAscent: size * 0.7, actualBoundingBoxDescent: size * 0.2, fontBoundingBoxAscent: size * 0.9, fontBoundingBoxDescent: size * 0.3, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width };
      },
      createLinearGradient: Gradient.linear,
      createRadialGradient: Gradient.radial,
      createConicGradient: () => ({ addColorStop() {} }),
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
