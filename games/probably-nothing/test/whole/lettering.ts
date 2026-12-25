/** A word or a line of them, as it was drawn into a picture of the page's own. */
export interface Lettering {
  text: string;
  /** Pixels of that picture: its corners, from the top left one round to the bottom left, and how high its letters are drawn. */
  corners: [x: number, y: number][];
  letter: number;
}
declare global {
  interface Window {
    /** What stands in a picture that was drawn in the page. Nothing for any other. */
    wholeLettering(picture: object): readonly Lettering[];
  }
}

/** Runs in the page before anything of its own, and is sent there as text: it can use nothing from outside itself. */
export function rememberLettering(): void {
  type Context = CanvasRenderingContext2D;
  const written = new WeakMap<object, Lettering[]>();
  const boxOf = (corners: Lettering["corners"]) => {
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  };
  const cornersOf = (context: Context, left: number, top: number, right: number, bottom: number): Lettering["corners"] => {
    const { a, b, c, d, e, f } = context.getTransform();
    return ([[left, top], [right, top], [right, bottom], [left, bottom]] as const).map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  };
  /** Whatever is drawn over is gone: a picture is used again and again. */
  const forget = (picture: object, over: Lettering["corners"]) => {
    const before = written.get(picture);
    if (!before) return;
    const { left, right, top, bottom } = boxOf(over);
    written.set(picture, before.filter(({ corners }) => {
      const box = boxOf(corners);
      const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
      return x < left || x > right || y < top || y > bottom;
    }));
  };
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText, fillRect, clearRect } = proto;
  proto.fillText = function (this: Context, text: string, x: number, y: number, most?: number) {
    if (most === undefined) fillText.call(this, text, x, y);
    else fillText.call(this, text, x, y, most);
    if (!text.trim() || this.globalAlpha < 0.3) return;
    const measured = this.measureText(text);
    const share = most === undefined ? 1 : Math.min(1, most / measured.width);
    const corners = cornersOf(this, x - measured.actualBoundingBoxLeft * share, y - measured.actualBoundingBoxAscent, x + measured.actualBoundingBoxRight * share, y + measured.actualBoundingBoxDescent);
    const { b, d } = this.getTransform();
    const size = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10);
    written.set(this.canvas, [...(written.get(this.canvas) ?? []), { text, corners, letter: size * Math.hypot(b, d) }]);
  };
  proto.fillRect = function (this: Context, x: number, y: number, width: number, height: number) {
    fillRect.call(this, x, y, width, height);
    // A tint or a line across it leaves the words where they are.
    if (this.globalAlpha === 1 && typeof this.fillStyle === "string" && this.fillStyle.startsWith("#")) forget(this.canvas, cornersOf(this, x, y, x + width, y + height));
  };
  proto.clearRect = function (this: Context, x: number, y: number, width: number, height: number) {
    clearRect.call(this, x, y, width, height);
    forget(this.canvas, cornersOf(this, x, y, x + width, y + height));
  };
  for (const side of ["width", "height"] as const) {
    const property = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side)!;
    Object.defineProperty(HTMLCanvasElement.prototype, side, {
      ...property,
      set(this: HTMLCanvasElement, pixels: number) {
        written.delete(this);
        property.set!.call(this, pixels);
      },
    });
  }
  window.wholeLettering = (picture) => written.get(picture) ?? [];
}
