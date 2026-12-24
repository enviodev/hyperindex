import type { CardId } from "./cards.ts";
import { arrow, bobbleHat, cat, cloud, cornerSun, dashes, drops, duck, face, ground, hamster, house, person, round, wobbles } from "./drawn-things.ts";
import { Sheet, type Color, type Point } from "./wax.ts";

/** Every picture is this big, in the units of its sheet. */
export const PICTURE = { width: 680, height: 510 };

type Draw = (sheet: Sheet) => void;

const yam = (sheet: Sheet, x: number, y: number, size: number, color: Color, turn: number, hasFace = false): void => {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  sheet.shape(([[-1, 0.05], [-0.62, -0.42], [0, -0.5], [0.6, -0.34], [1.06, 0.02], [0.55, 0.4], [-0.1, 0.52], [-0.66, 0.4]] as const).map(([dx, dy]) => [x + (dx * c - dy * s) * size, y + (dx * s + dy * c) * size] as const), color, { edge: round(color), press: 0.8, width: 6, lean: turn - 0.7 });
  if (hasFace) face(sheet, x, y - size * 0.08, size * 0.5, "pleased");
  else for (const dx of [-0.35, 0.3]) sheet.line([[x + (dx * c - 0.1 * s) * size, y + (dx * s + 0.1 * c) * size], [x + ((dx + 0.2) * c - 0.1 * s) * size, y + ((dx + 0.2) * s + 0.1 * c) * size]], "brown", 4);
};

const DRAWINGS: Record<CardId, Draw> = {
  /** Everything there is, in a pile, on one small tin with a worried face. */
  tin: (sheet) => {
    cornerSun(sheet, 676, 2, 78, "oh");
    cloud(sheet, 84, 92, 56);
    ground(sheet, 462);
    // The tin, holding it all up.
    sheet.sides([[272, 396], [384, 394], [380, 470], [276, 471]], "red", { edge: "brown", press: 0.95, width: 9 });
    sheet.ball(328, 395, 60, 13, "red", { edge: "brown", press: 0.95, width: 8 });
    face(sheet, 312, 422, 32, "worried");
    // Whose it is.
    sheet.line([[362, 402], [390, 424]], "brown", 4).sides([[392, 412], [506, 404], [510, 454], [396, 460]], "white", { press: 1, width: 6 });
    sheet.write("owner:", 402, 430, 25, "black", { tilt: -0.06 }).write("nobody", 418, 452, 27, "red", { tilt: -0.06 });
    sheet.line([[272, 440], [236, 420], [244, 384]], "black", 8).line([[384, 414], [420, 396], [418, 366]], "black", 8);
    drops(sheet, [[240, 412], [226, 440], [212, 414]]);
    // The plank, and what stands on it. It leans more the higher it gets.
    sheet.sides([[96, 372], [560, 338], [562, 358], [98, 392]], "tan", { edge: "brown", width: 8 });
    // The train.
    sheet.within(214, 292, 1, () => {
      sheet.box(-96, -44, 132, 66, "red", { press: 0.85 }, -0.07).box(-100, -104, 62, 62, "blue", { press: 0.8 }, -0.07).box(-86, -90, 32, 28, "ice", { width: 5 }, -0.07);
      sheet.box(6, -84, 22, 38, "black", { press: 0.9 }, -0.07);
      face(sheet, -6, -22, 34, "worried");
      for (const [x, y] of [[-72, 40], [-14, 36], [34, 30]] as const) sheet.ball(x, y, 24, 24, "yellow", { width: 8 }).dot(x, y, 9);
      for (const [x, y, size] of [[18, -108, 12], [2, -134, 17], [24, -166, 23]] as const) sheet.ball(x, y, size, size * 0.85, "grey", { edge: "grey", press: 0.4, width: 5 });
    });
    house(sheet, 420, 340, 116, { mood: "oh", tilt: 0.09 });
    // Three cats, on the chimney pot of all this.
    cat(sheet, 398, 158, 52, "orange", { stripes: true, tail: -1 });
    cat(sheet, 458, 172, 48, "grey", { mood: "asleep" });
    cat(sheet, 430, 76, 46, "purple", { mood: "oh" });
    duck(sheet, 530, 318, 30, { mood: "worried" });
    wobbles(sheet, 566, 186, 46, 1);
    wobbles(sheet, 330, 160, 42, -1);
    // Whoever did it.
    sheet.line([[2, 486], [90, 470], [180, 450], [262, 446]], "peach", 25, 0.95).line([[2, 473], [90, 456], [180, 436], [258, 434]], "black", 6).line([[2, 499], [90, 484], [180, 464], [256, 460]], "black", 6);
    for (const y of [434, 444, 455]) sheet.line([[246, y + 2], [276, y - 1]], "peach", 11, 0.95).line([[248, y + 7], [278, y + 4]], "black", 4);
    sheet.write("just looking", 22, 430, 34, "blue", { tilt: -0.12 });
  },

  /** A duck that is half gone, and what did it. */
  rubber: (sheet) => {
    ground(sheet, 440);
    cornerSun(sheet, 4, 2, 82, "oh");
    house(sheet, 584, 446, 122, { wall: "pink", roof: "red", mood: "worried" });
    for (const x of [470, 505]) sheet.line([[x, 442], [x, 398]], "green", 7).ball(x, 388, 13, 13, x > 500 ? "purple" : "red", { width: 5 });
    duck(sheet, 284, 318, 160, { mood: "worried" });
    for (const x of [236, 310]) sheet.line([[x, 424], [x + 3, 458], [x - 22, 464]], "orange", 10);
    // Out it all goes: the back of the duck, a house and most of a flower.
    sheet.rub([[318, 112], [420, 96], [500, 150], [540, 300], [520, 452], [400, 470], [312, 440], [290, 380], [330, 300], [296, 220]], { hard: 0.84 });
    sheet.rub([[536, 262], [600, 250], [602, 352], [566, 452], [520, 450]], { hard: 0.9, lean: 0.9 });
    // It went right through.
    const hole: Point[] = [[404, 214], [430, 192], [452, 202], [476, 190], [500, 222], [490, 250], [508, 272], [478, 304], [452, 292], [424, 310], [402, 284], [412, 252], [392, 236]];
    sheet.flat(hole.map(([x, y]) => [450 + (x - 450) * 1.14, 250 + (y - 250) * 1.14]), "#fffdf4").flat(hole, "#4a3423").flat(hole.map(([x, y]) => [452 + (x - 450) * 0.9, 256 + (y - 250) * 0.88]), "#7d5a3a");
    for (const y of [222, 246, 274]) sheet.flat([[414, y], [482, y + 2], [482, y + 4], [414, y + 3]], "#5d4129", 0.8);
        arrow(sheet, [[196, 118], [280, 82], [366, 120], [402, 188]], "red");
    sheet.write("oops", 104, 132, 54, "red", { tilt: -0.08 });
    // The rubber, very pleased with itself, and its crumbs.
    sheet.within(560, 150, 1, () => {
      sheet.sides([[-76, -44], [40, -72], [74, 24], [-44, 56]], "pink", { press: 0.95, width: 9, lean: -0.25 }).sides([[40, -72], [86, -80], [112, 8], [74, 24]], "blue", { press: 0.9, width: 8 });
      face(sheet, -6, -14, 46, "smug");
      for (const y of [-34, 6, 44]) sheet.line([[-128 - y * 0.1, y + 10], [-92, y]], "black", 5);
    });
    for (let i = 0; i < 22; i++) {
      const [x, y] = [330 + sheet.random.next() * 200, 330 + sheet.random.next() * 130];
      sheet.line([[x, y], [x + 8, y + 5]], i % 3 ? "pink" : "grey", 6, 0.95, 2);
    }
    // Where it is going to be missed.
    for (const [x, y] of [[330, 206], [352, 330]] as const) sheet.write("?", x, y, 50, "pencil");
  },

  /** Somebody small under a box of cats, and the cats don't mind. */
  cats: (sheet) => {
    ground(sheet, 476);
    const colors: Color[] = ["orange", "grey", "purple", "tan", "pink", "sky", "white", "lime"];
    // First the ones who are in at the back, then the box, which can be seen through.
    sheet.sides([[62, 82], [622, 58], [630, 346], [74, 356]], "tan", { press: 0.42, width: 12, lean: 0.12, edge: "brown" });
    sheet.sides([[62, 82], [20, 26], [120, 40], [176, 78]], "tan", { press: 0.6, edge: "brown", width: 10 }).sides([[622, 58], [668, 12], [560, 20], [506, 64]], "tan", { press: 0.6, edge: "brown", width: 10 });
    let i = 0;
    for (const [row, count] of [[0, 6], [1, 7], [2, 6]] as const) {
      for (let k = 0; k < count; k++, i++) {
        const x = 116 + (k + (row % 2 ? 0 : 0.5)) * 76 + (sheet.random.next() - 0.5) * 10;
        cat(sheet, x, 116 + row * 84 + (sheet.random.next() - 0.5) * 10, 66 + sheet.random.next() * 10, colors[(i * 5 + row) % colors.length]!, { body: false, stripes: i % 4 === 0, mood: i % 7 === 3 ? "asleep" : i === 9 ? "smug" : "pleased" });
      }
    }
    // One fell half out, and is staying there.
    cat(sheet, 330, 34, 54, "orange", { body: false, stripes: true, mood: "asleep" });
    sheet.line([[620, 220], [662, 214], [664, 170], [646, 158]], "grey", 13, 0.9).line([[74, 300], [30, 306], [22, 266]], "purple", 13, 0.9);
    // Whoever has to carry it.
    person(sheet, 344, 484, 116, { mood: "worried", top: "blue", legs: 0.07, arms: [[-0.62, -0.42], [0.62, -0.42]] });
    drops(sheet, [[290, 408], [276, 432], [402, 402], [414, 428]], 8);
    wobbles(sheet, 420, 460, 24, 1);
    wobbles(sheet, 272, 466, 24, -1);
    sheet.write("one more?", 34, 412, 46, "red", { tilt: -0.03 });
    // There is always one more.
    cat(sheet, 556, 408, 46, "yellow", { tail: 1 });
    sheet.write("me", 616, 416, 36, "blue");
  },

  /** A hill of yams, and on top of it, with guards, lunch. */
  yams: (sheet) => {
    cloud(sheet, 604, 96, 46);
    // Rays first, as for a king.
    for (let i = 0; i < 13; i++) {
      const angle = Math.PI * (1 + i / 12);
      sheet.line([[340 + Math.cos(angle) * 96, 132 + Math.sin(angle) * 84], [340 + Math.cos(angle) * (i % 2 ? 128 : 146), 132 + Math.sin(angle) * (i % 2 ? 112 : 128)]], i % 2 ? "yellow" : "orange", 10, 0.9);
    }
    const colors: Color[] = ["purple", "orange", "lilac", "brown", "orange", "purple"];
    for (let row = 0; row < 6; row++) {
      const count = 3 + row * 2;
      for (let k = 0; k < count; k++) yam(sheet, 340 + (k - (count - 1) / 2) * 62 + (sheet.random.next() - 0.5) * 14, 236 + row * 46 + Math.abs(k - (count - 1) / 2) * 5, 38 + sheet.random.next() * 8, colors[(k * 5 + row * 3) % 6]!, (sheet.random.next() - 0.5) * 1.1, (k * 3 + row) % 7 === 0);
    }
    // A cushion, and a sandwich that knows.
    sheet.shape([[262, 192], [340, 180], [418, 192], [430, 214], [340, 222], [250, 214]], "red", { press: 0.95 });
    for (const x of [248, 432]) sheet.ball(x, 206, 9, 9, "yellow", { width: 5 });
    sheet.sides([[274, 176], [406, 172], [400, 186], [280, 190]], "tan", { press: 0.7 });
    sheet.line([[266, 172], [290, 180], [314, 168], [338, 180], [362, 168], [386, 179], [414, 168]], "green", 13, 0.95).line([[272, 160], [406, 157]], "red", 11, 0.95).line([[270, 149], [350, 147], [372, 164], [392, 146], [410, 146]], "yellow", 11, 0.95);
    sheet.shape([[270, 142], [276, 106], [312, 90], [370, 88], [404, 104], [410, 138]], "tan", { press: 0.75 });
    face(sheet, 340, 112, 44, "smug");
    // Guards. They have hats.
    for (const side of [-1, 1]) {
      const x = 340 + side * 152;
      person(sheet, x, 270, 104, { top: "red", mood: "worried", hair: "black", arms: side < 0 ? [[-0.24, -0.02], [0.28, -0.2]] : [[-0.28, -0.2], [0.24, -0.02]] });
      sheet.shape([[x - 24, 176], [x - 22, 132], [x, 122], [x + 22, 132], [x + 24, 176]], "black", { press: 0.95 });
      sheet.line([[x - side * 32, 270], [x - side * 30, 128]], "brown", 8).sides([[x - side * 30 - 9, 130], [x - side * 30, 104], [x - side * 30 + 9, 130]], "grey", { width: 5 });
    }
    // The queue has the wrong amount.
    person(sheet, 46, 500, 128, { top: "green", arms: [[-0.2, -0.36], [0.42, -0.3]], mood: "oh" });
    yam(sheet, 106, 404, 22, "purple", 0.3);
    sheet.box(530, 252, 142, 84, "white", { press: 1, edge: "red", width: 7 }, 0.05);
    sheet.write("1,000,001", 602, 290, 34, "red", { align: "center", tilt: 0.05 }).write(".09551616", 600, 322, 27, "red", { align: "center", tilt: 0.05 });
    sheet.line([[536, 292], [440, 196], [414, 166]], "red", 4);
  },

  /** The whole class got the same answer, and one didn't. */
  twins: (sheet) => {
    ground(sheet, 470, "tan", null);
    // Three rows, like the photograph on the wall at school.
    for (const [row, y] of [104, 232, 360].entries()) {
      sheet.sides([[20, y + 62], [480, y + 56], [482, y + 74], [22, y + 80]], "brown", { press: 0.8, width: 6 });
      for (let k = 0; k < 3; k++) {
        const x = 92 + k * 148;
        hamster(sheet, x, y + 12, 50, "tan");
        bobbleHat(sheet, x, y - 24, 34, "red", "yellow");
        sheet.box(x + 24, y - 70, 74, 36, "white", { press: 1, width: 5 }, row % 2 ? 0.05 : -0.05);
        sheet.write("FISH", x + 61, y - 42, 29, "blue", { align: "center" });
      }
    }
    // The teacher asked something easy.
    sheet.box(506, 22, 160, 92, "green", { press: 0.95, edge: "brown", width: 10 }, 0.03);
    sheet.write("2+2=", 584, 86, 56, "white", { align: "center", tilt: 0.03 });
    // It is the only one who did its own, and nobody is looking.
    hamster(sheet, 586, 412, 42, "grey", { mood: "oh" });
    sheet.line([[620, 396], [640, 340]], "brown", 8);
    sheet.box(596, 238, 72, 88, "white", { press: 1, edge: "red", width: 8 }, 0.08);
    sheet.write("4", 630, 312, 84, "red", { align: "center", tilt: 0.05 });
    for (const [x, y] of [[528, 356], [512, 392]] as const) sheet.write("?", x, y, 38, "pencil");
    sheet.write("sorry", 540, 496, 34, "blue", { tilt: -0.04 });
  },

  /** Everybody there is, waiting, and one man with a stamp. */
  doorman: (sheet) => {
    ground(sheet, 458);
    // The queue goes back up the hill and off the paper, over the baseline of the sky.
    sheet.line([[676, 206], [520, 176], [300, 190], [120, 172], [40, 210], [70, 262], [200, 268]], "tan", 20, 0.5);
    sheet.within(620, 80, 1, () => {
      sheet.shape([[14, -52], [-28, -38], [-46, 4], [-26, 44], [18, 54], [-6, 26], [-12, 0], [-6, -26]], "yellow", { press: 0.95, edge: "orange" });
      sheet.dot(-26, -8, 7).line([[-34, 16], [-24, 22], [-14, 16]], "black", 5);
      for (const x of [-22, 2]) sheet.line([[x, 50], [x - 2, 82]], "black", 5);
    });
    cat(sheet, 528, 124, 46, "purple", { mood: "asleep" });
    person(sheet, 446, 184, 92, { top: "lime", hair: "black", mood: "worried" });
    duck(sheet, 366, 160, 30);
    sheet.within(290, 178, 1, () => {
      sheet.box(-4, -62, 8, 50, "grey", { width: 5 }).sides([[-16, -60], [18, -60], [32, -20 - 74], [-28, -20 - 74]], "yellow", { press: 0.95, width: 6 }).ball(0, -8, 22, 8, "grey", { width: 5 });
      face(sheet, 2, -80, 18, "pleased");
    });
    hamster(sheet, 214, 146, 28, "orange");
    person(sheet, 140, 172, 76, { top: "orange", mood: "pleased" });
    cat(sheet, 62, 184, 40, "grey", { stripes: true, tail: -1 });
    sheet.write("this is only the front", 330, 60, 27, "blue", { align: "center", tilt: -0.02 });
    arrow(sheet, [[450, 52], [500, 40], [548, 48]], "blue", 5);
    // The front of it, much bigger, since it's nearer and crosser.
    person(sheet, 80, 470, 158, { top: "pink", hair: "yellow", mood: "worried", arms: [[-0.24, 0.2], [0.3, 0.05]] });
    sheet.write("Mum", 50, 502, 38, "white", { press: 1 });
    duck(sheet, 196, 432, 46, { mood: "worried", way: -1 });
    cat(sheet, 292, 396, 66, "orange", { stripes: true, mood: "worried", tail: -1 });
    // The door, and him.
    sheet.sides([[546, 246], [664, 240], [668, 462], [548, 464]], "red", { press: 0.95, width: 10 }).ball(568, 358, 9, 9, "yellow", { width: 5 });
    sheet.box(536, 196, 136, 44, "white", { press: 1, width: 6 }, -0.03);
    sheet.write("WELCOME", 604, 228, 34, "green", { align: "center", tilt: -0.03 });
    sheet.within(452, 474, 1, () => {
      for (const x of [-24, 24]) sheet.line([[x, -56], [x, -6], [x + (x < 0 ? -20 : 20), -4]], "black", 11);
      sheet.sides([[-44, -138], [44, -138], [62, -48], [-62, -48]], "blue", { press: 0.95, width: 9 });
      for (const y of [-116, -92, -68]) sheet.ball(0, y, 6, 6, "yellow", { width: 4 });
      sheet.line([[-46, -128], [-86, -112], [-104, -158]], "black", 9).box(-126, -196, 40, 26, "brown", { width: 6 }).line([[-106, -170], [-106, -160]], "brown", 14);
      sheet.line([[46, -128], [80, -104], [66, -70]], "black", 9);
      sheet.ball(0, -196, 62, 66, "peach", { press: 0.75, width: 9 });
      sheet.sides([[-60, -238], [60, -240], [48, -278], [-46, -276]], "blue", { press: 0.95 }).line([[-76, -236], [76, -240]], "black", 11);
      // On his own forehead. He was very quick with it.
      sheet.line([[-50, -228], [50, -230], [52, -200], [-50, -198], [-50, -228]], "red", 5);
      sheet.write("NOT TODAY", 1, -205, 24, "red", { align: "center", tilt: -0.01 });
      face(sheet, 0, -180, 44, "oh");
      sheet.line([[-28, -160], [0, -168], [28, -160]], "brown", 9);
    });
  },

  /** He did exactly what it said. Everything there was is a line of dashes now. */
  robot: (sheet) => {
    sheet.line([[-6, 420], [140, 426], [330, 419], [520, 427], [690, 420]], "brown", 13, 0.95, 3);
    const was: readonly [name: string, x: number, outline: readonly Point[]][] = [
      ["bed", 84, [[18, 416], [20, 318], [34, 318], [36, 362], [150, 366], [152, 342], [164, 344], [162, 416], [148, 416], [148, 394], [34, 392], [32, 416], [18, 416]]],
      ["table", 226, [[196, 416], [198, 366], [180, 366], [180, 350], [272, 350], [272, 366], [256, 366], [258, 416]]],
      ["cat", 476, [[446, 416], [450, 372], [444, 330], [460, 344], [482, 344], [500, 328], [498, 372], [512, 416], [446, 416]]],
      ["Mum", 582, [[556, 416], [560, 372], [546, 372], [570, 312], [554, 292], [562, 262], [586, 252], [608, 266], [612, 292], [594, 312], [620, 372], [604, 372], [606, 416]]],
    ];
    for (const [i, [name, x, outline]] of was.entries()) {
      const color = (["blue", "purple", "orange", "red"] as const)[i]!;
      dashes(sheet, outline, color);
      sheet.write(name, x, 468, 42, color, { align: "center", tilt: -0.02 }).write("was here", x, 497, 29, color, { align: "center", tilt: 0.02 });
    }
    // The nail. It is all there is.
    sheet.line([[560, 44], [580, 48]], "pencil", 9, 1).ball(556, 43, 6, 10, "grey", { edge: "pencil", width: 5 });
    sheet.write("key", 604, 74, 42, "green", { tilt: -0.03 }).write("was here", 566, 106, 34, "green", { tilt: 0.02 });
    // Whoever asked so nicely is just leaving.
    sheet.within(652, 420, 1, () => {
      sheet.line([[10, -78], [2, -40], [-14, -4], [-30, -2]], "black", 9).line([[22, -78], [30, -38], [44, -6]], "black", 9);
      sheet.shape([[8, -92], [-20, -124], [-6, -176], [40, -190], [60, -90]], "brown", { press: 0.85 });
    });
    // Him. His thumb is the point, so it is as big as his head.
    sheet.within(338, 0, 1, () => {
      for (const x of [-32, 34]) sheet.sides([[x - 11, 330], [x + 12, 330], [x + 14, 398], [x - 14, 398]], "grey", { edge: "pencil", width: 7 }).box(x - 28, 394, 54, 25, "red", { edge: "red", press: 0.95, width: 7 });
      sheet.box(-66, 214, 134, 120, "sky", { edge: "blue", press: 0.85, width: 10 }, -0.02);
      sheet.box(-48, 238, 96, 46, "white", { edge: "blue", press: 1, width: 6 });
      sheet.write("HELPER", 0, 272, 33, "blue", { align: "center" });
      for (const [i, color] of (["red", "yellow", "green"] as const).entries()) sheet.dot(-28 + i * 29, 308, 17, color);
      sheet.box(-94, 58, 184, 148, "grey", { edge: "pencil", press: 0.55, width: 11 }, 0.02);
      sheet.line([[-4, 56], [6, 30], [-2, 14]], "pencil", 7).dot(-2, 10, 22, "red");
      sheet.ball(-42, 108, 33, 35, "yellow", { edge: "orange", press: 0.9 }).dot(-36, 112, 20).ball(40, 104, 22, 24, "yellow", { edge: "orange", press: 0.9 }).dot(42, 108, 14);
      for (const [x, wide, high] of [[-66, 20, 34], [-45, 16, 30], [-28, 22, 36], [-5, 15, 27], [11, 21, 34], [33, 17, 30], [51, 18, 25]] as const) sheet.box(x, 156, wide, high, "white", { width: 5, press: 1 });
      sheet.line([[68, 238], [104, 262], [98, 322]], "pencil", 13).line([[98, 322], [86, 340]], "pencil", 9).line([[98, 322], [110, 342]], "pencil", 9);
      sheet.line([[-66, 240], [-128, 268], [-186, 250]], "pencil", 15);
      sheet.shape([[-256, 172], [-160, 164], [-146, 206], [-160, 258], [-246, 262], [-264, 218]], "grey", { edge: "pencil", press: 0.6, width: 10, isLoose: false });
      sheet.shape([[-254, 176], [-262, 104], [-250, 66], [-222, 58], [-198, 74], [-192, 120], [-194, 172]], "grey", { edge: "pencil", press: 0.6, width: 10 });
      for (const y of [186, 208, 230]) sheet.line([[-196, y], [-152, y - 2]], "pencil", 7);
    });
    sheet.write("done!", 14, 48, 56, "blue", { tilt: -0.06 });
  },

  /** A window with very good manners, and everybody's things. */
  words: (sheet) => {
    ground(sheet, 452, "tan", null);
    const arm = (points: readonly Point[]) => sheet.line(points, "black", 25, 0.95, 3).line(points, "sky", 15, 1, 1);
    arm([[250, 300], [196, 356], [212, 420]]);
    arm([[556, 306], [610, 350], [598, 404]]);
    arm([[240, 200], [184, 176], [176, 112]]);
    arm([[566, 190], [622, 160], [628, 108]]);
    arm([[324, 360], [320, 402], [344, 430]]);
    arm([[482, 360], [492, 396], [472, 424]]);
    // The window. It has eyelashes, so you know that it's nice.
    sheet.sides([[230, 66], [572, 58], [580, 368], [236, 374]], "white", { press: 0.95, width: 12 });
    sheet.sides([[230, 66], [572, 58], [573, 108], [231, 114]], "blue", { press: 0.9, width: 10 });
    for (const [i, color] of (["yellow", "lime"] as const).entries()) sheet.ball(258 + i * 32, 90, 11, 11, color, { width: 5 });
    sheet.box(526, 68, 32, 30, "red", { width: 6 }).line([[533, 76], [551, 91]], "white", 6, 1).line([[551, 76], [533, 91]], "white", 6, 1);
    for (const side of [-1, 1]) {
      const x = 405 + side * 74;
      sheet.ball(x, 182, 31, 37, "white", { press: 1, width: 9 }).ball(x - 8, 192, 15, 18, "blue", { width: 5, press: 0.95 }).dot(x - 9, 194, 13);
      for (const i of [-1, 0, 1]) sheet.line([[x + i * 17, 146 + Math.abs(i) * 5], [x + i * 28, 126 + Math.abs(i) * 7]], "black", 7);
    }
    sheet.shape([[312, 256], [360, 272], [405, 276], [450, 271], [500, 252], [488, 304], [446, 338], [402, 344], [354, 336], [322, 300]], "red", { press: 0.9, width: 10 });
    sheet.sides([[326, 264], [405, 280], [488, 260], [482, 286], [405, 304], [332, 290]], "white", { press: 1, width: 5 });
    for (const x of [357, 389, 421, 453]) sheet.line([[x, 275], [x, 298]], "black", 4);
    // Everybody's things.
    house(sheet, 176, 106, 82, { roof: "red" });
    duck(sheet, 634, 76, 36);
    cat(sheet, 214, 424, 46, "orange", { stripes: true, mood: "worried", tail: -1 });
    sheet.within(612, 420, 1, () => {
      sheet.ball(0, 0, 44, 32, "pink", { press: 0.85 }).ball(-40, 2, 12, 11, "pink", { width: 5 }).dot(-20, -10, 7).line([[-8, -30], [10, -31]], "black", 8);
      for (const x of [-20, 18]) sheet.line([[x, 28], [x, 46]], "black", 9);
    });
    sheet.within(344, 456, 1, () => {
      for (const x of [-34, 34]) sheet.ball(x, 10, 24, 24, "white", { press: 0.3 });
      sheet.line([[-34, 10], [-10, -26], [24, -26], [34, 10], [4, 10], [-34, 10]], "red", 8).line([[4, 10], [-14, -36]], "red", 8).line([[24, -26], [22, -42], [36, -44]], "black", 7).line([[-24, -38], [-4, -38]], "black", 9);
    });
    sheet.shape([[448, 420], [474, 422], [478, 456], [508, 466], [506, 484], [448, 484]], "yellow", { press: 0.9 });
    // Everybody.
    person(sheet, 46, 486, 158, { top: "white", mood: "worried", arms: [[-0.2, 0.22], [0.34, 0.12]] });
    person(sheet, 122, 494, 116, { top: "pink", hair: "yellow", mood: "oh", arms: [[-0.26, 0.2], [0.3, 0.16]] });
    sheet.write("ta", 30, 226, 74, "blue", { tilt: -0.08 }).line([[98, 214], [140, 232], [222, 228]], "blue", 5);
  },

  /** The alarm is in bed, nothing is shut, and some people have come round for the rest. */
  snooze: (sheet) => {
    sheet.line([[2, 212], [150, 208], [320, 213], [440, 209]], "green", 11, 0.95, 3);
    // Each door has two halves, and both are folded out flat, so that you can see that it is open.
    for (const [x, color] of [[78, "red"], [224, "blue"], [370, "purple"]] as const) {
      sheet.sides([[x - 30, 40], [x + 30, 38], [x + 31, 208], [x - 31, 208]], "black", { press: 0.85, width: 6, lean: 1.2 });
      sheet.sides([[x - 31, 40], [x - 64, 52], [x - 66, 200], [x - 32, 206]], color, { edge: round(color), press: 0.85, width: 8 }).sides([[x + 31, 40], [x + 64, 50], [x + 66, 202], [x + 32, 206]], color, { edge: round(color), press: 0.85, width: 8 });
      sheet.dot(x - 54, 130, 11, "yellow").dot(x + 54, 128, 11, "yellow");
      // What used to be on it.
      sheet.line([[x - 22, 238], [x - 30, 212], [x - 8, 200], [x + 8, 214], [x + 6, 226]], "pencil", 9, 0.95).box(x - 30, 236, 58, 44, "yellow", { edge: "orange", press: 0.95, width: 8 }, 0.08).dot(x - 2, 256, 13).line([[x - 2, 256], [x - 3, 273]], "black", 7);
    }
    // They have been, and they are being very quiet about it.
    for (const [i, x] of [470, 552, 634].entries()) {
      person(sheet, x, 300, 150, { top: "white", hair: "black", mood: "smug", arms: i === 1 ? [[-0.24, 0.02], [0.02, -0.2]] : [[-0.22, -0.32], [0.24, -0.34]], legs: 0.05 });
      for (const y of [222, 236, 250]) sheet.line([[x - 18 - (y - 222) * 0.2, y], [x + 18 + (y - 222) * 0.2, y - 1]], "black", 6);
      sheet.line([[x - 30, 176], [x - 14, 184], [x + 12, 184], [x + 30, 175]], "black", 5);
    }
    duck(sheet, 474, 142, 30, { mood: "oh" });
    house(sheet, 640, 146, 52, { roof: "red" });
    sheet.write("shh", 556, 134, 38, "blue", { tilt: -0.1 });
    // The one whose job it was, tucked in.
    sheet.sides([[14, 330], [34, 330], [36, 502], [14, 502]], "brown", { press: 0.9, width: 8 }).sides([[344, 410], [362, 410], [362, 502], [344, 502]], "brown", { press: 0.9, width: 8 });
    sheet.shape([[36, 420], [60, 372], [160, 366], [186, 410], [170, 446], [50, 448]], "white", { press: 0.5 });
    sheet.ball(118, 386, 74, 70, "red", { edge: "red", press: 1, width: 10, isLoose: false }).ball(118, 386, 55, 52, "white", { edge: "red", press: 1, width: 6, isLoose: false });
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      sheet.line([[118 + Math.cos(angle) * 43, 386 + Math.sin(angle) * 40], [118 + Math.cos(angle) * 50, 386 + Math.sin(angle) * 47]], "black", 5);
    }
    face(sheet, 118, 382, 44, "asleep");
    sheet.shape([[50, 346], [72, 308], [120, 290], [178, 300], [214, 340], [186, 336], [178, 356], [118, 330]], "blue", { edge: "blue", press: 0.9 }).ball(220, 348, 13, 13, "white", { edge: "blue", press: 1, width: 5 });
    sheet.shape([[36, 440], [110, 428], [196, 414], [280, 424], [346, 430], [346, 486], [36, 490]], "lime", { edge: "green", press: 0.8, lean: 0.3, isLoose: false });
    for (const [x, y] of [[80, 462], [146, 450], [212, 462], [276, 448], [316, 468]] as const) sheet.dot(x, y, 14, "pink");
    sheet.write("z", 236, 384, 50, "purple", { tilt: -0.1 }).write("Z", 262, 352, 72, "purple", { tilt: 0.08 });
    // Everybody has said it.
    sheet.line([[386, 346], [520, 330], [650, 346], [668, 412], [640, 474], [500, 488], [396, 470], [372, 410], [386, 346]], "blue", 7).line([[376, 432], [330, 416], [382, 404]], "blue", 7);
    sheet.write("5 more", 520, 398, 62, "red", { align: "center", tilt: -0.03 }).write("minits", 522, 458, 62, "red", { align: "center", tilt: 0.02 });
  },

  /** Nobody is holding it, nobody is guarding it, and it is still there. */
  "stayed-up": (sheet) => {
    // The sun is one long scribble that went off the paper.
    const sun: Point[] = Array.from({ length: 46 }, (_, i) => [664 + Math.cos(i * 0.9) * (16 + i * 1.5), 22 + Math.sin(i * 0.9) * (14 + i * 1.35)]);
    sheet.line(sun, "yellow", 13, 0.95, 4);
    for (const [from, to] of [[[566, 34], [520, 26]], [[580, 78], [540, 104]], [[616, 108], [600, 146]]] as const) sheet.line([from, to], "yellow", 12, 0.95);
    // The railway, all of it, up in the air.
    const y = (x: number) => 150 + Math.sin(x * 0.017) * 22 - x * 0.03;
    const rail = (up: number): Point[] => Array.from({ length: 13 }, (_, i) => [8 + i * 42, y(8 + i * 42) + up]);
    for (let x = 22; x < 500; x += 34) sheet.line([[x, y(x) - 7], [x + 3, y(x) + 27]], "brown", 8, 0.9);
    sheet.line(rail(0), "pencil", 7, 0.95, 3).line(rail(19), "pencil", 7, 0.95, 3);
    sheet.within(120, y(120) - 26, 1, () => {
      sheet.box(-50, -34, 80, 42, "red", { edge: "red", press: 0.9 }, 0.03).box(-52, -68, 40, 36, "blue", { edge: "blue", press: 0.85 }).box(10, -58, 14, 26, "black", { press: 0.9, width: 5 });
      for (const x of [-34, 12]) sheet.ball(x, 14, 14, 14, "yellow", { edge: "black", width: 6 });
      for (const [x, up, size] of [[22, -76, 9], [38, -92, 13]] as const) sheet.ball(x, up, size, size * 0.8, "grey", { edge: "pencil", press: 0.2, width: 4 });
    });
    for (const [i, top] of (["red", "lime", "purple", "orange", "blue"] as const).entries()) {
      const x = 212 + i * 56;
      person(sheet, x, y(x) - 2, 62 + (i % 3) * 7, { top, hair: (["brown", "black", "yellow"] as const)[i % 3]!, arms: i % 2 ? [[-0.24, 0.1], [0.24, -0.36]] : [[-0.24, -0.36], [0.24, -0.32]] });
    }
    // Asleep on the job. There isn't a job.
    sheet.within(284, 384, 1, () => {
      for (const [x, lean] of [[46, -10], [104, 14]] as const) {
        sheet.line([[x, -50], [x + lean, -124]], "orange", 13, 0.95);
        sheet.sides([[x + lean, -122], [x + lean - 32, -154], [x + lean - 8, -148], [x + lean + 4, -164], [x + lean + 12, -146], [x + lean + 34, -148]], "orange", { edge: "red", press: 0.9, width: 6 });
      }
      sheet.shape([[-122, 6], [-90, -44], [-10, -68], [90, -62], [160, -40], [212, -56], [194, 12], [140, 66], [30, 92], [-70, 76]], "yellow", { edge: "orange", press: 0.72, gap: 11, width: 11, isLoose: false });
      sheet.ball(-158, 8, 74, 70, "yellow", { edge: "orange", press: 0.72, gap: 11, width: 9, isLoose: false });
      // Wide open.
      sheet.sides([[-212, -34], [-254, -98], [-178, -58]], "orange", { edge: "red", press: 0.95 }).sides([[-226, -10], [-262, -30], [-222, 24]], "orange", { edge: "red", press: 0.95 });
      sheet.line([[-176, -12], [-158, 0], [-138, -14]], "black", 10, 1, 1).line([[-172, 0], [-176, 12]], "black", 5).line([[-158, 4], [-158, 17]], "black", 5).line([[-144, -2], [-138, 10]], "black", 5);
      sheet.line([[-20, -8], [30, 46], [96, 40], [130, -10]], "orange", 10, 0.95);
    });
    sheet.write("Z", 446, 318, 150, "blue", { tilt: 0.08, press: 1 });
    // Somebody went and looked.
    sheet.line([[546, 384], [578, 424], [656, 282]], "green", 26, 1, 3).write("chekked", 506, 474, 50, "green", { tilt: -0.05 });
  },
};

/** For a card that nobody has drawn yet. */
const notYet: Draw = (sheet) => {
  ground(sheet, 440);
  cornerSun(sheet, 676, 2, 78);
  duck(sheet, 340, 330, 130);
  sheet.write("?", 470, 220, 190, "red");
};

/** Where PRETEND goes, and how big: an empty corner of the picture, never a face, a hand or a word. */
const STAMPED: Partial<Record<CardId, readonly [x: number, y: number, size: number]>> = {
  tin: [574, 482, 42], rubber: [450, 474, 52], cats: [128, 468, 50], yams: [124, 52, 48], twins: [252, 462, 52], doorman: [212, 316, 42], robot: [548, 184, 50], words: [96, 284, 38], snooze: [556, 40, 46],
};
/** These run off the paper on every side, so nobody has put a line round them. */
const UNFRAMED: readonly CardId[] = ["robot", "snooze", "stayed-up"];
export const isFramed = (id: CardId): boolean => !UNFRAMED.includes(id);

/** Draws it with its top left corner where the sheet is now. */
export function drawPicture(sheet: Sheet, id: CardId): void {
  (DRAWINGS[id] ?? notYet)(sheet);
}
export function stampPicture(sheet: Sheet, id: CardId): void {
  const [x, y, size] = STAMPED[id] ?? [340, 440, 52];
  sheet.stamp("PRETEND", x, y, size, -0.1);
}
