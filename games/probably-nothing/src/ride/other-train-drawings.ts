import { arrow, cat, cloud, cornerSun, drops, duck, face, ground, person, wobbles } from "../collapse/drawn-things.ts";
import type { Color, Point, Sheet } from "../collapse/wax.ts";
import type { LoadId } from "./other-train-loads.ts";

/** On paper of `PICTURE.width` by `PICTURE.height`: 680 by 510. */
export const LOAD_DRAWINGS: Record<LoadId, (sheet: Sheet) => void> = {
  sushi: (sheet) => {
    // From one shelf to the other, with four to carry it.
    for (const [x, word] of [[18, "old"], [520, "new"]] as const) {
      sheet.box(x, 150, 142, 22, "tan", { edge: "brown", press: 0.8 }).box(x, 320, 142, 22, "tan", { edge: "brown", press: 0.8 });
      sheet.line([[x + 6, 90], [x + 6, 478]], "brown", 11).line([[x + 136, 90], [x + 136, 478]], "brown", 11);
      sheet.write(word, x + 72, 78, 48, word === "new" ? "red" : "pencil", { align: "center" });
    }
    ground(sheet, 474, "green");
    const piece = (x: number, y: number, size: number, top: Color, mood: "worried" | "oh" | "asleep") => {
      sheet.box(x - size, y - size * 0.45, size * 2, size * 1.05, "white", { press: 1, edge: "black", width: 7 });
      sheet.shape([[x - size * 1.16, y - size * 0.42], [x - size * 0.8, y - size], [x, y - size * 1.12], [x + size * 0.86, y - size * 0.98], [x + size * 1.18, y - size * 0.4]], top, { isLoose: false, press: 0.9, edge: top === "yellow" ? "orange" : "red" });
      face(sheet, x, y - size * 0.02, size * 0.78, mood, { cheeks: true });
    };
    for (const [i, x] of [204, 293, 387, 476].entries()) {
      sheet.line([[x - 24, 396], [x - 28, 326]], "black", 6).line([[x + 24, 396], [x + 28, 326]], "black", 6);
      piece(x, 414, 36, (["orange", "yellow", "red", "pink"] as const)[i]!, i % 2 ? "oh" : "worried");
      sheet.line([[x - 14, 446], [x - 18, 470]], "black", 6).line([[x + 14, 446], [x + 18, 470]], "black", 6);
    }
    sheet.box(176, 312, 328, 18, "blue", { press: 0.9 });
    piece(330, 262, 74, "orange", "asleep");
    for (const x of [292, 330, 368]) sheet.line([[x, 184], [x + 10, 224]], "white", 9, 1);
    sheet.sides([[414, 206], [464, 172], [470, 220]], "red", { press: 0.9 });
    // Tucked in.
    sheet.sides([[250, 290], [412, 286], [422, 340], [240, 346]], "white", { press: 1, edge: "red", width: 8 });
    for (const x of [276, 312, 348, 384]) sheet.line([[x, 290], [x - 3, 340]], "red", 8);
    sheet.line([[248, 314], [416, 310]], "red", 8);
    sheet.write("z", 420, 146, 40, "blue").write("z", 446, 112, 54, "blue").write("Z", 480, 72, 70, "blue");
    sheet.write("shh", 196, 152, 48, "pencil", { tilt: -0.1 });
    drops(sheet, [[170, 370], [508, 366], [246, 372]], 8);
  },

  judge: (sheet) => {
    // The chair is much too big for whoever sits on it.
    sheet.sides([[52, 60], [280, 48], [292, 420], [48, 424]], "red", { press: 0.85, width: 10 });
    for (const x of [54, 278]) sheet.ball(x, 46, 20, 20, "yellow", { edge: "orange" });
    cat(sheet, 166, 218, 150, "grey", { mood: "smug", tail: 1 });
    for (const side of [-1, 1]) for (const [i, y] of [168, 210, 250].entries()) sheet.ball(166 + side * (88 + i * 5), y, 25, 21, "white", { isLoose: false, press: 1, edge: "pencil", width: 7 });
    sheet.shape([[118, 146], [130, 108], [166, 94], [202, 106], [216, 144], [166, 134]], "white", { isLoose: false, press: 1, edge: "pencil", width: 7 });
    for (const side of [-1, 1]) sheet.ball(166 + side * 38, 196, 19, 19, "white", { isLoose: false, press: 1, width: 6 }).dot(170 + side * 36, 199, 14);
    // The nose, on its string.
    sheet.line([[90, 216], [140, 236]], "brown", 5).line([[244, 214], [192, 236]], "brown", 5);
    sheet.ball(166, 240, 40, 30, "tan", { isLoose: false, edge: "brown", press: 0.95 }).ball(166, 224, 17, 12, "black", { press: 1 });
    sheet.shape([[156, 264], [182, 264], [178, 298], [162, 298]], "pink", { edge: "red", press: 0.95, width: 6 });
    sheet.line([[282, 300], [330, 250]], "brown", 11).box(302, 208, 62, 34, "brown", { press: 0.9 }, -0.7);
    // What it is all about.
    sheet.box(400, 22, 172, 176, "white", { press: 1, edge: "blue", width: 13 }, 0.04);
    sheet.ball(486, 128, 46, 40, "brown", { isLoose: false, press: 0.8 });
    for (const side of [-1, 1]) sheet.shape([[486 + side * 18, 96], [486 + side * 28, 42], [486 + side * 46, 58], [486 + side * 42, 108]], "brown", { isLoose: false, press: 0.8 });
    sheet.write("?", 588, 112, 84, "red");
    // Everybody is sure.
    sheet.box(318, 440, 354, 40, "tan", { edge: "brown", press: 0.8 });
    for (const [i, word] of ["dog", "cat", "duck"].entries()) {
      const x = 384 + i * 116;
      duck(sheet, x, 400, 42, { mood: i === 2 ? "pleased" : "worried" });
      sheet.line([[x + 26, 392], [x + 26, 312]], "brown", 6).box(x - 20, 262, 94, 52, "white", { press: 1, width: 6 }, i % 2 ? 0.07 : -0.06);
      sheet.write(word, x + 27, 302, 42, (["blue", "red", "green"] as const)[i]!, { align: "center" });
    }
    sheet.write("miaow. I mean woof.", 24, 488, 38, "blue");
  },

  passenger: (sheet) => {
    // The window of a very good carriage.
    sheet.box(392, 34, 256, 156, "ice", { edge: "brown", width: 13 });
    cloud(sheet, 470, 104, 42, "white");
    sheet.ball(590, 214, 104, 82, "green", { press: 0.6, edge: "green" });
    sheet.fill([[4, 440], [676, 434], [676, 508], [4, 508]], "green", { press: 0.5, lean: 0.06 });
    sheet.shape([[60, 130], [96, 78], [230, 70], [272, 118], [286, 268], [70, 282]], "red", { isLoose: false, press: 0.9, width: 10 });
    sheet.shape([[40, 262], [326, 256], [336, 420], [36, 426]], "red", { press: 0.95, width: 10, isLoose: false });
    for (const [x, y] of [[126, 128], [206, 124]] as const) sheet.dot(x, y, 11, "yellow");
    sheet.ball(306, 196, 58, 54, "yellow", { isLoose: false, edge: "orange" });
    duck(sheet, 226, 268, 124, { mood: "asleep", way: -1 });
    sheet.shape([[18, 268], [58, 246], [84, 272], [82, 424], [22, 428]], "red", { isLoose: false, press: 0.9, width: 10 });
    // Feet up.
    sheet.line([[300, 334], [386, 346]], "orange", 13).line([[290, 356], [382, 372]], "orange", 13);
    for (const y of [346, 374]) sheet.line([[384, y], [410, y - 30]], "orange", 9).line([[384, y], [418, y - 12]], "orange", 9);
    sheet.shape([[360, 390], [470, 384], [482, 426], [354, 430]], "green", { isLoose: false, press: 0.9 });
    sheet.box(396, 206, 152, 78, "yellow", { edge: "orange", press: 0.75, width: 9 }, -0.08);
    sheet.write("PAID", 474, 262, 60, "red", { align: "center", tilt: -0.08 });
    // Whoever did the paying.
    person(sheet, 592, 482, 190, { top: "blue", hair: "black", mood: "worried", arms: [[-0.26, -0.08], [0.26, -0.08]] });
    for (const x of [548, 636]) sheet.shape([[x - 14, 398], [x + 14, 398], [x + 9, 428], [x - 9, 428]], "white", { press: 1, width: 5 });
    sheet.write("more tea?", 24, 54, 46, "blue", { tilt: -0.05 });
  },

  pieces: (sheet) => {
    cornerSun(sheet, 676, 2, 70);
    ground(sheet, 440);
    // Not one of the cuts is straight.
    const colors: Color[] = ["yellow", "peach", "lime", "peach", "yellow", "pink"];
    for (let row = 0; row < 2; row++) for (let column = 0; column < 3; column++) sheet.box(66 + column * 94 + (row ? 3 : -2), 200 + row * 96, 84, 86, colors[row * 3 + column]!, { press: 0.72, width: 7 }, (column - 1) * 0.03);
    sheet.sides([[56, 194], [142, 192], [146, 110]], "red", { press: 0.85 }).sides([[158, 192], [240, 190], [238, 106], [198, 62], [156, 106]], "red", { press: 0.85 }).sides([[254, 190], [346, 192], [252, 108]], "red", { press: 0.85 });
    face(sheet, 200, 148, 48, "oh");
    for (const x of [86, 274]) sheet.box(x, 220, 44, 42, "sky", { width: 6 }).line([[x + 22, 220], [x + 22, 262]], "black", 5);
    sheet.box(184, 312, 40, 68, "blue", { width: 6 }).dot(214, 350, 8, "yellow");
    sheet.line([[50, 292], [200, 284], [352, 292]], "red", 13, 1);
    sheet.write("rubber band", 14, 40, 36, "red").line([[92, 50], [70, 140], [52, 276]], "red", 4);
    // His.
    sheet.box(368, 354, 80, 80, "yellow", { press: 0.9, edge: "orange", width: 9 });
    const [x, y] = [408, 300];
    for (const side of [-1, 1]) sheet.ball(x + side * 29, y - 28, 20, 21, "pink", { edge: "pencil", press: 0.8 });
    sheet.ball(x, y + 28, 24, 28, "grey", { edge: "pencil", press: 0.8 }).ball(x, y, 34, 29, "grey", { isLoose: false, edge: "pencil", press: 0.9 });
    face(sheet, x, y - 4, 32, "smug");
    sheet.dot(x, y + 7, 8, "pink").line([[438, 332], [456, 232]], "brown", 7).sides([[456, 230], [520, 244], [452, 266]], "green", { press: 0.9 });
    sheet.write("MINE", 408, 412, 40, "red", { align: "center" });
    sheet.box(470, 444, 72, 18, "brown", { press: 0.9 });
    for (const [i, top] of (["blue", "red", "green"] as const).entries()) person(sheet, 526 + i * 54, 482 - i * 6, 132 - i * 12, { top, mood: i ? "pleased" : "oh", arms: [[-0.2, -0.2], [0.18, -0.2]] });
    sheet.write("wipe your feet!!", 452, 206, 38, "blue", { tilt: -0.05 });
  },

  tortoise: (sheet) => {
    ground(sheet, 424, "tan", null);
    // The end, which has been ready for some time.
    for (const x of [40, 236]) sheet.line([[x, 426], [x + 2, 46]], "brown", 12);
    sheet.box(34, 26, 214, 66, "white", { press: 1, edge: "red", width: 9 }, -0.02);
    sheet.write("THE END", 142, 76, 54, "red", { align: "center", tilt: -0.02 });
    // The tortoise leans back. It has not done this before.
    sheet.shape([[286, 330], [300, 220], [376, 156], [478, 164], [548, 238], [560, 338]], "green", { isLoose: false, press: 0.9, width: 11 });
    for (const [x, y, size] of [[372, 230, 30], [452, 218, 32], [410, 288, 32], [500, 290, 27], [328, 298, 25]] as const) sheet.ball(x, y, size, size * 0.85, "lime", { edge: "green", press: 0.85, width: 6 });
    sheet.box(278, 326, 292, 28, "yellow", { edge: "orange", press: 0.85 }, 0.02);
    sheet.line([[298, 318], [262, 262]], "lime", 46, 0.95);
    sheet.ball(240, 226, 66, 56, "lime", { isLoose: false, edge: "green", press: 0.95, width: 9 });
    face(sheet, 226, 226, 52, "oh", { cheeks: true });
    sheet.sides([[210, 172], [262, 100], [286, 184]], "pink", { press: 0.95, edge: "red" }).ball(262, 96, 13, 13, "yellow", { edge: "orange" });
    for (const x of [330, 508]) {
      sheet.line([[x, 350], [x - 8, 380]], "lime", 36, 0.95).box(x - 48, 376, 86, 26, "red", { press: 0.95, width: 7 });
      for (const dx of [-30, 20]) sheet.ball(x + dx, 414, 15, 15, "yellow", { width: 7 }).dot(x + dx, 414, 6);
    }
    for (const y of [240, 290, 340]) sheet.line([[588, y], [652, y - 6]], "blue", 7);
    // The cake was still good.
    sheet.sides([[390, 154], [398, 100], [470, 92], [476, 156]], "tan", { edge: "brown", press: 0.8 }).line([[394, 128], [474, 122]], "red", 9).line([[394, 100], [472, 92]], "white", 16, 1).ball(434, 78, 14, 14, "red");
    sheet.line([[476, 118], [530, 78]], "pencil", 3).line([[470, 96], [540, 98]], "pencil", 3).line([[498, 100], [506, 88], [516, 98]], "pencil", 3);
    sheet.write("still good", 536, 84, 36, "blue");
    // Everybody waited up.
    for (const [x, color] of [[86, "orange"], [164, "purple"]] as const) cat(sheet, x, 432, 62, color, { mood: "asleep", tail: -1 });
    sheet.write("z", 108, 374, 32, "blue").write("z", 186, 372, 34, "blue").write("z", 206, 350, 44, "blue");
    sheet.box(576, 414, 86, 66, "white", { press: 1, edge: "blue", width: 7 }, 0.05).write("70", 619, 464, 52, "blue", { align: "center" });
  },

  plane: (sheet) => {
    cloud(sheet, 62, 196, 44);
    cloud(sheet, 610, 230, 44);
    ground(sheet, 462);
    sheet.line([[6, 440], [674, 436]], "brown", 11);
    // On a wagon.
    sheet.box(120, 370, 420, 34, "green", { press: 0.9 });
    for (const x of [190, 470]) sheet.ball(x, 412, 27, 27, "yellow", { width: 9 }).dot(x, 412, 9);
    sheet.sides([[54, 304], [560, 196], [470, 268]], "white", { press: 1, edge: "pencil", width: 10 });
    sheet.sides([[54, 304], [470, 268], [440, 366]], "sky", { edge: "blue", press: 0.8, width: 10 });
    sheet.sides([[54, 304], [440, 366], [612, 330], [470, 268]], "blue", { edge: "blue", press: 0.6, width: 10 });
    const pilot = (x: number, y: number, color: Color, look: number) => {
      sheet.ball(x, y, 47, 45, "peach", { isLoose: false, edge: "brown", press: 0.75, width: 8 });
      sheet.shape([[x - 50, y - 8], [x - 44, y - 44], [x, y - 60], [x + 44, y - 44], [x + 50, y - 8]], color, { isLoose: false, press: 0.9 });
      for (const side of [-1, 1]) sheet.ball(x + side * 20, y - 24, 17, 15, "ice", { edge: "orange", press: 1, width: 7 });
      face(sheet, x, y + 8, 32, "worried", { look });
    };
    pilot(236, 190, "brown", 1);
    pilot(400, 168, "green", -1);
    // The map, from both ends.
    sheet.sides([[252, 236], [392, 212], [406, 294], [262, 316]], "yellow", { press: 0.6, edge: "brown", width: 8 });
    sheet.line([[288, 246], [300, 304]], "brown", 4).line([[338, 236], [350, 298]], "brown", 4).line([[270, 290], [306, 262], [340, 278], [366, 244]], "red", 7);
    sheet.write("x", 370, 246, 44, "red");
    sheet.line([[228, 232], [254, 262]], "black", 9).line([[410, 208], [398, 240]], "black", 9);
    sheet.write("upside down!", 60, 96, 38, "red", { tilt: -0.06 }).line([[170, 106], [196, 140]], "red", 5);
    sheet.write("no, YOU are", 442, 74, 40, "green", { tilt: 0.04 }).line([[480, 84], [446, 116]], "green", 5);
    duck(sheet, 590, 134, 34, { mood: "oh" });
    for (const y of [122, 142]) sheet.line([[636, y], [668, y - 4]], "blue", 5);
  },

  owl: (sheet) => {
    // Late.
    sheet.box(480, 26, 170, 140, "blue", { press: 0.9, edge: "brown", width: 12 }).shape([[540, 56], [584, 62], [596, 104], [560, 134], [578, 98]], "yellow", { edge: "orange", press: 1 });
    for (const [x, y] of [[508, 62], [620, 130], [622, 58]] as const) sheet.dot(x, y, 9, "yellow");
    // Both of them, on their first day.
    sheet.box(28, 28, 176, 142, "white", { press: 1, edge: "orange", width: 13 }, -0.03);
    sheet.box(52, 76, 58, 60, "grey", { press: 0.8, edge: "pencil" });
    face(sheet, 81, 98, 28, "proud");
    sheet.ball(152, 92, 29, 25, "white", { press: 1 }).ball(140, 82, 11, 10, "black", { press: 1 }).ball(152, 110, 21, 12, "pink", { edge: "red", press: 0.9 });
    face(sheet, 152, 84, 26, "pleased");
    sheet.box(172, 122, 26, 26, "red", { width: 5 });
    // The bed, and nobody asleep in it.
    sheet.line([[56, 250], [56, 486]], "brown", 18).line([[610, 316], [610, 486]], "brown", 18);
    const wide: Point[] = [[214, 372], [222, 226], [282, 158], [390, 154], [452, 222], [460, 372]];
    sheet.shape(wide, "brown", { isLoose: false, press: 0.9, width: 11, edge: "black" });
    for (const [dx, tilt] of [[-86, -14], [86, 14]] as const) sheet.sides([[338 + dx - 24, 188], [338 + dx + tilt * 2, 116], [338 + dx + 26, 180]], "brown", { press: 0.95 });
    for (const x of [284, 392]) sheet.ball(x, 232, 50, 50, "white", { isLoose: false, press: 1, width: 10 }).ball(x, 234, 29, 30, "orange", { isLoose: false, press: 1, width: 6 }).dot(x, 235, 31).dot(x - 6, 226, 8, "white");
    sheet.sides([[322, 266], [354, 266], [338, 300]], "orange", { edge: "red", press: 1 });
    for (let row = 0; row < 2; row++) for (let i = 0; i < 4; i++) sheet.line([[264 + i * 44, 318 + row * 26], [280 + i * 44, 332 + row * 26], [296 + i * 44, 318 + row * 26]], "tan", 6, 1);
    sheet.shape([[62, 372], [330, 350], [604, 368], [606, 470], [60, 474]], "pink", { isLoose: false, press: 0.85, width: 10, edge: "red" });
    for (const [i, color] of (["yellow", "sky", "lime", "yellow", "white"] as const).entries()) sheet.box(92 + i * 104, 388, 66, 56, color, { press: 0.85, width: 5, edge: "red" }, i % 2 ? 0.04 : -0.05);
    sheet.line([[540, 366], [540, 292]], "brown", 8).sides([[506, 294], [574, 294], [560, 236], [520, 236]], "yellow", { edge: "orange", press: 1 });
    sheet.write("4 o'clock", 494, 214, 42, "black");
  },

  curtain: (sheet) => {
    ground(sheet, 444, "tan", null);
    // The stick.
    sheet.box(42, 40, 74, 408, "yellow", { edge: "orange", press: 0.85, width: 9 });
    for (let i = 0; i < 9; i++) sheet.line([[44, 78 + i * 42], [i % 2 ? 74 : 92, 77 + i * 42]], "black", 6);
    sheet.line([[116, 120], [196, 120]], "red", 13, 1).sides([[194, 96], [234, 120], [194, 146]], "red", { press: 1 });
    // Whoever it is.
    sheet.line([[160, 58], [500, 50]], "brown", 12);
    const folds = [178, 230, 282, 334, 386, 438, 490];
    for (const [i, x] of folds.slice(0, -1).entries()) sheet.sides([[x, 64], [folds[i + 1]!, 62], [folds[i + 1]! + (i > 1 ? 6 : 0), 394 + (i % 2) * 8], [x + (i > 2 ? 5 : -4), 396 + ((i + 1) % 2) * 8]], i % 2 ? "white" : "blue", { press: i % 2 ? 1 : 0.8, width: 6, edge: "black" });
    for (const x of folds) sheet.ball(x, 54, 9, 11, "yellow", { edge: "orange", width: 5 });
    for (const [x, side] of [[284, -1], [390, 1]] as const) {
      sheet.line([[x, 396], [x, 430]], side < 0 ? "lime" : "pink", 23, 0.95);
      sheet.shape([[x - side * 26, 424], [x + side * 24, 414], [x + side * 92, 424], [x + side * 108, 460], [x + side * 60, 474], [x - side * 28, 470]], "red", { isLoose: false, press: 1, width: 10 });
      sheet.line([[x + side * 12, 424], [x + side * 34, 446]], "white", 7, 1).line([[x + side * 32, 420], [x + side * 14, 448]], "white", 7, 1);
    }
    sheet.write("hee hee", 262, 230, 58, "black", { tilt: -0.08 });
    sheet.line([[506, 52], [512, 14]], "brown", 7).sides([[512, 12], [604, 24], [596, 74], [510, 62]], "green", { press: 1 }).line([[536, 42], [550, 56], [580, 28]], "white", 9, 1);
    // They would like to know.
    person(sheet, 578, 484, 190, { top: "orange", mood: "oh", arms: [[-0.34, 0.02], [0.24, 0.16]] });
    duck(sheet, 142, 466, 34, { way: -1, mood: "oh" });
    arrow(sheet, [[634, 246], [594, 222], [528, 236]], "pencil");
    sheet.write("who?", 584, 218, 48, "blue");
    wobbles(sheet, 508, 330, 34, 1);
  },
};
