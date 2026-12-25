import { duck } from "../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../collapse/wax.ts";
import { OUR_PUNK, TOAD_NUMBER_2 } from "./masks/bead-pictures.ts";

// The masks, the way the same child draws them every time, and the duck with one on.

/** Ironed beads, one for each dot of a picture that is made of dots. Whatever has no colour is no bead. */
function beads(sheet: Sheet, rows: readonly string[], colors: Record<string, Color>, x: number, y: number, size: number): void {
  for (const [down, row] of rows.entries()) for (const [along, key] of [...row].entries()) {
    const color = colors[key];
    if (color) sheet.dot(x + (along + 0.5) * size, y + (down + 0.5) * size, size * 0.58, color);
  }
}

/** Nouns gives its glasses to everybody (CC0), so these are them, dot by dot. */
const GLASSES = [
  "   rrrrrr rrrrrr",
  "   rwwkkr rwwkkr",
  "rrrrwwkkrrrwwkkr",
  "r  rwwkkr rwwkkr",
  "r  rwwkkr rwwkkr",
  "   rrrrrr rrrrrr",
] as const;

const TOAD_COLORS: Record<string, Color> = { k: "charcoal", s: "orange", d: "tan", o: "tan", t: "teal", e: "jade", w: "white", m: "butter" };
const PUNK_COLORS: Record<string, Color> = { k: "charcoal", s: "tan", o: "brown", r: "red", d: "ember", w: "white" };

const both = (draw: (side: 1 | -1) => void): void => {
  draw(-1);
  draw(1);
};
const flipped = (points: readonly Point[], side: number): Point[] => points.map(([x, y]) => [x * side, y]);

/** Each round its own middle, 100 from there to the side. */
export const MASK_PICTURES: Record<"fox" | "glasses" | "squares" | "toad" | "ghost" | "cow" | "nobody", (sheet: Sheet) => void> = {
  fox: (sheet) => {
    const facet = (points: readonly Point[], color: Color, lean: number) => sheet.sides(points, color, { edge: color, press: 1, lean, gap: 5, width: 4 });
    both((side) => {
      const half = (points: readonly Point[], color: Color, lean: number) => facet(flipped(points, side), color, lean * side);
      half([[92, -122], [102, -52], [86, -20], [48, -44]], "cocoa", 1.3);
      half([[92, -122], [48, -44], [28, -62]], "flame", -0.9);
      half([[28, -62], [48, -44], [42, -8], [20, 2]], "flame", 0.4);
      half([[48, -44], [86, -20], [64, 4], [42, -8]], "coral", -0.4);
      half([[86, -20], [104, 26], [56, 26], [64, 4]], "coral", 0.9);
      half([[104, 26], [88, 74], [48, 60], [56, 26]], "ember", -0.7);
      half([[20, 2], [42, -8], [64, 4], [56, 26], [17, 26]], "ember", 0);
      half([[17, 26], [56, 26], [48, 60], [16, 62]], "flame", 1.1);
      half([[16, 62], [48, 60], [36, 88], [13, 100]], "white", 0.3);
      half([[24, 6], [54, 2], [46, 18], [27, 18]], "charcoal", 0);
    });
    facet([[-28, -62], [28, -62], [15, 62], [-15, 62]], "coral", 1.5);
    facet([[-13, 82], [13, 82], [13, 100], [-13, 100]], "silver", 0);
    facet([[-17, 58], [17, 58], [12, 82], [-12, 82]], "cocoa", 0);
  },
  glasses: (sheet) => beads(sheet, GLASSES, { r: "red", w: "white", k: "charcoal" }, -100, -38, 12.5),
  squares: (sheet) => beads(sheet, OUR_PUNK, PUNK_COLORS, -100, -100, 200 / 24),
  toad: (sheet) => beads(sheet, TOAD_NUMBER_2, TOAD_COLORS, -100, -58, 7.7),
  ghost: (sheet) => {
    sheet.shape([[-84, 20], [-72, -56], [-34, -96], [0, -104], [34, -96], [72, -56], [84, 20], [98, 88], [66, 104], [34, 86], [0, 106], [-34, 86], [-66, 104], [-98, 88]], "white", { edge: "pencil", press: 1, width: 8, isLoose: false });
    both((side) => void sheet.fill(Sheet.ring(side * 26, -26, 13, 25), "charcoal", { press: 1, gap: 4 }));
  },
  cow: (sheet) => {
    both((side) => {
      sheet.shape(flipped([[34, -54], [74, -72], [84, -112], [100, -100], [92, -62], [62, -42]], side), "cream", { edge: "pencil", press: 1, gap: 5, width: 7, isLoose: false });
      sheet.shape(flipped([[54, -42], [92, -50], [114, -34], [98, -16], [54, -20]], side), "cream", { edge: "pencil", press: 1, gap: 5, width: 7, isLoose: false });
    });
    sheet.sides([[-62, -56], [62, -56], [48, 24], [54, 42], [44, 82], [-44, 82], [-54, 42], [-48, 24]], "cream", { edge: "pencil", press: 1, gap: 4, width: 7 });
    both((side) => void sheet.dot(side * 28, -14, 17, "charcoal").dot(side * 18, 54, 13, "charcoal"));
  },
  nobody: (sheet) => {
    sheet.shape([[-100, 104], [-96, 20], [-78, -66], [-30, -112], [10, -120], [44, -104], [82, -58], [96, 20], [100, 104]], "slate", { edge: "charcoal", press: 0.95, width: 9, isLoose: false });
    sheet.fill(Sheet.ring(0, 0, 60, 76), "silver", { press: 1, lean: -0.9 }).line([...Sheet.ring(0, 0, 60, 76), Sheet.ring(0, 0, 60, 76)[0]!], "charcoal", 8, 0.9, 1);
    sheet.line([[-34, -4], [-6, -46]], "white", 11, 1).line([[-22, 26], [28, -44]], "white", 7, 1);
    both((side) => void sheet.line([[side * 20, 76], [side * 22, 98]], "white", 7, 1).dot(side * 22, 98, 8, "white"));
    sheet.ball(70, 72, 25, 25, "orange", { edge: "ember", press: 1, width: 5, isLoose: false }).write("₿", 70, 86, 40, "white", { align: "center", press: 1, loose: 0 });
  },
};
export type DrawnMask = keyof typeof MASK_PICTURES;

/** `size` is how far it is from the middle to the side. */
export const mask = (sheet: Sheet, id: DrawnMask, x: number, y: number, size: number): void => sheet.within(x, y, size / 100, () => MASK_PICTURES[id](sheet));

/** Her beak and the rest of her stay to be seen, so that she is still the duck. */
export function duckWearing(sheet: Sheet, id: DrawnMask, x: number, y: number, size: number, way: 1 | -1 = 1): void {
  duck(sheet, x, y, size, { way });
  const [hx, hy] = [x - size * 0.62 * way, y - size * 0.62];
  mask(sheet, id, hx, hy - size * 0.1, size * 0.62);
  if (id !== "glasses") sheet.sides([[hx - way * size * 0.3, hy - size * 0.02], [hx - way * size, hy + size * 0.16], [hx - way * size * 0.3, hy + size * 0.34]], "orange", { edge: "red", width: Math.max(4, size * 0.06), press: 1 });
}
