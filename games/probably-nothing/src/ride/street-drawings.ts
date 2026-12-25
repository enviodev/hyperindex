import { duck } from "../collapse/drawn-things.ts";
import { type Color, type Sheet } from "../collapse/wax.ts";

/** Round what is drawn, and plain to see. */
const solid = (edge: Color, width = 9) => ({ edge, width, press: 1, isLoose: false });

/** One of the pieces that a roll is cut in: its round end, and a bit of its side. */
export function roll(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.ball(x + size * 0.34, y - size * 0.04, size, size, "charcoal", solid("black", 6)).ball(x, y, size, size, "charcoal", solid("black", 6)).ball(x, y, size * 0.8, size * 0.8, "white", { ...solid("silver", 5) }).ball(x, y, size * 0.36, size * 0.36, "orange", solid("orange", 5));
}
export function sign(sheet: Sheet, x: number, y: number, word: string, color: Color): void {
  sheet.line([[x, y + 30], [x, y + 128]], "brown", 8, 1).box(x - 48, y - 30, 96, 62, "white", { edge: "black", press: 1, width: 6 });
  sheet.write(word, x, y + 18, 48, color, { align: "center", loose: 0 });
}
/** Seen from the side, with whoever drives it, to the left. */
export function car(sheet: Sheet, x: number, y: number, size: number): void {
  duck(sheet, x + size * 0.12, y - size * 0.62, size * 0.46);
  sheet.shape([[x - size * 1.1, y], [x - size * 1.12, y - size * 0.32], [x - size * 0.96, y - size * 0.5], [x - size * 0.42, y - size * 0.52], [x - size * 0.36, y - size * 0.4], [x + size * 0.62, y - size * 0.4], [x + size * 0.7, y - size * 0.54], [x + size * 1.04, y - size * 0.48], [x + size * 1.1, y]], "red", solid("ember", 10));
  sheet.line([[x - size * 0.4, y - size * 0.52], [x - size * 0.3, y - size * 0.86]], "sky", 11, 1).ball(x - size * 1.06, y - size * 0.28, size * 0.09, size * 0.1, "yellow", solid("orange", 5));
  for (const side of [-1, 1]) sheet.ball(x + side * size * 0.62, y, size * 0.27, size * 0.27, "charcoal", solid("black", 7)).ball(x + side * size * 0.62, y, size * 0.11, size * 0.11, "white", { press: 1, width: 5 });
}
