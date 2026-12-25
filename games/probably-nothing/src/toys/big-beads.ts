/** In the pixels of the page. */
export interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** So many of them along the shorter side of the mirror. */
const BEADS = 24;
/** How wide one is, of the place that it has. */
const WIDE = 0.92;

/** A part of the picture, as if it were laid out in round plastic beads, for some seconds. It lies over the canvas of the game and lets everything through. */
export class BigBeads {
  private readonly canvas = document.createElement("canvas");
  private readonly small = document.createElement("canvas");
  private readonly game: HTMLCanvasElement;
  private left = 0;
  private part: (() => Part) | null = null;

  constructor(game: HTMLCanvasElement) {
    this.game = game;
    Object.assign(this.canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none" });
    this.canvas.setAttribute("aria-hidden", "true");
  }
  begin(seconds: number, part: () => Part): void {
    [this.left, this.part] = [seconds, part];
    if (seconds === 0) this.canvas.remove();
    else this.game.after(this.canvas);
  }
  /** Right after each picture, in the same turn: afterwards the canvas of the game is empty. */
  afterPicture(dt: number): void {
    if (this.left <= 0) return;
    this.left -= dt;
    if (this.left <= 0) return this.canvas.remove();
    const { small, canvas, game } = this;
    const { x, y, width, height } = this.part!();
    const sharp = game.width / game.clientWidth;
    const side = Math.min(width, height) / BEADS;
    const [across, down] = [Math.ceil(width / side), Math.ceil(height / side)];
    [small.width, small.height] = [across, down];
    [canvas.width, canvas.height] = [game.width, game.height];
    // One dot of the small picture is the colour of one bead.
    small.getContext("2d")!.drawImage(game, x * sharp, y * sharp, across * side * sharp, down * side * sharp, 0, 0, across, down);
    const context = canvas.getContext("2d")!;
    context.scale(sharp, sharp);
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    context.fillStyle = "#2b2b2d";
    context.fillRect(x, y, width, height);
    context.beginPath();
    for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) context.roundRect(x + (i + (1 - WIDE) / 2) * side, y + (j + (1 - WIDE) / 2) * side, side * WIDE, side * WIDE, side * 0.36);
    context.clip();
    context.imageSmoothingEnabled = false;
    context.drawImage(small, x, y, across * side, down * side);
  }
  dispose(): void {
    this.canvas.remove();
  }
}
