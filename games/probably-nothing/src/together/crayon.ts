type Point = readonly [x: number, y: number];

/** Wax on paper. Everything on it is drawn by hand, twice, and never quite on the line. */
export class Crayon {
  readonly canvas = document.createElement("canvas");
  private readonly context: CanvasRenderingContext2D;
  private state: number;

  constructor(width: number, height: number, seed: number) {
    [this.canvas.width, this.canvas.height] = [width, height];
    this.context = this.canvas.getContext("2d")!;
    this.context.lineCap = this.context.lineJoin = "round";
    this.state = (seed % 2147483646) + 1;
  }
  random(): number {
    return (this.state = (this.state * 48271) % 2147483647) / 2147483647;
  }
  private wobble(amount: number): number {
    return (this.random() - 0.5) * 2 * amount;
  }

  line(points: readonly Point[], color: string, width = 6): void {
    const { context } = this;
    for (let pass = 0; pass < 3; pass++) {
      context.strokeStyle = color;
      context.globalAlpha = 0.62;
      context.lineWidth = width * (0.65 + this.random() * 0.35);
      context.beginPath();
      const shift = [this.wobble(width * 0.22), this.wobble(width * 0.22)] as const;
      for (const [i, [x, y]] of points.entries()) {
        const next = points[i + 1];
        if (i === 0) context.moveTo(x + shift[0], y + shift[1]);
        if (!next) break;
        const steps = Math.max(1, Math.round(Math.hypot(next[0] - x, next[1] - y) / 22));
        for (let step = 1; step <= steps; step++) {
          const t = step / steps;
          context.lineTo(x + (next[0] - x) * t + shift[0] + this.wobble(width * 0.16), y + (next[1] - y) * t + shift[1] + this.wobble(width * 0.16));
        }
      }
      context.stroke();
    }
    context.globalAlpha = 1;
  }
  /** Coloured in, in strokes that all lean the same way. `alpha` is how hard somebody pressed. */
  fill(points: readonly Point[], color: string, { alpha = 0.8, slant = 0.5, width = 9 } = {}): void {
    const { context } = this;
    context.save();
    context.beginPath();
    for (const [i, [x, y]] of points.entries()) context[i ? "lineTo" : "moveTo"](x, y);
    context.closePath();
    context.clip();
    context.fillStyle = color;
    context.globalAlpha = alpha * 0.55;
    context.fill();
    const [left, right] = [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
    const [top, bottom] = [Math.min(...points.map(([, y]) => y)), Math.max(...points.map(([, y]) => y))];
    context.strokeStyle = color;
    const lean = (bottom - top) * slant;
    for (let x = left - lean; x < right + lean; x += width * 0.62) {
      context.globalAlpha = alpha * (0.35 + this.random() * 0.5);
      context.lineWidth = width * (0.7 + this.random() * 0.6);
      context.beginPath();
      context.moveTo(x + this.wobble(width), bottom + 6);
      context.quadraticCurveTo(x + lean * 0.5 + this.wobble(width), (top + bottom) / 2, x + lean + this.wobble(width), top - 6);
      context.stroke();
    }
    context.restore();
  }
  shape(points: readonly Point[], color: string, outline = "#2b2320", width = 5): void {
    this.fill(points, color);
    this.line([...points, points[0]!], outline, width);
  }
  round(x: number, y: number, radius: number, color: string, outline: string | null = "#2b2320", { squash = 1, width = 5 } = {}): void {
    const points = Array.from({ length: 28 }, (_, i): Point => [x + Math.cos((i / 28) * Math.PI * 2) * radius, y + Math.sin((i / 28) * Math.PI * 2) * radius * squash]);
    if (outline) this.shape(points, color, outline, width);
    else this.fill(points, color);
  }
  box(x: number, y: number, width: number, height: number, color: string, outline = "#2b2320", tilt = 0): void {
    const turn = (dx: number, dy: number): Point => [x + dx * Math.cos(tilt) - dy * Math.sin(tilt), y + dx * Math.sin(tilt) + dy * Math.cos(tilt)];
    this.shape([turn(-width / 2, -height / 2), turn(width / 2, -height / 2), turn(width / 2, height / 2), turn(-width / 2, height / 2)], color, outline);
  }

  /** Lays it on paper, which shows through where the wax didn't take. */
  onto(target: CanvasRenderingContext2D, x: number, y: number): void {
    const { context, canvas } = this;
    const grain = document.createElement("canvas");
    grain.width = grain.height = 256;
    const speckle = grain.getContext("2d")!;
    const picture = speckle.createImageData(256, 256);
    for (let i = 3; i < picture.data.length; i += 4) picture.data[i] = this.random() < 0.22 ? 25 + this.random() * 100 : 0;
    speckle.putImageData(picture, 0, 0);
    context.globalCompositeOperation = "destination-out";
    context.fillStyle = context.createPattern(grain, "repeat")!;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = "source-over";
    target.drawImage(canvas, x, y);
  }
}
