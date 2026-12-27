import { arrow, cat, dashes, drops, duck, house, wobbles } from "../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../collapse/wax.ts";
import { FLAPS, type FlapId } from "../story/flap-words.ts";

export const PAGE = { width: 680, height: 520 };
/** Where the words end and the drawing begins. */
const BELOW = { oneRow: 118, twoRows: 178 };
const PAPERS = { flap: "#f9e3a0", inside: "#fbf4e2" };

const solid = (edge: Color, width = 8) => ({ edge, width, press: 1, isLoose: false });
const coin = (sheet: Sheet, x: number, y: number, size: number, mark = "1") => {
  sheet.ball(x, y, size, size, "yellow", solid("orange", size * 0.13)).write(mark, x, y + size * 0.42, size * 1.25, "brown", { align: "center", press: 1, loose: 0 });
};
const key = (sheet: Sheet, x: number, y: number, size: number) => {
  sheet.line([[x, y], [x + size, y]], "yellow", 22, 1, 1).line([[x + size, y], [x + size, y + size * 0.3]], "yellow", 20, 1, 1).line([[x + size * 0.74, y], [x + size * 0.74, y + size * 0.24]], "yellow", 20, 1, 1);
  sheet.line([...Sheet.ring(x - size * 0.28, y, size * 0.28), [x, y] as Point], "yellow", 22, 1, 1);
};
const machine = (sheet: Sheet, x: number, y: number) => {
  sheet.box(x - 130, y - 110, 260, 220, "teal", { edge: "navy", press: 1, width: 10 }).box(x - 70, y - 70, 140, 70, "white", { edge: "navy", press: 1, width: 7 });
  for (const [dx, color] of [[-60, "red"], [0, "yellow"], [60, "green"]] as const) sheet.ball(x + dx, y + 58, 19, 19, color, solid("navy", 6));
};
const jar = (sheet: Sheet, x: number, foot: number, size: number) => {
  sheet.sides([[x - size * 0.62, foot - size * 1.5], [x + size * 0.62, foot - size * 1.5], [x + size * 0.7, foot], [x - size * 0.7, foot]], "ice", { edge: "slate", press: 0.5, width: 9 });
  sheet.box(x - size * 0.7, foot - size * 1.72, size * 1.4, size * 0.24, "red", { edge: "brown", press: 1, width: 7 });
};
const telephone = (sheet: Sheet, x: number, y: number) => {
  sheet.sides([[x - 90, y - 40], [x + 90, y - 40], [x + 130, y + 90], [x - 130, y + 90]], "red", { edge: "brown", press: 1, width: 9 }).ball(x, y + 28, 46, 42, "white", solid("brown", 7));
  sheet.line([[x - 128, y - 62], [x - 80, y - 96], [x + 80, y - 96], [x + 128, y - 62]], "brown", 40, 1).line([[x - 128, y - 62], [x - 80, y - 96], [x + 80, y - 96], [x + 128, y - 62]], "red", 26, 1);
};
const cup = (sheet: Sheet, x: number, y: number) => {
  sheet.line([[x + 80, y - 30], [x + 140, y - 24], [x + 132, y + 34], [x + 74, y + 44]], "blue", 17, 1).sides([[x - 96, y - 64], [x + 96, y - 64], [x + 70, y + 84], [x - 70, y + 84]], "sky", { edge: "blue", press: 1, width: 10 });
  sheet.ball(x, y - 64, 94, 17, "brown", solid("blue", 8));
  for (const dx of [-44, 0, 44]) sheet.line([[x + dx, y - 94], [x + dx + 14, y - 116], [x + dx - 8, y - 138], [x + dx + 8, y - 160]], "grey", 8, 0.7);
};
const framedCat = (sheet: Sheet, x: number, y: number, size: number) => {
  sheet.box(x - size, y - size, size * 2, size * 2.1, "sky", { edge: "orange", press: 0.7, width: size * 0.15 });
  cat(sheet, x, y - size * 0.1, size * 0.95, "orange", { stripes: true, body: false });
};
/** On paper of its own, with the part that nobody looks at in red once somebody has. */
const address = (sheet: Sheet, y: number, middle: string, color: Color) => {
  sheet.box(64, y - 62, 552, 92, "white", { edge: "slate", press: 1, width: 7 });
  sheet.write("0xCAFE", 90, y + 12, 74, "navy", { press: 1, loose: 0 }).write(middle, 340, y + 12, 74, color, { align: "center", press: 1, loose: 0 }).write("D0E5", 590 - sheet.widthOf("D0E5", 74), y + 12, 74, "navy", { press: 1, loose: 0 });
};
/** A small child's idea of thousands. */
const notebooks = (sheet: Sheet) => {
  for (const [x, y] of [[110, 230], [340, 214], [570, 230], [220, 400], [460, 400]] as const) {
    sheet.box(x - 62, y - 54, 124, 82, "charcoal", { edge: "black", press: 1, width: 7 }).box(x - 48, y - 42, 96, 58, "ice", { edge: "black", press: 1, width: 4 }).box(x - 76, y + 30, 152, 20, "grey", { edge: "black", press: 1, width: 5 });
    for (const row of [0, 1, 2]) sheet.line([[x - 34, y - 28 + row * 16], [x + 34 - row * 12, y - 28 + row * 16]], "blue", 5, 1, 0.6);
  }
};

const DRAWINGS: Record<FlapId, { flap: (sheet: Sheet) => void; inside: (sheet: Sheet) => void }> = {
  boss: {
    flap: (sheet) => {
      sheet.sides([[230, 190], [450, 190], [450, 470], [230, 470]], "red", { edge: "brown", press: 1, width: 10 }).box(206, 330, 268, 52, "purple", { edge: "brown", press: 1, width: 8 });
      sheet.sides([[286, 236], [276, 158], [312, 196], [340, 146], [368, 196], [404, 158], [394, 236]], "yellow", solid("orange"));
    },
    inside: notebooks,
  },
  maker: {
    flap: (sheet) => {
      sheet.sides([[230, 216], [250, 130], [430, 130], [450, 216]], "charcoal", solid("black")).box(176, 212, 328, 30, "charcoal", solid("black"));
      for (const x of [272, 408]) sheet.ball(x, 304, 52, 46, "white", solid("black", 12));
      sheet.line([[322, 298], [358, 298]], "black", 12, 1).shape([[340, 376], [250, 372], [200, 420], [270, 424], [340, 398], [410, 424], [480, 420], [430, 372]], "brown", solid("cocoa"));
    },
    inside: (sheet) => {
      dashes(sheet, Sheet.ring(290, 330, 120, 120, 0, 28), "grey", { width: 9, long: 24, gap: 18 });
      sheet.write("?", 290, 390, 190, "purple", { align: "center", press: 1 });
      sheet.box(470, 270, 150, 110, "white", { edge: "slate", press: 1, width: 7 }, 0.1).write("BYE", 540, 342, 62, "blue", { align: "center", tilt: 0.1, press: 1 });
    },
  },
  mistake: {
    flap: (sheet) => {
      machine(sheet, 340, 340);
      sheet.write("1+1=3", 340, 326, 56, "red", { align: "center", press: 1, loose: 0 });
    },
    inside: (sheet) => {
      machine(sheet, 200, 270);
      sheet.write("1+1=3", 200, 256, 56, "red", { align: "center", press: 1, loose: 0 });
      for (const [x, y] of [[390, 300], [450, 372], [530, 420], [610, 446], [400, 440], [480, 468], [314, 466]] as const) coin(sheet, x, y, 34);
      duck(sheet, 560, 260, 74, { mood: "worried" });
    },
  },
  double: {
    flap: (sheet) => {
      coin(sheet, 150, 350, 78);
      arrow(sheet, [[256, 350], [330, 320], [392, 346]], "red", 14);
      for (const x of [470, 576]) coin(sheet, x, x === 470 ? 320 : 390, 78);
    },
    inside: (sheet) => {
      coin(sheet, 600, 200, 42);
      arrow(sheet, [[480, 262], [530, 236], [560, 214]], "red", 9);
      sheet.ball(300, 440, 190, 44, "ice", solid("slate", 9)).ball(300, 432, 120, 24, "white", solid("slate", 5));
      cat(sheet, 300, 270, 150, "grey", { mood: "worried", body: false });
    },
  },
  yield: {
    flap: (sheet) => {
      sheet.box(216, 300, 248, 170, "pink", { edge: "red", press: 1, width: 10 }).box(196, 252, 288, 56, "pink", { edge: "red", press: 1, width: 10 }).box(318, 252, 44, 218, "yellow", { edge: "orange", press: 1, width: 6 });
      sheet.shape([[340, 250], [262, 180], [240, 236]], "yellow", solid("orange")).shape([[340, 250], [418, 180], [440, 236]], "yellow", solid("orange"));
    },
    inside: (sheet) => {
      sheet.ball(470, 310, 126, 156, "ice", solid("brown", 20)).line([[470, 466], [470, 512]], "brown", 26, 1);
      duck(sheet, 200, 370, 110, { way: -1, mood: "oh" });
      duck(sheet, 470, 330, 66, { mood: "oh" });
    },
  },
  copy: {
    flap: (sheet) => framedCat(sheet, 340, 338, 130),
    inside: (sheet) => { for (const x of [130, 340, 550]) framedCat(sheet, x, 320, 88); },
  },
  dollar: {
    flap: (sheet) => coin(sheet, 340, 340, 140, "$"),
    inside: (sheet) => {
      jar(sheet, 340, 492, 190);
      sheet.ball(330, 440, 38, 36, "green", solid("navy", 8));
      for (const [dx, dy] of [[-12, -11], [12, -11], [-12, 11], [12, 11]] as const) sheet.dot(330 + dx, 440 + dy, 6);
    },
  },
  electricity: {
    flap: (sheet) => {
      sheet.sides([[230, 270], [450, 270], [430, 420], [250, 420]], "charcoal", solid("black", 10)).line([[340, 420], [330, 470], [400, 500], [520, 480]], "charcoal", 20, 1);
      for (const x of [290, 390]) sheet.box(x - 15, 196, 30, 76, "silver", { edge: "slate", press: 1, width: 7 });
    },
    inside: (sheet) => {
      for (const [x, size, wall, roof] of [[130, 120, "yellow", "red"], [280, 100, "pink", "blue"], [420, 126, "sky", "purple"]] as const) house(sheet, x, 460, size, { wall, roof });
      sheet.box(560, 388, 46, 40, "charcoal", { edge: "black", press: 1, width: 5 }).line([[583, 428], [583, 456], [500, 462]], "charcoal", 7, 1);
      for (const x of [572, 594]) sheet.line([[x, 388], [x, 366]], "slate", 8, 1);
      arrow(sheet, [[640, 260], [620, 310], [594, 346]], "red", 8);
    },
  },
  shop: {
    flap: (sheet) => {
      sheet.box(190, 270, 300, 220, "cream", { edge: "brown", press: 1, width: 10 });
      for (let i = 0; i < 6; i++) sheet.box(176 + i * 55, 206, 55, 72, i % 2 ? "white" : "blue", { edge: "navy", press: 1, width: 5 });
      for (const [x, y] of [[270, 440], [340, 440], [410, 440], [305, 384], [375, 384], [340, 328]] as const) coin(sheet, x, y, 31);
    },
    inside: (sheet) => {
      key(sheet, 260, 330, 270);
      sheet.line([[126, 352], [110, 390], [140, 410]], "brown", 8, 1).box(96, 408, 190, 84, "white", { edge: "red", press: 1, width: 8 }, 0.05);
      sheet.write("SHOP", 191, 472, 62, "red", { align: "center", press: 1, tilt: 0.05 });
    },
  },
  caller: {
    flap: (sheet) => {
      telephone(sheet, 340, 380);
      wobbles(sheet, 520, 330, 44, 1);
      wobbles(sheet, 160, 330, 44, -1);
    },
    inside: (sheet) => {
      cat(sheet, 210, 290, 160, "orange", { body: false, mood: "smug" });
      sheet.box(90, 236, 240, 70, "charcoal", { edge: "black", press: 1, width: 7 });
      for (const x of [160, 262]) sheet.ball(x, 270, 27, 20, "white", solid("black", 6)).dot(x + 6, 272, 9);
      sheet.box(410, 230, 220, 130, "white", { edge: "blue", press: 1, width: 8 }, -0.06).write("I AM THE", 520, 288, 46, "blue", { align: "center", press: 1, tilt: -0.06 }).write("BANK", 522, 338, 52, "blue", { align: "center", press: 1, tilt: -0.06 });
    },
  },
  tea: {
    flap: (sheet) => {
      for (const [x, y, size] of [[180, 330, 62], [360, 390, 70], [560, 326, 62]] as const) {
        duck(sheet, x, y, size, { mood: "worried" });
        for (const dy of [-18, 12, 42]) sheet.line([[x + size * 1.3, y + dy], [x + size * 1.3 + 40, y + dy]], "grey", 7, 0.8);
        drops(sheet, [[x - size * 0.2, y - size * 1.3], [x + size * 0.3, y - size * 1.2]], 10);
      }
    },
    inside: (sheet) => {
      cup(sheet, 420, 390);
      duck(sheet, 180, 400, 92, { mood: "pleased", way: -1 });
    },
  },
  twins: {
    flap: (sheet) => { for (const y of [310, 436]) address(sheet, y, "...", "navy"); },
    inside: (sheet) => { for (const [y, middle] of [[270, "77"], [410, "11"]] as const) address(sheet, y, middle, "red"); },
  },
};

function page(rows: readonly string[], seed: string, paper: string, color: Color, draw: (sheet: Sheet) => void): Sheet {
  const sheet = new Sheet({ ...PAGE, scale: 1.4, seed, paper });
  const widest = Math.max(...rows.map((row) => sheet.widthOf(row, 100)));
  const size = Math.min(rows.length > 1 ? 74 : 96, (6000 / widest) * 10);
  const middle = (rows.length > 1 ? BELOW.twoRows : BELOW.oneRow) / 2 + 12;
  for (const [i, row] of rows.entries()) for (const aside of [-1, 1]) sheet.write(row, PAGE.width / 2 + aside, middle + (i - (rows.length - 1) / 2) * size * 0.98 + size * 0.34, size, color, { align: "center", press: 1, loose: 0.3 });
  draw(sheet);
  return sheet;
}
/** What it asks, with a tab to lift it by, and the answer. */
export function drawFlap(id: FlapId): Record<"flap" | "inside", HTMLCanvasElement> {
  const { asks, answers } = FLAPS[id];
  const { flap, inside } = DRAWINGS[id];
  return { flap: page(asks, `${id} asks`, PAPERS.flap, "navy", flap).canvas(), inside: page(answers, `${id} answers`, PAPERS.inside, "red", inside).canvas() };
}
