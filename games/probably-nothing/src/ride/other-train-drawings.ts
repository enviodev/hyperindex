import { duck, ground, person } from "../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../collapse/wax.ts";
import type { LoadId } from "./other-train-loads.ts";

/** Round what is drawn, and plain to see. */
const solid = (edge: Color, width = 9) => ({ edge, width, press: 1, isLoose: false });

/** One of the pieces that a roll is cut in: its round end, and a bit of its side. */
function roll(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.ball(x + size * 0.34, y - size * 0.04, size, size, "charcoal", solid("black", 6)).ball(x, y, size, size, "charcoal", solid("black", 6)).ball(x, y, size * 0.8, size * 0.8, "white", { ...solid("silver", 5) }).ball(x, y, size * 0.36, size * 0.36, "orange", solid("orange", 5));
}
function sign(sheet: Sheet, x: number, y: number, word: string, color: Color): void {
  sheet.line([[x, y + 30], [x, y + 128]], "brown", 8, 1).box(x - 48, y - 30, 96, 62, "white", { edge: "black", press: 1, width: 6 });
  sheet.write(word, x, y + 18, 48, color, { align: "center", loose: 0 });
}
/** Seen from the side, with whoever drives it, to the left. */
function car(sheet: Sheet, x: number, y: number, size: number): void {
  duck(sheet, x + size * 0.12, y - size * 0.62, size * 0.46);
  sheet.shape([[x - size * 1.1, y], [x - size * 1.12, y - size * 0.32], [x - size * 0.96, y - size * 0.5], [x - size * 0.42, y - size * 0.52], [x - size * 0.36, y - size * 0.4], [x + size * 0.62, y - size * 0.4], [x + size * 0.7, y - size * 0.54], [x + size * 1.04, y - size * 0.48], [x + size * 1.1, y]], "red", solid("ember", 10));
  sheet.line([[x - size * 0.4, y - size * 0.52], [x - size * 0.3, y - size * 0.86]], "sky", 11, 1).ball(x - size * 1.06, y - size * 0.28, size * 0.09, size * 0.1, "yellow", solid("orange", 5));
  for (const side of [-1, 1]) sheet.ball(x + side * size * 0.62, y, size * 0.27, size * 0.27, "charcoal", solid("black", 7)).ball(x + side * size * 0.62, y, size * 0.11, size * 0.11, "white", { press: 1, width: 5 });
}

/** On paper of `PICTURE.width` by `PICTURE.height`: 680 by 510. */
export const LOAD_DRAWINGS: Record<LoadId, (sheet: Sheet) => void> = {
  sushi: (sheet) => {
    sheet.box(56, 352, 568, 60, "tan", { edge: "brown", press: 0.95, width: 10 }).box(110, 412, 44, 34, "brown", { press: 0.9 }).box(526, 412, 44, 34, "brown", { press: 0.9 });
    // What is left of it, and what is cut already.
    sheet.shape([[330, 262], [612, 252], [622, 352], [330, 356]], "charcoal", solid("black", 9));
    roll(sheet, 330, 308, 48);
    for (const x of [106, 214]) roll(sheet, x, 308, 45);
    // The sword that cuts it.
    sheet.shape([[256, 330], [246, 306], [292, 200], [376, 104], [398, 124], [322, 222]], "silver", solid("grey", 9)).line([[266, 312], [312, 210], [380, 124]], "white", 8, 1);
    sheet.line([[362, 88], [416, 138]], "yellow", 20, 1).line([[398, 100], [488, 18]], "red", 34, 1);
    for (const [x, y] of [[418, 82], [444, 58], [470, 35]] as const) sheet.dot(x, y, 13, "white");
    sheet.write("snip", 116, 206, 76, "red", { tilt: -0.08 });
  },

  judge: (sheet) => {
    for (const x of [44, 584]) sheet.box(x, 60, 52, 316, "white", { edge: "grey", press: 1, width: 9 }).box(x - 16, 36, 84, 28, "white", { edge: "grey", press: 1, width: 8 }).box(x - 16, 372, 84, 28, "white", { edge: "grey", press: 1, width: 8 });
    // What it is about.
    sheet.box(236, 14, 208, 208, "ice", { edge: "orange", press: 1, width: 16 });
    for (const side of [-1, 1]) sheet.ball(340 + side * 62, 116, 22, 48, "brown", solid("cocoa", 7), side * -0.25);
    sheet.ball(340, 112, 62, 60, "amber", solid("brown", 8)).ball(340, 142, 32, 25, "cream", solid("brown", 6)).ball(340, 130, 12, 9, "black", { press: 1 });
    for (const side of [-1, 1]) sheet.dot(340 + side * 24, 98, 14);
    sheet.line([[326, 150], [340, 156], [354, 150]], "black", 5, 1);
    sheet.box(20, 398, 640, 88, "purple", { edge: "purple", press: 1, width: 10 });
    for (const [i, x] of [174, 352, 530].entries()) {
      duck(sheet, x, 366, 54);
      sign(sheet, x + 44, 276, i === 2 ? "no" : "yes", i === 2 ? "red" : "green");
    }
    // Somebody has to say that it is decided.
    sheet.line([[482, 206], [548, 160]], "tan", 15, 1).box(446, 176, 48, 78, "brown", { edge: "cocoa", press: 1, width: 8 }, 0.95);
  },

  passenger: (sheet) => {
    ground(sheet, 432, "tan", null);
    // The pump, with its hose hung up again.
    sheet.ball(546, 62, 48, 46, "white", solid("purple", 9));
    sheet.shape([[462, 420], [462, 150], [486, 112], [606, 112], [630, 150], [630, 420]], "purple", solid("purple", 12)).box(444, 412, 204, 32, "white", { edge: "grey", press: 1, width: 8 });
    sheet.box(478, 158, 136, 88, "white", { edge: "black", press: 1, width: 7 }).write("PAID", 546, 220, 56, "green", { align: "center", loose: 0 });
    for (const y of [286, 318, 350]) sheet.line([[504, y], [588, y]], "white", 9, 1);
    sheet.line([[460, 236], [424, 250], [418, 330], [434, 390], [462, 366]], "charcoal", 12, 1);
    car(sheet, 214, 414, 158);
  },

  pieces: (sheet) => {
    ground(sheet, 440);
    const block = (x: number, y: number, size: number, hasDoor = false) => {
      sheet.box(x, y, size, size, "cream", { edge: "brown", press: 1, width: 8 });
      if (hasDoor) sheet.box(x + size * 0.3, y + size * 0.26, size * 0.42, size * 0.72, "teal", { edge: "green", press: 1, width: 6 }).dot(x + size * 0.62, y + size * 0.62, 8, "yellow");
      else sheet.box(x + size * 0.24, y + size * 0.22, size * 0.52, size * 0.5, "sky", { edge: "charcoal", press: 1, width: 6 }).line([[x + size * 0.5, y + size * 0.22], [x + size * 0.5, y + size * 0.72]], "charcoal", 5, 1);
    };
    const [side, step, left] = [96, 104, 34];
    sheet.box(left + 60, 48, 34, 86, "cream", { edge: "brown", press: 1, width: 7 });
    // The roof was sawn as well.
    for (const points of [[[left - 18, 216], [left + 96, 214], [left + 96, 112]], [[left + 106, 214], [left + 202, 214], [left + 202, 106], [left + 154, 62], [left + 106, 106]], [[left + 212, 214], [left + 326, 216], [left + 212, 112]]] as const) sheet.sides(points, "teal", { edge: "green", press: 1, width: 9 });
    for (let row = 0; row < 2; row++) for (let column = 0; column < 3 - row; column++) block(left + column * step, 228 + row * step, side, row === 1 && column === 1);
    // Three of the many whose it is.
    for (const [i, top] of (["red", "blue"] as const).entries()) {
      const x = 442 + i * 144;
      person(sheet, x, 486, 210, { top, hair: i ? "black" : "brown", arms: [[-0.2, -0.34], [0.2, -0.34]] });
      block(x - 42, 218, 82);
    }
    sheet.write("mine", 400, 178, 54, "red", { tilt: -0.05 }).write("mine", 548, 170, 54, "blue", { tilt: 0.05 });
  },

  plane: (sheet) => {
    for (const [x, y, size] of [[92, 92, 58], [598, 420, 62]] as const) sheet.shape([[x - size, y + size * 0.3], [x - size * 0.9, y - size * 0.3], [x - size * 0.3, y - size * 0.62], [x + size * 0.4, y - size * 0.5], [x + size, y - size * 0.1], [x + size, y + size * 0.34]], "ice", solid("sky", 7));
    // Two ducks, one behind the other.
    duck(sheet, 300, 212, 74);
    duck(sheet, 440, 206, 74);
    sheet.sides([[546, 246], [640, 96], [650, 256]], "red", { edge: "ember", press: 1, width: 10 });
    const body: Point[] = [[64, 292], [96, 240], [190, 208], [360, 204], [520, 226], [648, 254], [650, 292], [520, 356], [340, 386], [180, 372], [90, 342]];
    sheet.shape(body, "white", solid("charcoal", 11));
    sheet.sides([[172, 220], [214, 212], [214, 370], [172, 362]], "red", { edge: "red", press: 1, width: 5 }).sides([[226, 211], [268, 209], [268, 376], [226, 371]], "blue", { edge: "blue", press: 1, width: 5 });
    sheet.sides([[326, 300], [446, 296], [520, 428], [402, 440]], "white", { edge: "charcoal", press: 1, width: 10 }).sides([[374, 390], [492, 380], [514, 422], [400, 432]], "blue", { edge: "blue", press: 1, width: 5 });
    sheet.shape([[48, 288], [30, 196], [44, 156], [62, 196], [60, 286]], "tan", solid("brown", 7)).shape([[48, 296], [34, 380], [46, 424], [64, 384], [60, 296]], "tan", solid("brown", 7)).ball(56, 292, 22, 22, "yellow", solid("orange", 7));
    sheet.line([[232, 380], [218, 424]], "charcoal", 9, 1).ball(214, 444, 34, 34, "charcoal", solid("black", 7)).ball(214, 444, 13, 13, "white", { press: 1, width: 5 });
  },

  owl: (sheet) => {
    for (const side of [-1, 1]) sheet.sides([[322 + side * 60, 96], [322 + side * 148, 20], [322 + side * 142, 168]], "navy", { edge: "charcoal", press: 1, width: 10 });
    sheet.shape(Sheet.ring(322, 266, 182, 212, 0, 40), "navy", solid("charcoal", 12));
    for (const side of [-1, 1]) {
      sheet.shape([[322 + side * 158, 210], [322 + side * 204, 270], [322 + side * 192, 372], [322 + side * 144, 420], [322 + side * 136, 310]], "blue", solid("charcoal", 9));
      // A brow, and half a round eye under it.
      const at = (along: number, down: number): Point => [322 + side * (18 + along - down * 0.24), 214 - along * 0.15 + down];
      sheet.shape([at(4, 4), ...Array.from({ length: 9 }, (_, i): Point => at(70 - Math.cos((i / 8) * Math.PI) * 62, 4 + Math.sin((i / 8) * Math.PI) * 62)), at(132, 4)], "white", solid("white", 5));
      sheet.shape([at(38, 6), ...Array.from({ length: 7 }, (_, i): Point => at(70 - Math.cos((i / 6) * Math.PI) * 32, 6 + Math.sin((i / 6) * Math.PI) * 34)), at(102, 6)], "black", solid("black", 4)).dot(...at(56, 18), 11, "white");
      sheet.line([at(-14, -2), at(150, -2)], "white", 21, 1);
      for (const toe of [-22, 0, 22]) sheet.line([[322 + side * 62 + toe, 470], [322 + side * 62 + toe, 490]], "tan", 13, 1);
    }
    sheet.sides([[302, 254], [342, 254], [322, 306]], "white", { edge: "silver", press: 1, width: 6 });
    // Somebody tries to look longer than she does.
    duck(sheet, 602, 430, 48, { mood: "oh" });
    sheet.write("...", 566, 330, 84, "charcoal");
  },

  curtain: (sheet) => {
    // Black outside, with its green edge to be seen all round.
    sheet.sides([[52, 34], [338, 48], [338, 484], [52, 466]], "charcoal", { edge: "black", press: 1, width: 12 }).sides([[342, 48], [628, 34], [628, 466], [342, 484]], "charcoal", { edge: "black", press: 1, width: 12 });
    sheet.sides([[74, 58], [326, 70], [326, 460], [74, 444]], "cream", { edge: "lime", press: 1, width: 10 }).sides([[354, 70], [606, 58], [606, 444], [354, 460]], "cream", { edge: "lime", press: 1, width: 10 });
    const tape = (x: number, y: number, long: number, tilt: number) => sheet.box(x - long / 2, y - 18, long, 36, "amber", { edge: "tan", press: 1, width: 5 }, tilt);
    // A photograph, and everything that is written there: all of it under sticky tape.
    sheet.box(126, 94, 148, 176, "sky", { edge: "charcoal", press: 0.8, width: 7 }).shape([[142, 266], [152, 222], [200, 206], [248, 222], [258, 266]], "grey", solid("grey", 6)).ball(200, 166, 36, 40, "grey", solid("grey", 6));
    for (const way of [-1, 1]) for (const [color, wide] of [["tan", 34], ["amber", 26]] as const) sheet.line([[200 - way * 78, 108], [200 + way * 78, 256]], color, wide, 1);
    for (const [y, tilt] of [[322, 0.04], [384, -0.03]] as const) sheet.line([[106, y], [292, y]], "grey", 8), tape(200, y, 204, tilt);
    for (const [y, tilt] of [[116, -0.04], [172, 0.02], [408, -0.02]] as const) sheet.line([[386, y], [576, y]], "grey", 8), tape(480, y, 204, tilt);
    sheet.write("over 18", 480, 274, 66, "black", { align: "center", loose: 0 });
    sheet.box(404, 294, 154, 76, "lime", { edge: "green", press: 1, width: 7 }).write("yes", 480, 352, 74, "black", { align: "center", loose: 0 });
  },
};
