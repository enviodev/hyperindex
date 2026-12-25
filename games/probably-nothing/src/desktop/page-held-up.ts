import type { Page } from "./pages.ts";

/** Dots that a press may miss a button by, on a canvas of 1024. */
const NEAR_ENOUGH = 22;
/** How far a finger or a mouse has to go, in shares of the page, before what a key has chosen is let go. */
const MOVED = 0.02;
type Pressable = Pick<Page["presses"][number], "name" | "x" | "y" | "width" | "height" | "press">;

/** A page on something in the room, such as the glass of a television. There are no real buttons there: a press is looked up by where it is on the drawing. */
export class PageHeldUp {
  readonly size: { width: number; height: number };
  private readonly context: CanvasRenderingContext2D;
  private readonly dots: number;
  private readonly onDrawn: () => void;
  /** As it is while nobody points at it. */
  private readonly plain = document.createElement("canvas");
  private presses: readonly Pressable[] = [];
  private pointed = -1;
  private pointer: { x: number; y: number } | null = null;
  /** Where the pointer was when a key chose what is pointed at. Null while the pointer chooses. */
  private keyedAt: { pointer: { x: number; y: number } | null } | null = null;

  /** `width` is how much goes on it, whatever the canvas is made of: the less, the larger the letters. */
  constructor(context: CanvasRenderingContext2D, width: number, onDrawn: () => void) {
    this.context = context;
    this.dots = context.canvas.width / width;
    this.size = { width, height: context.canvas.height / this.dots };
    this.onDrawn = onDrawn;
    Object.assign(this.plain, { width: context.canvas.width, height: context.canvas.height });
  }
  draw(presses: readonly Pressable[], paint: (context: CanvasRenderingContext2D, dots: number) => void): void {
    if (presses[this.pointed]?.name !== this.presses[this.pointed]?.name) {
      this.pointed = -1;
      this.keyedAt = null;
    }
    this.presses = presses;
    const context = this.plain.getContext("2d")!;
    context.setTransform(this.dots, 0, 0, this.dots, 0, 0);
    context.clearRect(0, 0, this.size.width, this.size.height);
    paint(context, this.dots);
    this.show();
  }
  private show(): void {
    const { context, dots } = this;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(this.plain, 0, 0);
    const pointed = this.presses[this.pointed];
    if (pointed) {
      context.fillStyle = "#ffffff38";
      context.fillRect(pointed.x * dots, pointed.y * dots, pointed.width * dots, pointed.height * dots);
    }
    this.onDrawn();
  }
  /** Where a finger is on it, 0 to 1 with y up, or null when it is beside it. True over something that can be pressed. */
  point(uv: { x: number; y: number } | null): boolean {
    this.pointer = uv && { x: uv.x, y: uv.y };
    if (this.keyedAt) {
      const before = this.keyedAt.pointer;
      if (uv ? before && Math.hypot(uv.x - before.x, uv.y - before.y) < MOVED : !before) return true;
      this.keyedAt = null;
    }
    const [x, y] = uv ? [uv.x * this.size.width, (1 - uv.y) * this.size.height] : [-1000, -1000];
    let over = -1;
    let least = NEAR_ENOUGH / this.dots;
    for (const [i, spot] of this.presses.entries()) {
      const distance = Math.hypot(Math.max(spot.x - x, 0, x - spot.x - spot.width), Math.max(spot.y - y, 0, y - spot.y - spot.height));
      if (distance < least) [least, over] = [distance, i];
    }
    if (over !== this.pointed) {
      this.pointed = over;
      this.show();
    }
    return over >= 0;
  }
  /** For whoever has no pointer: Tab goes on to the next press and says its name, and Enter presses it. False if the key is for somebody else. */
  key(event: KeyboardEvent): boolean {
    if (event.key === "Enter") return this.keyedAt !== null && this.press();
    if (event.key !== "Tab" || this.presses.length === 0) return false;
    event.preventDefault();
    const { length } = this.presses;
    this.pointed = event.shiftKey ? (Math.max(0, this.pointed) + length - 1) % length : (this.pointed + 1) % length;
    this.keyedAt = { pointer: this.pointer };
    this.show();
    document.querySelector("#spoken")!.append(Object.assign(document.createElement("p"), { textContent: this.presses[this.pointed]!.name }));
    return true;
  }
  /** Presses what is pointed at. False if there is nothing. */
  press(): boolean {
    const pressed = this.presses[this.pointed];
    pressed?.press();
    return pressed !== undefined;
  }
}
