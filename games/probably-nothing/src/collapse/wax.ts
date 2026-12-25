import { clamp, Random } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";

export type Point = readonly [x: number, y: number];
/** A box of crayons, and one pencil. */
export const WAX = {
  red: "#d23a2a", orange: "#ec7f22", yellow: "#f4c01f", green: "#3c9a50", lime: "#8fbf3f", blue: "#2b63b8", sky: "#74b4e0", ice: "#bfe3f2", pink: "#ef8fab", peach: "#f3b98d",
  brown: "#83502b", tan: "#cf9756", grey: "#8b8783", black: "#2f2925", purple: "#7a4c9f", lilac: "#b795d0", white: "#fffdf6", pencil: "#6d6862",
  // As near as a crayon gets to the colours of the real things that toys and masks are about.
  rose: "#ffb3d6", magenta: "#ff2e8c", teal: "#2f9c95", jade: "#3fb37a", slate: "#638596", violet: "#aba0f3", coral: "#ff8552", flame: "#fc621e", ember: "#d64509", cocoa: "#5a2a1c", butter: "#f8e08a", amber: "#fcc169", cream: "#ffedec", silver: "#c3c8ce", navy: "#2a386b", charcoal: "#3b3a44",
} as const;
/** A crayon out of the box, or one that was bought by itself. */
export type Color = keyof typeof WAX | `#${string}`;
export const colorOf = (color: Color): string => (color.startsWith("#") ? color : WAX[color as keyof typeof WAX]);

const TILE = 256;
/** How high the paper stands at each point, 0 to 1, with every height as common as any other: pressing half as hard then leaves half of it bare. */
let tooth: Float32Array | undefined;
function paperTooth(): Float32Array {
  if (tooth) return tooth;
  const random = new Random("paper");
  const rough = Float32Array.from({ length: TILE * TILE }, () => random.next());
  const at = (x: number, y: number) => rough[((y + TILE) % TILE) * TILE + ((x + TILE) % TILE)]!;
  const soft = new Float32Array(TILE * TILE);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      let [near, far] = [0, 0];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) (Math.abs(dx) < 2 && Math.abs(dy) < 2 ? (near += at(x + dx, y + dy)) : (far += at(x + dx, y + dy)));
      soft[y * TILE + x] = near / 9 + far / 26;
    }
  }
  const order = Uint32Array.from(soft.keys()).sort((a, b) => soft[a]! - soft[b]!);
  tooth = new Float32Array(TILE * TILE);
  for (const [rank, i] of order.entries()) tooth[i] = rank / (TILE * TILE);
  return tooth;
}
const rgbOf = (color: string): [number, number, number] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];

/**
 * How far along each letter of a line starts, and where the line ends. Each letter is measured alone: measured together,
 * "fi" may come out as one narrow sign, and then the next letter lands on the i.
 */
export function placesOf(text: string, widthOf: (letter: string) => number): number[] {
  const places = [0];
  for (const letter of text) places.push(places.at(-1)! + widthOf(letter));
  return places;
}

export type Canvas = HTMLCanvasElement | OffscreenCanvas;
/** Whatever draws may be running in a worker, which has no document. */
export const blankCanvas = (width: number, height: number): Canvas => (typeof document === "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height }));
/** The two kinds can do the same, as far as anything here is concerned. */
export const contextOf = (canvas: Canvas, settings?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D => (canvas as HTMLCanvasElement).getContext("2d", settings)!;

/**
 * A sheet of paper and somebody small with a box of crayons. Wax takes on what stands up in the paper first, so
 * pressing lightly leaves speckles. A second colour goes over the first and lets a little of it through.
 * After Rudolf, Mould and Neufeld, "A Bidirectional Deposition Model of Wax Crayons".
 * Everything is in the units of the sheet, whatever its `scale` in dots.
 */
export class Sheet {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  private readonly dots: { width: number; height: number };
  private readonly rgb: Float32Array;
  /** Wax fills the hollows, so a second coat takes better than the first. */
  private readonly coat: Float32Array;
  /** 1 wherever something has been put on the paper, for whoever cuts it out. */
  readonly touched: Uint8Array;
  private readonly scratch: CanvasRenderingContext2D;
  readonly random: Random;
  private origin = { x: 0, y: 0, size: 1 };
  /** In dots. Nothing goes over the edge of the picture that is being drawn. */
  private frame: { left: number; top: number; right: number; bottom: number };

  constructor({ width, height, scale = 1, seed, paper = "#fbf4e2" }: { width: number; height: number; scale?: number; seed: string; paper?: string }) {
    [this.width, this.height, this.scale] = [width, height, scale];
    this.dots = { width: Math.round(width * scale), height: Math.round(height * scale) };
    this.random = new Random(seed);
    this.frame = { left: 0, top: 0, right: this.dots.width, bottom: this.dots.height };
    const count = this.dots.width * this.dots.height;
    this.rgb = new Float32Array(count * 3);
    this.coat = new Float32Array(count);
    this.touched = new Uint8Array(count);
    const [r, g, b] = rgbOf(paper);
    const height0 = paperTooth();
    for (let i = 0; i < count; i++) {
      const shade = 0.972 + 0.034 * height0[(Math.floor(i / this.dots.width) % TILE) * TILE + ((i % this.dots.width) % TILE)]!;
      this.rgb.set([r * shade, g * shade, b * shade], i * 3);
    }
    this.scratch = contextOf(blankCanvas(this.dots.width, this.dots.height), { willReadFrequently: true });
    this.scratch.lineCap = this.scratch.lineJoin = "round";
  }

  /** Draws whatever comes next in a corner of its own, which may have edges. */
  within(x: number, y: number, size: number, draw: () => void, edges?: { width: number; height: number }): void {
    const { origin, frame, scale } = this;
    this.origin = { x: origin.x + x * origin.size, y: origin.y + y * origin.size, size: origin.size * size };
    if (edges) {
      const [left, top] = [Math.round(this.origin.x * scale), Math.round(this.origin.y * scale)];
      this.frame = { left, top, right: left + Math.round(edges.width * this.origin.size * scale), bottom: top + Math.round(edges.height * this.origin.size * scale) };
    }
    draw();
    [this.origin, this.frame] = [origin, frame];
  }

  // ---- The hand ----

  private off(amount: number): number {
    return (this.random.next() - 0.5) * 2 * amount;
  }
  /** Through all the points, but slowly drifting off the way and back, as a small hand does. */
  private wander(points: readonly Point[], amount: number): Point[] {
    const way: Point[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b, c, d] = [points[Math.max(0, i - 1)]!, points[i]!, points[i + 1]!, points[Math.min(points.length - 1, i + 2)]!];
      const steps = Math.max(1, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1]) / 9));
      for (let step = 0; step < steps; step++) {
        const t = step / steps;
        const on = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
        way.push([on(0), on(1)]);
      }
    }
    way.push(points.at(-1)!);
    let [x, y] = [this.off(amount), this.off(amount)];
    let [toX, toY] = [this.off(amount), this.off(amount)];
    return way.map(([px, py], i) => {
      if (i % 5 === 0) [toX, toY] = [this.off(amount), this.off(amount)];
      x += (toX - x) * 0.28;
      y += (toY - y) * 0.28;
      return [px + x, py + y];
    });
  }
  /** One go of the crayon: a few streaks side by side, pressed harder here than there. */
  private go(way: readonly Point[], width: number, press: number): void {
    const { scratch, scale, origin } = this;
    const size = scale * origin.size;
    scratch.strokeStyle = "#fff";
    const streaks = [-0.3, 0.02, 0.32].map((side) => ({ side: side * width, press: press * (0.72 + this.random.next() * 0.4), width: width * (0.44 + this.random.next() * 0.2) }));
    for (const streak of streaks) {
      let push = 1;
      for (let from = 0; from < way.length - 1; from += 4) {
        push = clamp(push + this.off(0.12), 0.74, 1.12);
        scratch.globalAlpha = clamp(streak.press * push, 0, 1);
        scratch.lineWidth = Math.max(0.6, streak.width * size);
        scratch.beginPath();
        for (let i = from; i <= Math.min(way.length - 1, from + 4); i++) {
          const [before, after] = [way[Math.max(0, i - 1)]!, way[Math.min(way.length - 1, i + 1)]!];
          const length = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1;
          const [x, y] = [way[i]![0] - ((after[1] - before[1]) / length) * streak.side, way[i]![1] + ((after[0] - before[0]) / length) * streak.side];
          scratch[i === from ? "moveTo" : "lineTo"]((origin.x + x * origin.size) * scale, (origin.y + y * origin.size) * scale);
        }
        scratch.stroke();
      }
    }
    scratch.globalAlpha = 1;
  }
  /** Presses what is on the scratch into the paper round these points, in one colour. */
  private take(points: readonly Point[], margin: number, color: string, { opacity = 0.93, isWax = true } = {}): void {
    const { scratch, dots, scale, origin, rgb, coat, touched, frame } = this;
    const xs = points.map(([x]) => (origin.x + x * origin.size) * scale);
    const ys = points.map(([, y]) => (origin.y + y * origin.size) * scale);
    const edge = margin * scale * origin.size + 3;
    const [left, right] = [Math.floor(Math.min(...xs) - edge), Math.ceil(Math.max(...xs) + edge)].map((at) => clamp(at, frame.left, frame.right)) as [number, number];
    const [top, bottom] = [Math.floor(Math.min(...ys) - edge), Math.ceil(Math.max(...ys) + edge)].map((at) => clamp(at, frame.top, frame.bottom)) as [number, number];
    const isOutside = right <= left || bottom <= top;
    const { data } = isOutside ? { data: null } : scratch.getImageData(left, top, right - left, bottom - top);
    // What went over the edge must not turn up under the next stroke.
    scratch.clearRect(Math.min(...xs) - edge * 2, Math.min(...ys) - edge * 2, Math.max(...xs) - Math.min(...xs) + edge * 4, Math.max(...ys) - Math.min(...ys) + edge * 4);
    if (!data) return;
    const [r, g, b] = rgbOf(color);
    const [own, shinesThrough] = isWax ? [0.95, 0.05] : [1, 0];
    const height = paperTooth();
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const press = data[((y - top) * (right - left) + x - left) * 4 + 3]! / 255;
        if (press === 0) continue;
        const i = y * dots.width + x;
        const stands = height[(y % TILE) * TILE + (x % TILE)]! + (isWax ? coat[i]! * 0.3 : 0);
        const amount = isWax ? opacity * clamp((stands - (1 - press) + 0.13) / 0.3, 0, 1) * Math.min(1, press * 2.4) : opacity * press;
        if (amount === 0) continue;
        touched[i] = 1;
        const at = i * 3;
        const underR = rgb[at]!, underG = rgb[at + 1]!, underB = rgb[at + 2]!;
        rgb[at] = underR + (r * (own + shinesThrough * (underR / 251)) - underR) * amount;
        rgb[at + 1] = underG + (g * (own + shinesThrough * (underG / 251)) - underG) * amount;
        rgb[at + 2] = underB + (b * (own + shinesThrough * (underB / 251)) - underB) * amount;
        coat[i] = isWax ? Math.min(1, coat[i]! + amount * 0.8) : 0;
      }
    }
  }

  // ---- What it can do ----

  line(points: readonly Point[], color: Color = "black", width = 9, press = 0.82, wobble = 2.2): this {
    const way = this.wander(points, wobble);
    this.go(way, width, press);
    this.take(way, width, colorOf(color));
    return this;
  }
  /** Coloured in without lifting the crayon: there and back, a bit over the edge, a bit short of it. */
  fill(points: readonly Point[], color: Color, { press = 0.62, lean = -0.6 as number, gap = 7, width = 10 } = {}): this {
    const [c, s] = [Math.cos(lean), Math.sin(lean)];
    const turned = points.map(([x, y]): Point => [x * c + y * s, -x * s + y * c]);
    const [low, high] = [Math.min(...turned.map(([, y]) => y)), Math.max(...turned.map(([, y]) => y))];
    const spans: Point[][] = [];
    let row = 0;
    for (let y = low + gap * 0.5; y < high; y += gap * (0.75 + this.random.next() * 0.5)) {
      const crossings: number[] = [];
      for (const [i, [ax, ay]] of turned.entries()) {
        const [bx, by] = turned[(i + 1) % turned.length]!;
        if (ay <= y !== by <= y) crossings.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      crossings.sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const [from, to] = [crossings[i]! + this.off(4.5) + 2.5, crossings[i + 1]! + this.off(4.5) - 2.5];
        if (to - from < 2) continue;
        const ends: Point[] = row % 2 ? [[to, y + this.off(2)], [from, y + this.off(2)]] : [[from, y + this.off(2)], [to, y + this.off(2)]];
        const last = spans.at(-1)?.at(-1);
        // On to the next row without lifting it, unless that is the other side of a gap.
        if (last && Math.hypot(last[0] - ends[0]![0], last[1] - ends[0]![1]) < gap * 4) spans.at(-1)!.push(...ends);
        else spans.push(ends);
      }
      row++;
    }
    const back = (way: readonly Point[]) => way.map(([x, y]): Point => [x * c - y * s, x * s + y * c]);
    for (const span of spans) {
      // Straight from side to side: a curve through these would loop out at the edges.
      const way = back(span).flatMap((point, i, all): Point[] => {
        const next = all[i + 1];
        if (!next) return [point];
        const steps = Math.max(1, Math.round(Math.hypot(next[0] - point[0], next[1] - point[1]) / 14));
        const bow = this.off(2.4);
        return Array.from({ length: steps }, (_, step) => [point[0] + ((next[0] - point[0]) * step) / steps + this.off(0.7), point[1] + ((next[1] - point[1]) * step) / steps + Math.sin((step / steps) * Math.PI) * bow]);
      });
      this.go(way, width, press);
    }
    this.take(points, width + 6, colorOf(color));
    return this;
  }
  /** Coloured in, and gone round. The colouring slides off to one side, and the line either stops short of where it began or goes on past it. Now and then the colouring is forgotten. */
  shape(points: readonly Point[], color: Color, { edge = "black" as Color, width = 8, isLoose = true, ...filling }: { edge?: Color; width?: number; /** Off for what has to be plain to see. */ isLoose?: boolean; press?: number; lean?: number; gap?: number } = {}): this {
    const [left, right] = [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
    const size = right - left;
    if (filling.press !== 0 && !(isLoose && this.random.next() < 0.12)) {
      const slip = isLoose ? Math.min(7, size * 0.05) : 0;
      const [dx, dy] = [this.off(slip), this.off(slip)];
      this.fill(points.map(([x, y]) => [x + dx, y + dy]), color, filling);
    }
    if (!isLoose || size < 26) return this.line([...points, points[0]!, points[1]!].map(([x, y], i, all): Point => (i === all.length - 1 ? [(x + all[i - 1]![0]) / 2 + 2, (y + all[i - 1]![1]) / 2 + 2] : [x, y])), edge, width);
    const [first, second, last] = [points[0]!, points[1]!, points.at(-1)!];
    const between = (from: Point, to: Point, share: number): Point => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
    const isShort = this.random.next() < 0.5;
    const past = between(first, second, 0.7);
    return this.line([...points, ...(isShort ? [between(last, first, 0.62)] : [between(first, last, 0.1), [past[0] + this.off(size * 0.05) + width * 0.7, past[1] + width * 0.9] as const])], edge, width);
  }
  /** Corners stay corners: each side is its own line. */
  sides(points: readonly Point[], color: Color, { edge = "black" as Color, width = 8, ...filling }: { edge?: Color; width?: number; press?: number; lean?: number; gap?: number } = {}): this {
    this.fill(points, color, filling);
    for (const [i, from] of points.entries()) {
      const to = points[(i + 1) % points.length]!;
      const over = 3 / Math.max(3, Math.hypot(to[0] - from[0], to[1] - from[1]));
      this.line([from, [to[0] + (to[0] - from[0]) * over, to[1] + (to[1] - from[1]) * over]], edge, width, 0.82, 1.8);
    }
    return this;
  }
  box(x: number, y: number, width: number, height: number, color: Color, look: Parameters<Sheet["sides"]>[2] = {}, tilt = 0): this {
    const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
    const corner = (dx: number, dy: number): Point => [x + dx * c - dy * s + this.off(3), y + dx * s + dy * c + this.off(3)];
    return this.sides([corner(0, 0), corner(width, 0), corner(width, height), corner(0, height)], color, look);
  }
  static ring(x: number, y: number, wide: number, high = wide, turn = 0, count = 16): Point[] {
    return Array.from({ length: count }, (_, i) => {
      const angle = (i / count) * Math.PI * 2 - 2;
      const [px, py] = [Math.cos(angle) * wide, Math.sin(angle) * high];
      return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)] as const;
    });
  }
  ball(x: number, y: number, wide: number, high: number, color: Color, look: Parameters<Sheet["shape"]>[2] = {}, turn = 0): this {
    return this.shape(Sheet.ring(x, y, wide, high, turn).map(([px, py]) => [px + this.off(wide * 0.035), py + this.off(high * 0.035)] as const), color, { width: clamp(3 + wide / 9, 4, 8.5), ...look });
  }
  /** A dot is made by turning the crayon on the spot. */
  dot(x: number, y: number, size: number, color: Color = "black"): this {
    const way: Point[] = Array.from({ length: 29 }, (_, i) => [x + Math.cos(i * 0.45) * size * 0.4, y + Math.sin(i * 0.45) * size * 0.4]);
    this.go(way, size * 1.1, 1);
    this.take(way, size * 1.4, colorOf(color));
    return this;
  }
  /** Big letters, each on its own, none of them quite in line. */
  write(text: string, x: number, y: number, size: number, color: Color = "black", { align = "left" as "left" | "center", tilt = 0, press = 0.95, loose = 1 } = {}): this {
    const { scratch, scale, origin } = this;
    const wax = scale * origin.size;
    scratch.font = `400 ${size * wax}px ${FONTS.hand}`;
    const places = placesOf(text, (letter) => scratch.measureText(letter).width / wax);
    const width = places.at(-1)!;
    const start = align === "center" ? -width / 2 : 0;
    scratch.fillStyle = scratch.strokeStyle = "#fff";
    scratch.lineWidth = Math.max(0.5, size * wax * 0.034);
    for (const [i, letter] of [...text].entries()) {
      const along = places[i]! + start;
      if (letter !== " ") {
        scratch.save();
        scratch.translate((origin.x + (x + along * Math.cos(tilt)) * origin.size) * scale, (origin.y + (y + along * Math.sin(tilt)) * origin.size) * scale);
        scratch.rotate(tilt + this.off(0.045 * loose));
        const grow = 1 + this.off(0.035 * loose);
        scratch.scale(grow, grow);
        scratch.globalAlpha = press * (0.86 + this.random.next() * 0.14);
        const drop = this.off(size * 0.022 * loose) * wax;
        scratch.fillText(letter, 0, drop);
        scratch.strokeText(letter, 0, drop);
        scratch.restore();
      }
    }
    this.take([[x + start, y - size], [x + start + Math.cos(tilt) * width, y + Math.sin(tilt) * width + size * 0.35]], size * 0.2, colorOf(color));
    return this;
  }
  /** How wide that would be. */
  widthOf(text: string, size: number): number {
    this.scratch.font = `400 ${size}px ${FONTS.hand}`;
    return placesOf(text, (letter) => this.scratch.measureText(letter).width).at(-1)!;
  }
  /** Rubbed out, by somebody who means it: grey smears, and a ghost of what was there. */
  rub(points: readonly Point[], { hard = 0.8, lean = -0.5 } = {}): this {
    const { rgb } = this;
    const before = rgb.slice();
    this.fill(points, "white", { press: 1, lean, gap: 9, width: 17 });
    const [pr, pg, pb] = [245, 236, 222];
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i] === before[i] && rgb[i + 1] === before[i + 1] && rgb[i + 2] === before[i + 2]) continue;
      for (const [k, paper] of [pr, pg, pb].entries()) rgb[i + k] = before[i + k]! + (paper - before[i + k]!) * hard;
      this.coat[i / 3] = 0;
    }
    return this;
  }
  /** Something that isn't wax, laid on flat: tape, a shadow, a hole. */
  flat(points: readonly Point[], color: string, opacity = 1): this {
    const { scratch, scale, origin } = this;
    scratch.fillStyle = "#fff";
    scratch.beginPath();
    for (const [i, [x, y]] of points.entries()) scratch[i ? "lineTo" : "moveTo"]((origin.x + x * origin.size) * scale, (origin.y + y * origin.size) * scale);
    scratch.closePath();
    scratch.fill();
    this.take(points, 2, color, { opacity, isWax: false });
    return this;
  }

  /** A rubber stamp, with a bit too little ink on it. */
  stamp(text: string, x: number, y: number, size: number, tilt: number): this {
    const { scratch, scale, origin } = this;
    const dot = scale * origin.size;
    const ink = (draw: () => void, color: string, opacity: number) => {
      scratch.save();
      scratch.translate((origin.x + x * origin.size) * scale, (origin.y + y * origin.size) * scale);
      scratch.rotate(tilt);
      scratch.scale(dot, dot);
      scratch.fillStyle = scratch.strokeStyle = "#fff";
      draw();
      scratch.restore();
      this.take([[x - half - 40, y - half - 20], [x + half + 40, y + half + 20]], 4, color, { opacity, isWax: false });
    };
    scratch.font = `600 ${size}px ${FONTS.sign}`;
    scratch.letterSpacing = `${size * 0.09}px`;
    const half = scratch.measureText(text).width / 2 + size * 0.24;
    ink(() => scratch.fillRect(-half, -size * 0.62, half * 2, size * 1.24), "#fbf4e2", 0.62);
    ink(() => {
      scratch.font = `600 ${size}px ${FONTS.sign}`;
      scratch.letterSpacing = `${size * 0.09}px`;
      scratch.textAlign = "center";
      scratch.textBaseline = "middle";
      scratch.lineWidth = size * 0.1;
      scratch.strokeRect(-half, -size * 0.62, half * 2, size * 1.24);
      scratch.fillText(text, size * 0.045, size * 0.06);
      // Where the ink didn't take.
      scratch.globalCompositeOperation = "destination-out";
      for (let i = 0; i < 90; i++) {
        scratch.globalAlpha = 0.25 + this.random.next() * 0.6;
        scratch.beginPath();
        scratch.arc(this.off(half), this.off(size * 0.6), size * 0.02 + this.random.next() ** 3 * size * 0.09, 0, 7);
        scratch.fill();
      }
    }, "#b8231c", 0.88);
    scratch.letterSpacing = "0px";
    scratch.textAlign = "start";
    scratch.textBaseline = "alphabetic";
    return this;
  }

  /** For a page. */
  canvas(): HTMLCanvasElement {
    return this.picture() as HTMLCanvasElement;
  }
  picture(): Canvas {
    const canvas = blankCanvas(this.dots.width, this.dots.height);
    const context = contextOf(canvas);
    const picture = context.createImageData(this.dots.width, this.dots.height);
    for (let i = 0, count = this.dots.width * this.dots.height; i < count; i++) {
      for (let k = 0; k < 3; k++) picture.data[i * 4 + k] = this.rgb[i * 3 + k]!;
      picture.data[i * 4 + 3] = 255;
    }
    context.putImageData(picture, 0, 0);
    return canvas;
  }
}
