import { type Color, colorOf, type Point, Sheet } from "../../collapse/wax.ts";

// A drawing that somebody cut out along its edge, with a white rim, on shiny paper that sticks. Only `scripts/draw-cards.ts` makes any, so all of it is for a page and not for a worker.

const PAPER = "#fffdf6";
export const blank = (width: number, height: number): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { width: Math.round(width), height: Math.round(height) });
export const contextOf = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => canvas.getContext("2d")!;
const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
export const mixed = (from: string, to: string, share: number): `#${string}` => `#${channels(from).map((value, i) => Math.round(value * (1 - share) + channels(to)[i]! * share).toString(16).padStart(2, "0")).join("")}`;

/** Printed ink first, then the crayon: its speckles show ink of the same colour, and not bare paper. */
class InkedSheet extends Sheet {
  ink = 0.92;
  override fill(points: readonly Point[], color: Color, look: Parameters<Sheet["fill"]>[2] = {}): this {
    if (this.ink) this.flat(points, mixed(colorOf(color), PAPER, 0.2), this.ink);
    return super.fill(points, color, look);
  }
}

/** The one part of a sticker that shines. */
export interface Foil {
  points: readonly Point[];
  /** Only where these crayons are. */
  on?: readonly Color[];
  /** The colour it starts with, round the wheel. */
  tint?: number;
  strength?: number;
  /** On white, where light alone wouldn't be seen. */
  isPale?: boolean;
}
export interface Sticker {
  canvas: HTMLCanvasElement;
  /** What the knife left. */
  shape: HTMLCanvasElement;
  /** White where it shines. */
  shine: HTMLCanvasElement;
  /** Dots to one unit. */
  scale: number;
  /** Of what the knife left, in units of the canvas. */
  bounds: { left: number; top: number; width: number; height: number };
}
export interface Drawn {
  width: number;
  height: number;
  draw: (sheet: Sheet) => void;
  foil?: readonly Foil[];
  /** The width of the white rim. */
  rim?: number;
  /** Half of the widest gap that the knife goes past. */
  close?: number;
  /** 0 for what is cut out of coloured paper. */
  ink?: number;
  /** A streak of light over all of it. */
  hasGloss?: boolean;
}

/** Larger by this many dots on all sides. */
function grown(shape: HTMLCanvasElement, by: number): HTMLCanvasElement {
  const larger = blank(shape.width, shape.height);
  const context = contextOf(larger);
  context.drawImage(shape, 0, 0);
  for (const share of [1, 0.55]) for (let i = 0; i < 40; i++) context.drawImage(shape, Math.cos((i / 40) * Math.PI * 2) * by * share, Math.sin((i / 40) * Math.PI * 2) * by * share);
  return larger;
}
function outsideOf(shape: HTMLCanvasElement): HTMLCanvasElement {
  const outside = blank(shape.width, shape.height);
  const context = contextOf(outside);
  context.fillRect(0, 0, outside.width, outside.height);
  context.globalCompositeOperation = "destination-out";
  context.drawImage(shape, 0, 0);
  return outside;
}
function withoutHoles(shape: HTMLCanvasElement): HTMLCanvasElement {
  const { width, height } = shape;
  const context = contextOf(shape);
  const image = context.getImageData(0, 0, width, height);
  const isOutside = new Uint8Array(width * height);
  isOutside[0] = 1;
  const next = [0];
  while (next.length > 0) {
    const i = next.pop()!;
    const x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j < 0 || j >= width * height || isOutside[j] || image.data[j * 4 + 3]! >= 128) continue;
      isOutside[j] = 1;
      next.push(j);
    }
  }
  for (let i = 0; i < width * height; i++) if (!isOutside[i]) image.data[i * 4 + 3] = 255;
  context.putImageData(image, 0, 0);
  return shape;
}
/** A knife goes in curves. */
function smoothed(shape: HTMLCanvasElement, by: number): HTMLCanvasElement {
  const smooth = blank(shape.width, shape.height);
  const context = contextOf(smooth);
  context.filter = `blur(${by}px)`;
  context.drawImage(shape, 0, 0);
  const image = context.getImageData(0, 0, smooth.width, smooth.height);
  for (let i = 0; i < image.data.length; i += 4) image.data.set([0, 0, 0, Math.max(0, Math.min(255, (image.data[i + 3]! - 128) * by * 1.6 + 128))], i);
  context.putImageData(image, 0, 0);
  return smooth;
}
function boundsOf(shape: HTMLCanvasElement, scale: number): Sticker["bounds"] {
  const { width, height } = shape;
  const { data } = contextOf(shape).getImageData(0, 0, width, height);
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]! > 128) [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  return { left: left / scale, top: top / scale, width: (right - left) / scale, height: (bottom - top) / scale };
}

/** Bands of a few pale colours, fine grooves across them, and one streak of light. */
function shimmer(context: CanvasRenderingContext2D, { points, tint = 0, strength = 0.6, isPale = false }: Foil): void {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const [width, height, size] = [right - left, bottom - top, Math.max(right - left, bottom - top)];
  const cover = () => context.fillRect(left, top, width, height);
  context.save();
  traced(context, points);
  context.clip();
  const bands = context.createLinearGradient(left, top, left + size, top + size * 0.8);
  for (let i = 0; i <= 12; i++) bands.addColorStop(i / 12, `hsl(${tint + i * 75} 95% ${isPale ? (i % 2 ? 88 : 78) : i % 2 ? 80 : 66}%)`);
  Object.assign(context, { globalCompositeOperation: isPale ? "multiply" : "hard-light", globalAlpha: strength, fillStyle: bands });
  cover();
  Object.assign(context, { globalCompositeOperation: "soft-light", globalAlpha: 0.8, lineWidth: 2.2 });
  for (let x = left - height; x < right; x += 9) {
    for (const [aside, color] of [[0, "#fff"], [4, "#000"]] as const) {
      context.strokeStyle = color;
      context.beginPath();
      context.moveTo(x + aside, bottom);
      context.lineTo(x + aside + height * 0.6, top);
      context.stroke();
    }
  }
  const streak = context.createLinearGradient(left, top, left + size * 0.9, top + size * 0.55);
  for (const [stop, light] of [[0.19, 0], [0.32, 0.95], [0.37, 0.25], [0.42, 0.6], [0.5, 0]] as const) streak.addColorStop(stop, `rgba(255,255,255,${light})`);
  Object.assign(context, { globalCompositeOperation: "screen", globalAlpha: 0.75, fillStyle: streak });
  cover();
  context.restore();
}
export function traced(context: CanvasRenderingContext2D, points: readonly Point[]): void {
  context.beginPath();
  for (const [x, y] of points) context.lineTo(x, y);
  context.closePath();
}
/** Rubs `layer` out wherever the drawing has none of these colours. */
function onlyOn(layer: CanvasRenderingContext2D, drawing: HTMLCanvasElement, colors: readonly Color[]): void {
  const { width, height } = drawing;
  const { data } = contextOf(drawing).getImageData(0, 0, width, height);
  const image = layer.getImageData(0, 0, width, height);
  const wanted = colors.flatMap((color) => [colorOf(color), mixed(colorOf(color), PAPER, 0.2)]).map(channels);
  for (let i = 0; i < data.length; i += 4) if (!wanted.some((color) => color.reduce((far, value, k) => far + Math.abs(data[i + k]! - value), 0) < 60)) image.data[i + 3] = 0;
  layer.putImageData(image, 0, 0);
}

export function sticker(seed: string, { width, height, draw, foil = [], rim = 13, close = 26, ink = 0.92, hasGloss = true }: Drawn, scale = 2): Sticker {
  const room = rim + close * 2 + 34;
  const sheet = new InkedSheet({ width: width + room * 2, height: height + room * 2, scale, seed, paper: PAPER });
  sheet.ink = ink;
  sheet.within(room, room, 1, () => draw(sheet));
  const drawing = sheet.canvas();
  const { width: across, height: down } = drawing;
  const cut = blank(across, down);
  const image = contextOf(cut).createImageData(across, down);
  for (const [i, isTouched] of sheet.touched.entries()) if (isTouched) image.data[i * 4 + 3] = 255;
  contextOf(cut).putImageData(image, 0, 0);
  // Out, and back in again: so the knife goes round and not into every gap.
  const shape = smoothed(outsideOf(grown(outsideOf(withoutHoles(grown(cut, (rim + close) * scale))), close * scale)), 3.2 * scale);
  const canvas = blank(across, down);
  const context = contextOf(canvas);
  context.drawImage(shape, 0, 0);
  context.globalCompositeOperation = "source-atop";
  context.drawImage(drawing, 0, 0);
  const shine = blank(across, down);
  for (const part of foil) {
    const layer = blank(across, down);
    const over = contextOf(layer);
    over.drawImage(canvas, 0, 0);
    over.setTransform(scale, 0, 0, scale, room * scale, room * scale);
    shimmer(over, part);
    // Whatever lies outside of it isn't foil.
    over.globalCompositeOperation = "destination-in";
    traced(over, part.points);
    over.fill();
    over.resetTransform();
    if (part.on) onlyOn(over, drawing, part.on);
    context.drawImage(layer, 0, 0);
    contextOf(shine).drawImage(layer, 0, 0);
  }
  recolored(shine, "#ffffff");
  // Vinyl is thick, and dark along its lower edge.
  const edge = outsideOf(shape);
  recolored(edge, "#5a4a4055");
  context.drawImage(edge, -2 * scale, -2.4 * scale);
  if (hasGloss) {
    const gloss = context.createLinearGradient(0, 0, across * 0.9, down * 0.7);
    for (const [stop, light] of [[0.12, 0], [0.24, 0.16], [0.3, 0.16], [0.301, 0.02], [0.34, 0.02], [0.341, 0.1], [0.38, 0.1], [0.42, 0]] as const) gloss.addColorStop(stop, `rgba(255,255,255,${light})`);
    context.fillStyle = gloss;
    context.fillRect(0, 0, across, down);
  }
  return { canvas, shape, shine, scale, bounds: boundsOf(shape, scale) };
}
export function recolored(canvas: HTMLCanvasElement, color: string | CanvasGradient): HTMLCanvasElement {
  const context = contextOf(canvas);
  context.save();
  context.resetTransform();
  Object.assign(context, { globalCompositeOperation: "source-in", globalAlpha: 1, fillStyle: color });
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.restore();
  return canvas;
}

/** One corner has come up: it is gone from the front, and its waxy back is folded over. `angle` says where that corner points, and `depth` is in units. */
export function peeled(whole: Sticker, angle: number, depth: number): Sticker {
  const { canvas, shape, shine, scale } = whole;
  const { width, height } = canvas;
  const [nx, ny] = [Math.cos(angle), Math.sin(angle)];
  const { data } = contextOf(shape).getImageData(0, 0, width, height);
  let farthest = -Infinity;
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) if (data[(y * width + x) * 4 + 3]! > 128) farthest = Math.max(farthest, x * nx + y * ny);
  const [fold, deep, far] = [farthest - depth * scale, depth * scale, width + height];
  /** Everything on one side of the fold. */
  const beyond = (context: CanvasRenderingContext2D, way: 1 | -1) => {
    const at = (along: number, out: number): Point => [nx * (fold + out) - ny * along, ny * (fold + out) + nx * along];
    traced(context, [at(-far, 0), at(far, 0), at(far, way * far), at(-far, way * far)]);
    context.clip();
  };
  const kept = (from: HTMLCanvasElement) => {
    const rest = blank(width, height);
    const context = contextOf(rest);
    context.save();
    beyond(context, -1);
    context.drawImage(from, 0, 0);
    context.restore();
    return rest;
  };
  const flap = blank(width, height);
  const context = contextOf(flap);
  context.setTransform(1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * ny, 1 - 2 * ny * ny, 2 * fold * nx, 2 * fold * ny);
  beyond(context, 1);
  context.drawImage(shape, 0, 0);
  const back = blank(width, height);
  contextOf(back).drawImage(flap, 0, 0);
  const wax = context.createLinearGradient(nx * fold, ny * fold, nx * (fold - deep), ny * (fold - deep));
  for (const [stop, color] of [[0, "#b9a68f"], [0.16, "#fff9ec"], [0.4, "#efe2cc"], [1, "#d6c3a6"]] as const) wax.addColorStop(stop, color);
  recolored(back, wax);
  const front = kept(canvas);
  const over = contextOf(front);
  Object.assign(over, { shadowColor: "#1a0c0688", shadowBlur: 12 * scale, shadowOffsetX: -nx * 7 * scale, shadowOffsetY: (3 - ny * 7) * scale });
  over.drawImage(back, 0, 0);
  const light = kept(shine);
  contextOf(light).globalCompositeOperation = "destination-out";
  contextOf(light).drawImage(back, 0, 0);
  return { ...whole, canvas: front, shine: light };
}

/** Small letters need air between them more than they need to be fat. */
const boldness = (size: number) => (size < 100 ? { bold: 0.023, space: 0.026 } : { bold: 0.032, space: 0 });
let ruler: Sheet | undefined;
/** Of one line, in letters cut out of paper. */
export function lettersWidth(text: string, size: number): number {
  const { bold, space } = boldness(size);
  ruler ??= new Sheet({ width: 4, height: 4, seed: "ruler" });
  return ruler.widthOf(text, size) + text.length * size * (bold + space);
}
/** Letters cut out of coloured paper: each a little crooked, and gone over until it is bold. */
export function letters(lines: readonly string[], size: number, { isCentred = false, rim = 9 } = {}): Sticker {
  const { bold } = boldness(size);
  const widths = lines.map((line) => lettersWidth(line, size));
  const width = Math.max(...widths);
  return sticker(lines.join(), {
    width, height: size * LINE * (lines.length - 1) + size * 1.12, rim, close: size * 0.1, ink: 0, hasGloss: false,
    draw: (sheet) => {
      for (const [row, text] of lines.entries()) {
        let x = isCentred ? (width - widths[row]!) / 2 : 0;
        for (const letter of text) {
          if (letter !== " ") cutOut(sheet, letter, x, size * 0.86 + row * size * LINE, size, bold);
          x += lettersWidth(letter, size);
        }
      }
    },
  });
}
export const LINE = 0.94;
function cutOut(sheet: Sheet, letter: string, x: number, y: number, size: number, bold: number): void {
  const tilt = (sheet.random.next() - 0.5) * 0.11;
  const drop = (sheet.random.next() - 0.5) * size * 0.07;
  if (letter === "t") return cutOutT(sheet, x, y + drop, size, bold);
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7]] as const) sheet.write(letter, x + dx * size * bold, y + drop + dy * size * bold, size, "red", { tilt, press: 1, loose: 0 });
}
/** The one of the lettering has no foot, and cut out of paper it is an f. */
function cutOutT(sheet: Sheet, x: number, y: number, size: number, bold: number): void {
  const thick = size * (0.075 + bold * 2);
  const at = (dx: number, up: number): Point => [x + dx * size, y - up * size];
  for (let coat = 0; coat < 2; coat++) sheet.line([at(0.15, 0.66), at(0.145, 0.3), at(0.15, 0.1), at(0.2, 0.03), at(0.29, 0.04)], "red", thick, 1, 0.4).line([at(0.01, 0.45), at(0.29, 0.46)], "red", thick, 1, 0.4);
}
