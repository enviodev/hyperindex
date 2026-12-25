export type Point = readonly [x: number, y: number];
/** Draws itself in a box of 100 by 100. */
export type Drawing = (hand: Hand) => void;

export const INK = { cream: "#fff3dc", paper: "#fbf1da", ink: "#2b2320", red: "#c8372a", redSide: "#7d1f16", wood: "#dfae6c", woodDark: "#a9743c", yellow: "#f2c230", orange: "#e8792b", green: "#3f8f55", teal: "#2f7f7b", blue: "#3b6fb5", sky: "#8cc0e4", pink: "#ec8fa6", purple: "#7d58a8", tape: "#ecd9a8", brown: "#6b4a34", rim: "#14234a" } as const;
export const LETTERING = '"Patrick Hand", "Comic Sans MS", cursive';

/** A few inks and a wobbly hand. Everything on the desktop is drawn with it, at any size. */
export class Hand {
  readonly context: CanvasRenderingContext2D;
  private seed: number;

  constructor(context: CanvasRenderingContext2D, seed: number) {
    this.context = context;
    this.seed = seed;
    context.lineCap = context.lineJoin = "round";
  }
  random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }
  off(amount: number): number {
    return (this.random() - 0.5) * 2 * amount;
  }
  /** Puts a drawing down with the corner of its box at x, y. */
  at(x: number, y: number, size: number, draw: Drawing, turn = 0): this {
    const { context } = this;
    context.save();
    context.translate(x + size / 2, y + size / 2);
    context.rotate(turn);
    context.scale(size / 100, size / 100);
    context.translate(-50, -50);
    draw(this);
    context.restore();
    return this;
  }
  private trace(points: readonly Point[], wobble: number): void {
    const { context } = this;
    context.beginPath();
    for (const [i, [x, y]] of points.entries()) {
      const at = [x + this.off(wobble), y + this.off(wobble)] as const;
      const before = points[i - 1];
      if (!before) context.moveTo(...at);
      else context.quadraticCurveTo((before[0] + x) / 2 + this.off(wobble * 1.3), (before[1] + y) / 2 + this.off(wobble * 1.3), ...at);
    }
  }
  /** Over the same line more than once, and never quite the same line. */
  line(points: readonly Point[], color: string = INK.ink, width = 4.5): this {
    const { context } = this;
    context.strokeStyle = color;
    for (let pass = 0; pass < 3; pass++) {
      context.globalAlpha = 0.55;
      context.lineWidth = width * (0.7 + this.random() * 0.4);
      this.trace(points, width * 0.22);
      context.stroke();
    }
    context.globalAlpha = 1;
    return this;
  }
  /** Coloured in, back and forth. */
  fill(points: readonly Point[], color: string, { step = 5, streak = "#fff", strength = 0.16 } = {}): this {
    const { context } = this;
    const [across, down] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [left, right, top, bottom] = [Math.min(...across), Math.max(...across), Math.min(...down), Math.max(...down)];
    context.save();
    context.beginPath();
    for (const [i, [x, y]] of points.entries()) context[i ? "lineTo" : "moveTo"](x, y);
    context.closePath();
    context.fillStyle = color;
    context.fill();
    context.clip();
    const lean = (bottom - top) * 0.5;
    // In a window without a size there is no step either, and this would never end.
    for (let x = left - lean; x < right + lean; x += Math.max(1, step * (0.8 + this.random() * 0.9))) {
      context.strokeStyle = this.random() < 0.5 ? streak : INK.ink;
      context.globalAlpha = strength * (0.35 + this.random());
      context.lineWidth = step * (0.4 + this.random() * 0.7);
      context.beginPath();
      context.moveTo(x + lean / 2, top - 4);
      context.quadraticCurveTo(x + this.off(step), (top + bottom) / 2, x - lean / 2, bottom + 4);
      context.stroke();
    }
    context.restore();
    return this;
  }
  shape(points: readonly Point[], color: string, edge: string = INK.ink, width = 4.5): this {
    return this.fill(points, color).line([...points, points[0]!], edge, width);
  }
  box(x: number, y: number, width: number, height: number, color: string, edge?: string, thick?: number): this {
    return this.shape([[x, y], [x + width, y], [x + width, y + height], [x, y + height]], color, edge, thick);
  }
  round(x: number, y: number, radius: number, color: string, edge: string | null = INK.ink, width = 4.5, squash = 1): this {
    const points = ring(x, y, radius, radius * squash);
    return edge ? this.shape(points, color, edge, width) : this.fill(points, color);
  }
  words(text: string, x: number, y: number, size: number, color: string = INK.ink, { align = "center" as CanvasTextAlign, bold = 0, turn = 0, rim = "" } = {}): this {
    const { context } = this;
    context.save();
    context.translate(x, y);
    context.rotate(turn);
    context.font = `${size}px ${LETTERING}`;
    context.textAlign = align;
    context.textBaseline = "alphabetic";
    if (rim) {
      context.strokeStyle = rim;
      context.lineWidth = 5;
      context.strokeText(text, 0, 0);
    }
    context.fillStyle = context.strokeStyle = color;
    if (bold) {
      context.lineWidth = size * bold;
      context.strokeText(text, 0, 0);
    }
    context.fillText(text, 0, 0);
    context.restore();
    return this;
  }
  width(text: string, size: number): number {
    this.context.font = `${size}px ${LETTERING}`;
    return this.context.measureText(text).width;
  }
}

export function ring(x: number, y: number, across: number, down = across, steps = 20): Point[] {
  return Array.from({ length: steps + 1 }, (_, i): Point => [x + across * Math.cos((i / steps) * Math.PI * 2), y + down * Math.sin((i / steps) * Math.PI * 2)]);
}

let specks: HTMLCanvasElement | null = null;
/** The paper shows through the wax, wherever something has been drawn. */
export function grain(context: CanvasRenderingContext2D, dots: number): void {
  if (!specks) {
    specks = document.createElement("canvas");
    specks.width = specks.height = 160;
    const paper = specks.getContext("2d")!;
    const hand = new Hand(paper, 99);
    for (let i = 0; i < 1500; i++) {
      paper.fillStyle = hand.random() < 0.75 ? INK.cream : "#120d10";
      paper.globalAlpha = 0.08 + hand.random() * 0.24;
      paper.fillRect(Math.floor(hand.random() * 160), Math.floor(hand.random() * 160), hand.random() < 0.3 ? 2 : 1, 1);
    }
  }
  const pattern = context.createPattern(specks, "repeat")!;
  pattern.setTransform(new DOMMatrix().scale(1.15 / dots));
  context.save();
  context.globalCompositeOperation = "source-atop";
  context.fillStyle = pattern;
  context.fillRect(-9999, -9999, 19999, 19999);
  context.restore();
}
