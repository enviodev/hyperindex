import type { CardId } from "./cards.ts";
import { arrow, bobbleHat, cat, cloud, cornerSun, drops, duck, face, ground, hamster, house, person, wobbles } from "./drawn-things.ts";
import { Sheet, type Color, type Point } from "./wax.ts";

/** Every picture is this big, in the units of its sheet. */
export const PICTURE = { width: 680, height: 510 };

type Draw = (sheet: Sheet) => void;

const yam = (sheet: Sheet, x: number, y: number, size: number, color: Color, turn: number, hasFace = false): void => {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  sheet.shape(([[-1, 0.05], [-0.62, -0.42], [0, -0.5], [0.6, -0.34], [1.06, 0.02], [0.55, 0.4], [-0.1, 0.52], [-0.66, 0.4]] as const).map(([dx, dy]) => [x + (dx * c - dy * s) * size, y + (dx * s + dy * c) * size] as const), color, { press: 0.8, width: 6, lean: turn - 0.7 });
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
    sheet.sides([[272, 396], [384, 394], [380, 470], [276, 471]], "red", { press: 0.95, width: 9 });
    sheet.ball(328, 395, 60, 13, "red", { press: 0.95, width: 8 });
    face(sheet, 312, 422, 32, "worried");
    // Whose it is.
    sheet.line([[362, 402], [390, 424]], "brown", 4).sides([[392, 412], [506, 404], [510, 454], [396, 460]], "white", { press: 1, width: 6 });
    sheet.write("owner:", 402, 430, 25, "black", { tilt: -0.06 }).write("nobody", 418, 452, 27, "red", { tilt: -0.06 });
    sheet.line([[272, 440], [236, 420], [244, 384]], "black", 8).line([[384, 414], [420, 396], [418, 366]], "black", 8);
    drops(sheet, [[240, 412], [226, 440], [212, 414]]);
    // The plank, and what stands on it. It leans more the higher it gets.
    sheet.sides([[96, 372], [560, 338], [562, 358], [98, 392]], "tan", { width: 8 });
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
    sheet.write("one more?", 92, 440, 46, "red", { tilt: -0.05 });
    // There is always one more.
    cat(sheet, 556, 408, 46, "yellow", { tail: 1 });
    sheet.write("me", 616, 416, 36, "blue");
  },

  /** A hill of yams, and on top of it, with guards, lunch. */
  yams: (sheet) => {
    cloud(sheet, 96, 70, 52);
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
    sheet.write("Mum", 50, 500, 34, "black");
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

  /** He did exactly what it said, and there is one nail. */
  robot: (sheet) => {
    // A room is a box that you look into.
    const back: Point[] = [[112, 76], [566, 72], [570, 372], [110, 376]];
    sheet.fill([[4, 506], [110, 376], [570, 372], [676, 506]], "tan", { press: 0.6, lean: 0.03, gap: 10, width: 13 });
    sheet.fill(back, "lilac", { press: 0.34, lean: -0.5, gap: 12, width: 12 });
    sheet.sides(back, "lilac", { press: 0, width: 8 });
    for (const [from, to] of [[[4, 4], [112, 76]], [[676, 4], [566, 72]], [[4, 506], [110, 376]], [[676, 506], [570, 372]]] as const) sheet.line([from, to], "black", 8);
    // Where things were.
    sheet.flat([[142, 170], [218, 168], [220, 262], [144, 264]], "#fbf4e2", 0.85).line([[142, 170], [218, 168], [220, 262], [144, 264], [142, 170]], "pencil", 3, 0.7);
    sheet.write("cat", 172, 226, 34, "pencil", { align: "center" });
    for (const [x, y] of [[160, 420], [262, 414], [146, 462], [268, 456]] as const) sheet.ball(x, y, 11, 5, "brown", { edge: "brown", width: 3 });
    sheet.write("table", 212, 448, 36, "pencil", { align: "center" }).write("bed", 584, 474, 36, "pencil", { align: "center" });
    // The nail. It is all there is, so it gets an arrow.
    sheet.line([[500, 146], [516, 150]], "grey", 9, 1).ball(496, 145, 6, 9, "grey", { width: 5 });
    sheet.write("nail", 592, 236, 46, "red", { tilt: -0.08 });
    arrow(sheet, [[616, 196], [600, 160], [532, 148]], "red");
    // Him.
    sheet.within(368, 300, 1, () => {
      for (const x of [-34, 34]) sheet.sides([[x - 13, 84], [x + 13, 84], [x + 15, 142], [x - 15, 142]], "grey", { width: 7 }).box(x - 27, 140, 54, 22, "red", { press: 0.95, width: 7 });
      sheet.box(-70, -50, 140, 136, "sky", { press: 0.9, width: 10 });
      sheet.box(-44, -20, 88, 50, "white", { press: 1, width: 6 });
      sheet.write("HELPER", 0, 15, 31, "blue", { align: "center" });
      for (const [i, color] of (["red", "yellow", "green"] as const).entries()) sheet.ball(-28 + i * 28, 56, 9, 9, color, { width: 5, press: 1 });
      sheet.box(-13, -70, 26, 22, "grey", { width: 6 });
      sheet.box(-76, -178, 152, 110, "grey", { press: 0.6, width: 10 });
      sheet.line([[0, -180], [4, -210]], "black", 7).ball(5, -218, 12, 12, "red", { press: 1, width: 5 });
      for (const side of [-1, 1]) sheet.ball(side * 34, -134, 21, 22, "yellow", { press: 0.95 }).dot(side * 34, -132, 12).ball(side * 82, -122, 9, 17, "red", { width: 6 });
      sheet.shape([[-40, -104], [0, -98], [42, -106], [28, -82], [0, -76], [-28, -82]], "white", { press: 1, width: 6 });
      for (const x of [-18, 2, 20]) sheet.line([[x, -99], [x, -79]], "black", 4);
      sheet.line([[72, -16], [116, 4], [124, 44]], "black", 13).line([[124, 44], [116, 60]], "black", 9).line([[124, 44], [136, 60]], "black", 9);
      // The thumb is the point.
      sheet.line([[-72, -14], [-118, 4], [-140, -52]], "black", 13);
      sheet.sides([[-176, -100], [-120, -104], [-116, -56], [-172, -52]], "grey", { press: 0.9 });
      sheet.sides([[-170, -100], [-174, -154], [-148, -158], [-142, -102]], "grey", { press: 0.9 });
      for (const y of [-90, -77, -65]) sheet.line([[-142, y], [-118, y - 1]], "black", 5);
    });
    sheet.write("done!", 128, 134, 48, "blue", { tilt: -0.08 });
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
      sheet.ball(405 + side * 126, 250, 22, 15, "pink", { edge: "pink", press: 0.6 });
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
    sheet.write("ta", 40, 232, 62, "blue", { tilt: -0.08 }).line([[92, 236], [128, 262], [224, 262]], "blue", 5);
  },

  /** The alarm has a hat on, and behind it nothing is shut. */
  snooze: (sheet) => {
    ground(sheet, 440, "purple", null);
    const doors = [["red", 34], ["orange", 156], ["yellow", 278], ["lime", 400], ["sky", 522]] as const;
    for (const [color, x] of doors) {
      // Black behind, and whoever has come to look.
      sheet.sides([[x, 92], [x + 82, 90], [x + 84, 440], [x, 442]], "black", { press: 0.78, width: 9, lean: 0.9, gap: 9 });
      sheet.sides([[x + 82, 90], [x + 122, 58], [x + 126, 480], [x + 84, 440]], color, { press: 0.95, width: 9 }).ball(x + 112, 282, 7, 8, "white", { width: 5 });
    }
    for (const [x, y] of [[74, 168], [196, 210], [318, 142], [440, 188], [562, 158]] as const) for (const side of [-1, 1]) sheet.ball(x + side * 14, y, 10, 13, "white", { press: 1, width: 3 }).dot(x + side * 14 + 3, y + 3, 8);
    sheet.write("open", 30, 52, 32, "blue").write("open", 158, 46, 32, "blue").write("open", 274, 54, 32, "blue").write("open", 402, 44, 32, "blue").write("open", 526, 52, 32, "blue");
    // The one whose job it was.
    sheet.within(300, 356, 1, () => {
      for (const side of [-1, 1]) sheet.line([[side * 62, 90], [side * 92, 128]], "black", 15);
      sheet.ball(0, 0, 124, 118, "red", { press: 1, width: 12 }).ball(0, 0, 94, 90, "white", { press: 1, width: 8 });
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        sheet.line([[Math.cos(angle) * 76, Math.sin(angle) * 72], [Math.cos(angle) * 86, Math.sin(angle) * 82]], "black", 6);
      }
      face(sheet, 0, -14, 72, "asleep", { cheeks: true });
      // A nightcap, down over one bell.
      sheet.ball(84, -100, 34, 27, "yellow", { press: 1 }, 0.6);
      sheet.shape([[-112, -72], [-86, -128], [-30, -170], [50, -196], [128, -184], [172, -130], [120, -148], [70, -140], [62, -98], [0, -112], [-62, -98]], "blue", { press: 0.95, width: 9 });
      for (const [x, y] of [[-60, -122], [-14, -146], [36, -160], [92, -170], [20, -126]] as const) sheet.dot(x, y, 13, "yellow");
      sheet.line([[-116, -66], [-64, -92], [0, -104], [66, -90]], "white", 24, 1).ball(176, -114, 19, 19, "white", { press: 1, width: 6 });
    });
    sheet.write("z", 452, 318, 46, "white").write("Z", 484, 268, 66, "white").write("5 more minits", 470, 494, 40, "white", { align: "left", tilt: -0.03 });
  },

  /** It is night, the light is on, and nobody is guarding anything. */
  "stayed-up": (sheet) => {
    sheet.fill([[2, 2], [678, 2], [678, 424], [2, 430]], "blue", { press: 0.62, lean: -0.5, gap: 10, width: 14 });
    for (const [x, y, size] of [[56, 60, 9], [146, 118, 7], [84, 196, 6], [600, 64, 9], [534, 128, 6], [630, 176, 7], [226, 46, 6], [470, 40, 7]] as const) for (const turn of [0, 1.05, 2.1]) sheet.line([[x - Math.cos(turn) * size * 1.7, y - Math.sin(turn) * size * 1.7], [x + Math.cos(turn) * size * 1.7, y + Math.sin(turn) * size * 1.7]], "yellow", 6, 1);
    sheet.fill([[2, 424], [678, 418], [678, 510], [2, 510]], "brown", { lean: 0.03, press: 0.7, gap: 9, width: 12 });
    // A door that isn't shut, and all the light there is behind it.
    for (let i = 0; i < 15; i++) {
      const angle = Math.PI * (0.94 + (i / 14) * 1.12);
      const from = [Math.cos(angle) * 100, Math.sin(angle) * 150] as const;
      const out = i % 2 ? 1.28 : 1.5;
      sheet.line([[340 + from[0] * 1.08, 262 + from[1] * 1.06], [340 + from[0] * out, 262 + from[1] * (out - 0.06)]], i % 2 ? "orange" : "yellow", 14, 1);
    }
    sheet.fill([[250, 126], [430, 120], [436, 424], [246, 426]], "yellow", { press: 1, gap: 7, width: 13 }).line([[250, 424], [252, 124], [430, 118], [434, 422]], "orange", 15, 0.95);
    sheet.sides([[272, 148], [408, 140], [412, 422], [270, 424]], "red", { press: 0.9, width: 10 });
    for (const y of [168, 290]) sheet.box(292, y, 96, 98, "red", { press: 0.4, width: 6 });
    sheet.ball(392, 290, 10, 10, "yellow", { press: 1, width: 5 });
    sheet.fill([[222, 430], [450, 426], [560, 506], [120, 508]], "yellow", { press: 0.7, lean: 0.05, gap: 10 });
    // The blocks are where they were left.
    for (const [x, y, size, color, letter] of [[528, 356, 62, "green", "S"], [596, 354, 64, "orange", "T"], [560, 290, 60, "pink", "I"], [572, 228, 54, "sky", "L"]] as const) sheet.box(x, y, size, size, color, { press: 0.95 }).write(letter, x + size / 2, y + size * 0.78, size * 0.8, "white", { align: "center" });
    // Asleep on the job. There isn't a job.
    duck(sheet, 152, 402, 92, { mood: "asleep", way: -1 });
    sheet.shape([[60, 382], [120, 378], [170, 398], [196, 440], [180, 470], [104, 474], [48, 460], [40, 414]], "red", { press: 0.9, lean: 0.4 });
    for (const [x, y] of [[84, 410], [130, 414], [70, 446], [116, 450], [160, 442]] as const) sheet.dot(x, y, 11, "white");
    sheet.write("z", 238, 316, 40, "white").write("Z", 204, 274, 54, "white").write("Z", 156, 222, 72, "white");
  },
};

/** For a card that nobody has drawn yet. */
const notYet: Draw = (sheet) => {
  ground(sheet, 440);
  cornerSun(sheet, 676, 2, 78);
  duck(sheet, 340, 330, 130);
  sheet.write("?", 470, 220, 190, "red");
};

/** Where PRETEND goes, so that it lands on the drawing and not on what is funny about it. */
const STAMPED: Partial<Record<CardId, Point>> = {
  tin: [126, 176], rubber: [450, 474], cats: [500, 352], yams: [118, 176], twins: [252, 462], doorman: [262, 300], robot: [560, 330], words: [430, 366], snooze: [150, 466],
};

/** Draws it with its top left corner where the sheet is now. */
export function drawPicture(sheet: Sheet, id: CardId): void {
  (DRAWINGS[id] ?? notYet)(sheet);
}
export function stampPicture(sheet: Sheet, id: CardId): void {
  const [x, y] = STAMPED[id] ?? [340, 440];
  sheet.stamp("PRETEND", x, y, 52, -0.13);
}
