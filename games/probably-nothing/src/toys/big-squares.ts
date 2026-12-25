/** In the pixels of the page. */
export interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** So many of them along the shorter side of the picture. */
const SQUARES = 24;

/** The picture, or a part of it, as if it were made of large squares, for some seconds. It lies over the canvas of the game and lets everything through. */
export class BigSquares {
  private readonly canvas = document.createElement("canvas");
  private readonly small = document.createElement("canvas");
  private readonly game: HTMLCanvasElement;
  private left = 0;
  private part: (() => Part) | null = null;

  constructor(game: HTMLCanvasElement) {
    this.game = game;
    Object.assign(this.canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none", imageRendering: "pixelated" });
    this.canvas.setAttribute("aria-hidden", "true");
  }
  /** Without a part it is everywhere. */
  begin(seconds: number, part: (() => Part) | null = null): void {
    [this.left, this.part] = [seconds, part];
    this.game.after(this.canvas);
  }
  /** Right after each picture, in the same turn: afterwards the canvas of the game is empty. */
  afterPicture(dt: number): void {
    if (this.left <= 0) return;
    this.left -= dt;
    if (this.left <= 0) return this.canvas.remove();
    const { small, canvas, game } = this;
    const { clientWidth: width, clientHeight: height } = game;
    const side = Math.min(width, height) / SQUARES;
    const sharp = game.width / width;
    [small.width, small.height] = [Math.ceil(width / side), Math.ceil(height / side)];
    [canvas.width, canvas.height] = [width, height];
    small.getContext("2d")!.drawImage(game, 0, 0, small.width * side * sharp, small.height * side * sharp, 0, 0, small.width, small.height);
    const context = canvas.getContext("2d")!;
    context.imageSmoothingEnabled = false;
    if (this.part) {
      const { x, y, width: wide, height: high } = this.part();
      context.beginPath();
      context.rect(x, y, wide, high);
      context.clip();
    }
    context.drawImage(small, 0, 0, small.width * side, small.height * side);
  }
  dispose(): void {
    this.canvas.remove();
  }
}
