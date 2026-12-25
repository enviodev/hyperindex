import { duck, person, round } from "../collapse/drawn-things.ts";
import type { Color, Sheet } from "../collapse/wax.ts";
import type { MaskId } from "./masks.ts";

// The masks, the way the same child draws them every time, and whoever has one on.

/** Large round eyes with a light in them. `look` and `up` are how far they are turned, from -1 to 1. */
export function eyes(sheet: Sheet, x: number, y: number, apart: number, size: number, { look = 0, up = 0, white = "white" as Color } = {}): void {
  for (const side of [-1, 1]) {
    const ex = x + side * apart;
    sheet.ball(ex, y, size, size * 1.08, white, { press: 1, width: Math.max(3.5, size * 0.28), isLoose: false });
    sheet.dot(ex + look * size * 0.34, y - up * size * 0.34, size * 0.66).dot(ex + look * size * 0.34 - size * 0.2, y - up * size * 0.34 - size * 0.24, size * 0.2, "white");
  }
}
export function rosy(sheet: Sheet, x: number, y: number, apart: number, size: number): void {
  for (const side of [-1, 1]) sheet.ball(x + side * apart, y, size, size * 0.8, "pink", { edge: "pink", width: 4, press: 0.6 });
}
const smile = (sheet: Sheet, x: number, y: number, wide: number, width = 8, color: Color = "black"): Sheet => sheet.line([[x - wide, y - wide * 0.3], [x - wide * 0.45, y + wide * 0.14], [x, y + wide * 0.26], [x + wide * 0.45, y + wide * 0.14], [x + wide, y - wide * 0.3]], color, width, 0.95, 1);

/** The duck's face, seen from the front, the way it comes out in seven rows of seven. */
const SQUARES = [
  ".yyyyy.",
  "yyyyyyy",
  "ywkywky",
  "ykkykky",
  "pyoooyp",
  "yyyoyyy",
  ".yyyyy.",
] as const;
const SQUARE_COLORS: Record<string, Color> = { y: "yellow", k: "black", w: "white", o: "orange", p: "pink" };
/** The one that has come off. */
export const LOOSE_SQUARE: Color = "yellow";

/** Each round its own middle, 100 from there to the side. */
export const MASK_PICTURES: Record<Exclude<MaskId, "me">, (sheet: Sheet) => void> = {
  fox: (sheet) => {
    // One ear is higher than the other.
    sheet.shape([[-94, -26], [-104, -92], [-84, -124], [-22, -82]], "brown", { edge: "brown", press: 0.8, width: 11 }).shape([[20, -86], [66, -158], [92, -148], [98, -30]], "brown", { edge: "brown", press: 0.8, width: 11 });
    sheet.fill([[-80, -52], [-84, -96], [-46, -76]], "pink", { press: 0.9 }).fill([[46, -84], [74, -126], [82, -58]], "pink", { press: 0.9 });
    sheet.ball(0, 0, 102, 94, "brown", { edge: "brown", press: 0.72, width: 12, isLoose: false });
    // Cotton wool.
    for (const side of [-1, 1]) sheet.ball(side * 52, 36, 46, 38, "white", { edge: "tan", press: 1, width: 7, isLoose: false });
    sheet.ball(0, 48, 40, 34, "white", { edge: "white", press: 1, isLoose: false });
    eyes(sheet, 0, -20, 38, 22, { look: 0.5, up: 0.3 });
    // Not sure at all.
    sheet.line([[-62, -54], [-24, -66]], "black", 9).line([[24, -52], [58, -50]], "black", 9);
    sheet.dot(0, 26, 15).line([[-20, 56], [-8, 50], [4, 56], [18, 50]], "black", 8, 0.95, 1);
  },
  glasses: (sheet) => {
    sheet.line([[-104, 0], [-122, 2], [-122, 26]], "red", 17, 1, 1).line([[-10, -2], [12, -2]], "red", 17, 1, 1);
    for (const x of [-100, 14]) {
      sheet.box(x, -44, 86, 84, "white", { edge: "red", press: 1, width: 20 }).fill([[x + 42, -32], [x + 74, -32], [x + 74, 28], [x + 42, 28]], "black", { press: 1 });
    }
  },
  nobody: (sheet) => {
    sheet.sides([[-88, -112], [-62, -124], [-36, -108], [-8, -124], [22, -110], [50, -126], [88, -110], [98, 92], [-96, 94]], "tan", { edge: "brown", press: 0.72, width: 12 });
    sheet.line([[-92, -72], [90, -76]], "brown", 6, 0.6);
    sheet.ball(-36, -8, 21, 25, "black", { press: 1, isLoose: false }).ball(40, -20, 21, 25, "black", { press: 1, isLoose: false });
    sheet.dot(-42, -18, 6, "white").dot(34, -30, 6, "white");
  },
  squares: (sheet) => {
    const wide = 30;
    for (const [row, colors] of SQUARES.entries()) for (const [column, key] of [...colors].entries()) {
      const color = SQUARE_COLORS[key];
      if (!color) continue;
      const [left, top] = [(column - 3.5) * wide, (row - 3.5) * wide];
      sheet.fill([[left, top], [left + wide, top], [left + wide, top + wide], [left, top + wide]], color, { press: 0.95, gap: 5, lean: (row + column) % 2 ? 0 : 1.57 });
      sheet.line([[left, top], [left + wide, top], [left + wide, top + wide], [left, top + wide], [left, top]], color === "black" ? "black" : round(color), 4, 0.9, 1);
    }
  },
  ghost: (sheet) => pillowcase(sheet, 100, 128),
  honey: (sheet) => {
    sheet.shape([[-92, -72], [-112, -10], [-100, 66], [-62, 98], [62, 98], [102, 64], [112, -12], [92, -72]], "orange", { edge: "brown", press: 0.8, width: 12, isLoose: false });
    sheet.box(-104, -104, 208, 36, "tan", { edge: "brown", press: 0.8, width: 11 });
    sheet.shape([[-100, -72], [98, -74], [96, -30], [72, -26], [66, 16], [48, 18], [42, -30], [4, -36], [-16, -30], [-24, -8], [-40, -8], [-48, -34], [-96, -34]], "yellow", { edge: "yellow", press: 1, width: 8, isLoose: false });
    // It was for something else first.
    sheet.write("jam", -84, -74, 33, "purple", { press: 1 }).line([[-88, -82], [-34, -88]], "red", 6, 1).write("honey", -18, -74, 36, "red", { press: 1 });
    eyes(sheet, 0, 14, 40, 22);
    smile(sheet, 0, 52, 22, 9);
    rosy(sheet, 0, 46, 66, 13);
  },
  dinosaur: (sheet) => {
    // Five horns of five sizes.
    for (const [x, y, size] of [[-82, -48, 26], [-44, -78, 40], [2, -88, 30], [46, -80, 52], [86, -48, 34]] as const) sheet.shape([[x - size * 0.5, y + 12], [x + x * 0.08 - size * 0.16, y - size], [x + x * 0.08 + size * 0.2, y - size], [x + size * 0.5, y + 12]], "yellow", { edge: "orange", press: 0.95, width: 9, isLoose: false });
    sheet.shape([[-98, -14], [-76, -72], [-8, -90], [70, -76], [102, -20], [94, 50], [48, 86], [-40, 90], [-92, 56]], "lime", { edge: "green", press: 0.85, width: 12, isLoose: false });
    // Thumbs were here.
    for (const [x, y] of [[-54, -56], [66, 44], [-66, 40]] as const) sheet.line([[x - 9, y + 4], [x - 4, y - 7], [x + 7, y - 6], [x + 10, y + 5]], "green", 5);
    eyes(sheet, 0, -14, 42, 25);
    smile(sheet, 0, 42, 46, 10);
    sheet.box(6, 48, 22, 25, "white", { press: 1, width: 7 });
    rosy(sheet, 0, 26, 72, 13);
  },
  toad: (sheet) => {
    // Cut out of a sponge, so it has corners, and holes.
    sheet.shape([[-100, -28], [-90, -66], [90, -68], [102, -26], [96, 62], [66, 82], [-68, 82], [-98, 58]], "lime", { edge: "green", press: 0.9, width: 12, isLoose: false });
    for (const [x, y, size] of [[-76, -36, 8], [0, -46, 10], [78, 4, 9], [-80, 14, 9], [42, 66, 7], [-40, 68, 8], [4, 2, 6]] as const) sheet.dot(x, y, size, "green");
    // They look different ways.
    for (const [x, look] of [[-48, -12], [50, 12]] as const) sheet.ball(x, -76, 38, 37, "white", { edge: "green", press: 1, width: 10, isLoose: false }).dot(x + look, -78 + look * 0.5, 17).dot(x + look - 6, -84 + look * 0.5, 5, "white");
    sheet.line([[-78, 22], [-44, 44], [0, 50], [46, 43], [80, 20]], "black", 11, 0.95, 1);
    rosy(sheet, 0, 20, 88, 11);
  },
  cow: (sheet) => {
    for (const side of [-1, 1]) {
      sheet.shape([[side * 84, -50], [side * 134, -66], [side * 144, -38], [side * 92, -14]], "pink", { edge: "pencil", press: 0.85, width: 9 });
      sheet.shape([[side * 42, -84], [side * 58, -124], [side * 78, -120], [side * 70, -72]], "yellow", { edge: "orange", press: 0.95, width: 8 });
    }
    sheet.ball(0, -6, 98, 90, "white", { edge: "pencil", press: 1, width: 12, isLoose: false });
    sheet.shape([[18, -88], [72, -66], [90, -12], [52, 4], [22, -28]], "brown", { edge: "brown", press: 0.7, width: 6 });
    sheet.ball(0, 48, 62, 40, "pink", { edge: "brown", press: 0.9, width: 8, isLoose: false }).dot(-22, 34, 8, "brown").dot(22, 34, 8, "brown");
    eyes(sheet, 0, -26, 40, 21);
    for (const side of [-1, 1]) for (const i of [0, 1]) sheet.line([[side * (52 + i * 10), -44 + i * 10], [side * (64 + i * 12), -60 + i * 14]], "black", 6);
  },
  owl: (sheet) => {
    for (const side of [-1, 1]) sheet.shape([[side * 34, -96], [side * 88, -142], [side * 102, -60]], "brown", { edge: "brown", press: 0.85, width: 10 });
    sheet.shape([[-100, -44], [-60, -104], [0, -112], [60, -104], [100, -44], [98, 60], [54, 100], [-54, 100], [-98, 60]], "tan", { edge: "brown", press: 0.82, width: 12, isLoose: false });
    // Corners of envelopes.
    for (const [x, y] of [[-46, 66], [0, 72], [46, 66], [-24, 90], [24, 90]] as const) sheet.line([[x - 14, y - 6], [x, y + 9], [x + 14, y - 6]], "brown", 7);
    eyes(sheet, 0, -24, 46, 42);
    // The one eyebrow.
    sheet.line([[-88, -88], [-40, -70], [0, -62], [40, -70], [88, -88]], "brown", 18, 1);
    sheet.shape([[-14, 8], [14, 8], [2, 44]], "orange", { edge: "red", press: 1, width: 8, isLoose: false });
  },
  horn: (sheet) => {
    sheet.line([[-70, -34], [-90, 20], [-72, 70]], "blue", 6).line([[70, -34], [90, 20], [72, 70]], "blue", 6);
    sheet.shape([[-40, -56], [-10, -192], [12, -190], [40, -56]], "tan", { edge: "brown", press: 0.9, width: 12, isLoose: false });
    for (const [y, wide] of [[-88, 28], [-120, 22], [-152, 14]] as const) sheet.line([[-wide, y + 6], [wide, y - 6]], "brown", 8);
    for (const x of [-60, -30, 0, 30, 60]) sheet.ball(x, -50 + Math.abs(x) * 0.16, 24, 20, "brown", { edge: "brown", press: 0.85, width: 7 });
  },
};

/** With one smile, and then another one to be sure. From the top of it down to `foot`. */
export function pillowcase(sheet: Sheet, wide: number, foot: number): void {
  sheet.shape([[-wide * 0.94, -100], [-wide * 0.5, -112], [wide * 0.5, -110], [wide * 0.96, -98], [wide, foot * 0.4], [wide * 1.12, foot], [wide * 0.7, foot - 12], [wide * 0.36, foot + 4], [0, foot - 10], [-wide * 0.4, foot + 4], [-wide * 0.76, foot - 10], [-wide * 1.1, foot], [-wide, foot * 0.4]], "white", { edge: "blue", press: 1, width: 10, isLoose: false });
  for (const [i, x] of [-0.78, -0.4, 0, 0.4, 0.78].entries()) flower(sheet, x * wide, foot - 34 + (i % 2) * 5, 11, i % 2 ? "red" : "purple");
  sheet.ball(-34, -40, 19, 23, "black", { press: 1, isLoose: false }).ball(38, -48, 15, 19, "black", { press: 1, isLoose: false }).dot(-40, -48, 6, "white").dot(34, -55, 5, "white");
  smile(sheet, 0, 2, 40, 10, "red");
  smile(sheet, 2, 30, 30, 9, "purple");
  rosy(sheet, 2, -8, 64, 13);
}
export function flower(sheet: Sheet, x: number, y: number, size: number, color: Color): void {
  for (let i = 0; i < 5; i++) sheet.dot(x + Math.cos(i * 1.257) * size * 0.8, y + Math.sin(i * 1.257) * size * 0.8, size * 0.52, color);
  sheet.dot(x, y, size * 0.45, "yellow");
}

export const mask = (sheet: Sheet, id: Exclude<MaskId, "me">, x: number, y: number, size: number): void => sheet.within(x, y, size / 100, () => MASK_PICTURES[id](sheet));

type Clothes = NonNullable<Parameters<typeof person>[4]>;
/** Some masks go lower than a face does, and a horn goes on top of it. */
const SITS: Partial<Record<MaskId, number>> = { ghost: 0.02, horn: -0.02, glasses: -0.02 };
export function childWearing(sheet: Sheet, id: MaskId, x: number, foot: number, size: number, clothes: Clothes = {}): void {
  person(sheet, x, foot, size, clothes);
  if (id !== "me") mask(sheet, id, x, foot - size * (0.79 - (SITS[id] ?? 0)), size * (id === "glasses" ? 0.21 : 0.265));
}
/** Its beak has to come out somewhere. */
export function duckWearing(sheet: Sheet, id: Exclude<MaskId, "me">, x: number, y: number, size: number, way: 1 | -1 = 1): void {
  duck(sheet, x, y, size, { way });
  const [hx, hy] = [x - size * 0.62 * way, y - size * 0.62];
  mask(sheet, id, hx, hy - (id === "horn" ? size * 0.26 : 0), size * (id === "horn" ? 0.5 : 0.62));
  if (id === "horn") return;
  sheet.sides([[hx - way * size * 0.42, hy + size * 0.02], [hx - way * size * 1.02, hy + size * 0.2], [hx - way * size * 0.4, hy + size * 0.36]], "orange", { edge: "red", width: Math.max(4, size * 0.06), press: 1 });
}
