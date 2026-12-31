// What a canvas is filled with, as numbers: colours, gradients and shapes. ./recording-canvas.ts works out with it what a word stands on.

/** sRGB from 0 to 255, and how solid it is from 0 to 1. */
export type Rgba = readonly [red: number, green: number, blue: number, alpha: number];
export interface Point {
  x: number;
  y: number;
}
export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export const STILL: Matrix = [1, 0, 0, 1, 0, 0];
export const times = ([a, b, c, d, e, f]: Matrix, [A, B, C, D, E, F]: Matrix): Matrix => [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
export const placed = ([a, b, c, d, e, f]: Matrix, x: number, y: number): Point => ({ x: a * x + c * y + e, y: b * x + d * y + f });
export const undone = ([a, b, c, d, e, f]: Matrix): Matrix => {
  const area = a * d - b * c;
  return [d / area, -b / area, -c / area, a / area, (c * f - d * e) / area, (b * e - a * f) / area];
};

const NAMED: Record<string, Rgba> = { white: [255, 255, 255, 1], black: [0, 0, 0, 1], transparent: [0, 0, 0, 0] };
/** Null for whatever isn't written in one of the ways that the game writes a colour. */
export function colorOf(style: string): Rgba | null {
  const written = style.trim().toLowerCase();
  if (written in NAMED) return NAMED[written]!;
  const hex = /^#([0-9a-f]{3,8})$/.exec(written)?.[1];
  if (hex) {
    const pairs = hex.length < 6 ? [...hex].map((digit) => digit + digit) : (hex.match(/../g) ?? []);
    const [red, green, blue, alpha = 255] = pairs.map((pair) => parseInt(pair, 16)) as [number, number, number, number?];
    return [red, green, blue, alpha / 255];
  }
  const [red, green, blue, alpha = 1] = /^rgba?\(([^)]*)\)$/.exec(written)?.[1]?.split(/[\s,/]+/).filter(Boolean).map((part) => (part.endsWith("%") ? Number(part.slice(0, -1)) / 100 : Number(part))) ?? [];
  return red === undefined || green === undefined || blue === undefined || [red, green, blue, alpha].some(Number.isNaN) ? null : [red, green, blue, alpha];
}
export const hexOf = ([red, green, blue]: Rgba): string => `#${[red, green, blue].map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
/** What is seen of a colour that lies on another one. */
export function mixed(upper: Rgba, lower: Rgba): Rgba {
  const [above, below] = [upper[3], lower[3] * (1 - upper[3])];
  const mix = (i: 0 | 1 | 2) => (upper[i] * above + lower[i] * below) / (above + below || 1);
  return [mix(0), mix(1), mix(2), above + below];
}

/** WCAG 2.2: how light something is, from 0 to 1. */
export function lightnessOf([red, green, blue]: Rgba): number {
  const [r, g, b] = [red, green, blue].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG 2.2: 1 for the same colour, and 21 for black on white. */
export function contrastOf(one: Rgba, other: Rgba): number {
  const [a, b] = [lightnessOf(one), lightnessOf(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Stands in for a gradient of the canvas, and knows its colour everywhere. */
export class Gradient {
  private readonly stops: { at: number; color: Rgba | null }[] = [];
  private readonly shareAt: (point: Point) => number;
  private constructor(shareAt: (point: Point) => number) {
    this.shareAt = shareAt;
  }
  static linear(x: number, y: number, toX: number, toY: number): Gradient {
    const length = (toX - x) ** 2 + (toY - y) ** 2 || 1;
    return new Gradient((point) => ((point.x - x) * (toX - x) + (point.y - y) * (toY - y)) / length);
  }
  /** From the middle of its second circle, which is where all of them here begin. */
  static radial(_x: number, _y: number, from: number, x: number, y: number, to: number): Gradient {
    return new Gradient((point) => (Math.hypot(point.x - x, point.y - y) - from) / (to - from || 1));
  }
  addColorStop(at: number, color: string): void {
    this.stops.push({ at, color: colorOf(color) });
    this.stops.sort((one, other) => one.at - other.at);
  }
  at(point: Point): Rgba | null {
    const share = Math.min(1, Math.max(0, this.shareAt(point)));
    const after = this.stops.findIndex((stop) => stop.at >= share);
    const [from, to] = [this.stops[Math.max(0, after - 1)], this.stops.at(after)];
    if (!from?.color || !to?.color) return null;
    const part = to.at > from.at ? (share - from.at) / (to.at - from.at) : 1;
    return from.color.map((value, i) => value + (to.color![i]! - value) * part) as unknown as Rgba;
  }
}
/** What something is painted with, in the canvas's own pixels. Null where nobody knows, as on a photograph. */
export type Paint = (point: Point) => Rgba | null;
export function paintOf(style: unknown, matrix: Matrix, alpha: number): Paint {
  const faint = (color: Rgba | null): Rgba | null => color && [color[0], color[1], color[2], color[3] * alpha];
  if (typeof style === "string") {
    const color = faint(colorOf(style));
    return () => color;
  }
  if (!(style instanceof Gradient)) return () => null;
  const back = undone(matrix);
  return ({ x, y }) => faint(style.at(placed(back, x, y)));
}

/** Everything inside of these lines: for a place that they go round, whichever way. */
export class Outline {
  private readonly rings: readonly (readonly Point[])[];
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  constructor(rings: readonly (readonly Point[])[]) {
    this.rings = rings.filter(({ length }) => length > 2);
    [this.left, this.right, this.top, this.bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const ring of this.rings) for (const { x, y } of ring) [this.left, this.right, this.top, this.bottom] = [Math.min(this.left, x), Math.max(this.right, x), Math.min(this.top, y), Math.max(this.bottom, y)];
  }
  /** It lies straight, and has four corners. */
  get isBox(): boolean {
    const [ring, other] = this.rings;
    return ring !== undefined && !other && ring.length === 4 && ring.every(({ x, y }) => (x === this.left || x === this.right) && (y === this.top || y === this.bottom));
  }
  /** Whether all of another one is within its edges. Only for a box. */
  holds({ left, right, top, bottom }: Outline): boolean {
    return left >= this.left && right <= this.right && top >= this.top && bottom <= this.bottom;
  }
  has({ x, y }: Point): boolean {
    if (!(x >= this.left && x <= this.right && y >= this.top && y <= this.bottom)) return false;
    let turns = 0;
    for (const ring of this.rings) for (const [i, to] of ring.entries()) {
      const from = ring.at(i - 1)!;
      if (from.y <= y === to.y <= y) continue;
      if (from.x + ((y - from.y) / (to.y - from.y)) * (to.x - from.x) > x) turns += to.y > from.y ? 1 : -1;
    }
    return turns !== 0;
  }
}
/** Pieces that a round line is cut into. */
const PIECES = 24;
/** A path as the canvas has it, cut into straight pieces. */
export class Path {
  private rings: Point[][] = [];
  begin(): void {
    this.rings = [];
  }
  get outline(): Outline {
    return new Outline(this.rings);
  }
  move(to: Point): void {
    this.rings.push([to]);
  }
  line(...to: readonly Point[]): void {
    if (this.rings.length === 0) this.rings.push([]);
    this.rings.at(-1)!.push(...to);
  }
  box(matrix: Matrix, x: number, y: number, width: number, height: number, round = 0): void {
    const r = Math.min(round, Math.abs(width) / 2, Math.abs(height) / 2);
    this.rings.push([]);
    if (r <= 0) this.line(...([[x, y], [x + width, y], [x + width, y + height], [x, y + height]] as const).map(([px, py]) => placed(matrix, px, py)));
    else for (const [i, [cx, cy]] of ([[x + width - r, y + height - r], [x + r, y + height - r], [x + r, y + r], [x + width - r, y + r]] as const).entries()) this.arc(matrix, cx, cy, r, r, 0, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2);
    this.rings.push([]);
  }
  arc(matrix: Matrix, x: number, y: number, wide: number, high: number, turn: number, from: number, to: number, isBack = false): void {
    const round = Math.PI * 2;
    const way = Math.abs(to - from) >= round ? round * (isBack ? -1 : 1) : isBack ? -((((from - to) % round) + round) % round) : (((to - from) % round) + round) % round;
    for (let i = 0; i <= PIECES; i++) {
      const angle = from + (way * i) / PIECES;
      const [px, py] = [Math.cos(angle) * wide, Math.sin(angle) * high];
      this.line(placed(matrix, x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)));
    }
  }
  /** Through one or two points that pull at it. */
  curve(matrix: Matrix, ...numbers: readonly number[]): void {
    const pulls = Array.from({ length: numbers.length / 2 }, (_, i) => placed(matrix, numbers[i * 2]!, numbers[i * 2 + 1]!));
    const from = this.rings.at(-1)?.at(-1) ?? pulls[0]!;
    for (let i = 1; i <= PIECES / 2; i++) {
      let points = [from, ...pulls];
      const share = i / (PIECES / 2);
      while (points.length > 1) points = points.slice(1).map((point, at) => ({ x: points[at]!.x + (point.x - points[at]!.x) * share, y: points[at]!.y + (point.y - points[at]!.y) * share }));
      this.line(points[0]!);
    }
  }
}
