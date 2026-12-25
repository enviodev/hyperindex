import { PICTURE } from "../collapse/drawings.ts";
import { burglar, cat, drops, duck, face, person } from "../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../collapse/wax.ts";
import { type DrawnMask, duckWearing, mask } from "./drawn-masks.ts";
import type { PlaythingId } from "./masks.ts";

// The thing itself, large and in the middle, the way it looks in the hand. Beside it at most two others, for one joke, and at most three words.

type Draw = (sheet: Sheet) => void;

const { width: WIDE, height: HIGH } = PICTURE;
const FLOOR = 430;

function floor(sheet: Sheet, left: number, right: number): void {
  sheet.fill([[left, FLOOR], [right, FLOOR], [right, HIGH - 4], [left, HIGH - 4]], "tan", { lean: 0.05, press: 0.5, gap: 8, width: 12 });
  sheet.line([[left, FLOOR], [(left * 2 + right) / 3, FLOOR - 2], [(left + right * 2) / 3, FLOOR + 3], [right, FLOOR]], "brown", 6);
}
function frame(sheet: Sheet): void {
  sheet.line([[1, 1], [WIDE - 1, 2]], "black", 5).line([[WIDE - 1, 1], [WIDE - 2, HIGH - 1]], "black", 5).line([[WIDE - 1, HIGH - 2], [1, HIGH - 1]], "black", 5).line([[1, HIGH - 1], [2, 1]], "black", 5);
}
/** Round what is drawn, 9 wide, and plain to see. */
const solid = (edge: Color, width = 9) => ({ edge, width, press: 0.95, isLoose: false });

export function lemon(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.shape([[x - size * 1.45, y + size * 0.1], [x - size * 1.05, y - size * 0.14], [x - size * 0.6, y - size * 0.66], [x, y - size * 0.84], [x + size * 0.6, y - size * 0.66], [x + size * 1.05, y - size * 0.14], [x + size * 1.45, y + size * 0.1], [x + size * 1.05, y + size * 0.3], [x + size * 0.6, y + size * 0.7], [x, y + size * 0.84], [x - size * 0.6, y + size * 0.7], [x - size * 1.05, y + size * 0.3]], "yellow", solid("orange", 6));
}
export function potato(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.shape([[x - size, y], [x - size * 0.6, y - size * 0.5], [x + size * 0.4, y - size * 0.44], [x + size * 1.05, y - size * 0.05], [x + size * 0.5, y + size * 0.46], [x - size * 0.5, y + size * 0.5]], "purple", solid("charcoal", 6));
}
function key(sheet: Sheet, x: number, y: number, size: number, color: Color, way: 1 | -1): void {
  sheet.line([[x, y], [x + way * size, y]], color, 11, 1, 1).line([[x + way * size, y], [x + way * size, y + size * 0.34]], color, 10, 1, 0.6).line([[x + way * size * 0.72, y], [x + way * size * 0.72, y + size * 0.26]], color, 10, 1, 0.6);
  sheet.line([...Sheet.ring(x - way * size * 0.3, y, size * 0.3), Sheet.ring(x - way * size * 0.3, y, size * 0.3)[0]!], color, 10, 1, 1);
}
/** An egg with paws, its large eyes far apart. `size` is how wide it is where it sits. */
export function kitten(sheet: Sheet, x: number, foot: number, size: number, { fur, edge, stripes, belly }: { fur: Color; edge: Color; stripes: Color; belly: Color }): void {
  sheet.within(x, foot, size / 200, () => {
    sheet.line([[70, -24], [128, -22], [136, -64]], fur, 24, 1).line([[118, -46], [142, -50]], stripes, 9, 1);
    for (const side of [-1, 1]) sheet.sides([[side * 24, -272], [side * 60, -312], [side * 72, -232]], fur, { edge, width: 9, press: 1 });
    sheet.shape([[-92, -10], [-102, -80], [-84, -180], [-66, -250], [-32, -280], [32, -280], [66, -250], [84, -180], [102, -80], [92, -10], [0, 0]], fur, solid(edge));
    sheet.fill(Sheet.ring(0, -60, 42, 58), belly, { press: 1 });
    for (const [px, py] of [[-18, -262], [0, -258], [18, -262]] as const) sheet.line([[px, py - 12], [px * 0.9, py + 14]], stripes, 11, 1, 1);
    for (const side of [-1, 1]) {
      for (const y of [-148, -110, -72]) sheet.line([[side * 92, y], [side * 60, y + 9]], stripes, 13, 1, 1);
      for (const foot of [40, 82]) sheet.ball(side * foot, -8, 22, 15, fur, solid(edge, 7));
      sheet.ball(side * 50, -212, 32, 34, "white", solid(edge, 7)).ball(side * 47, -209, 17, 19, "orange", { edge: "orange", press: 1, width: 5, isLoose: false }).dot(side * 47, -209, 20).dot(side * 47 - 7, -217, 7, "white");
      for (const [tilt, up] of [[-6, -178], [6, -170]] as const) sheet.line([[side * 40, up], [side * 104, up + tilt]], "black", 3, 0.9, 1);
    }
    sheet.box(-13, -174, 12, 19, "white", { width: 4, press: 1 }).box(2, -174, 12, 19, "white", { width: 4, press: 1 });
    sheet.line([[-26, -178], [-12, -172], [0, -182], [12, -172], [26, -178]], "black", 6, 1, 0.8).dot(0, -190, 14, "cocoa");
  });
}
export const TABBY = { fur: "amber", edge: "brown", stripes: "brown", belly: "cream" } as const;
export const GREY = { fur: "grey", edge: "charcoal", stripes: "charcoal", belly: "silver" } as const;

/** Whole, pink and standing, and never only her head from the side: that would be their sign. */
export function unicorn(sheet: Sheet): void {
  const leg = (x: number) => {
    sheet.sides([[x - 24, -92], [x + 24, -92], [x + 25, -10], [x - 25, -10]], "rose", { edge: "magenta", press: 1, width: 9 });
    sheet.sides([[x - 25, -26], [x + 25, -26], [x + 28, 0], [x - 28, 0]], "magenta", { edge: "magenta", press: 1, width: 9 });
  };
  const wave = (points: readonly Point[]) => sheet.shape(points, "magenta", { edge: "magenta", press: 1, width: 10, isLoose: false, lean: 0.8 });
  for (const points of [[[112, -152], [168, -186], [204, -148], [192, -108], [168, -130], [128, -118]], [[150, -128], [204, -128], [216, -76], [188, -34], [180, -78], [146, -98]]] as const) wave(points);
  for (const x of [-34, 92]) leg(x);
  sheet.shape([[-66, -186], [-74, -118], [-48, -68], [40, -60], [110, -72], [138, -118], [120, -164], [60, -182], [10, -196]], "rose", solid("magenta"));
  for (const x of [-64, 60]) leg(x);
  sheet.fill([[-86, -110], [-40, -110], [-40, -84], [-86, -84]], "rose", { press: 1 }).fill([[38, -110], [82, -110], [82, -84], [38, -84]], "rose", { press: 1 });
  sheet.shape([[-34, -352], [-84, -346], [-116, -300], [-156, -258], [-172, -222], [-158, -190], [-118, -184], [-78, -190], [-20, -170], [30, -190], [44, -262], [20, -326]], "rose", solid("magenta"));
  sheet.fill([[-60, -196], [20, -200], [30, -140], [-60, -140]], "rose", { press: 1 });
  sheet.sides([[-88, -336], [-54, -350], [-130, -470]], "white", { edge: "tan", press: 1, width: 8 });
  for (const [x, y] of [[-88, -384], [-106, -422]] as const) sheet.line([[x - 14, y + 6], [x + 12, y - 8]], "tan", 7, 1, 0.8);
  sheet.sides([[-44, -344], [-20, -398], [4, -336]], "rose", { edge: "magenta", press: 1, width: 9 });
  for (const points of [
    [[-24, -360], [26, -372], [72, -340], [84, -290], [52, -306], [6, -318]],
    [[14, -318], [66, -316], [98, -274], [98, -228], [68, -250], [22, -268]],
    [[22, -268], [68, -258], [98, -214], [90, -168], [62, -196], [24, -216]],
    [[-34, -356], [-62, -364], [-88, -330], [-86, -292], [-60, -312], [-30, -322]],
  ] as const) wave(points);
  for (const way of [[[8, -318], [52, -306], [84, -288]], [[22, -266], [68, -250], [96, -226]]] as const) sheet.line(way, "rose", 9, 1);
  sheet.dot(-72, -262, 22).dot(-78, -269, 8, "white").dot(-150, -222, 9, "magenta").line([[-152, -200], [-132, -196], [-114, -202]], "magenta", 6, 1);
}

/** High, white and teal, with a thick sole, its toe to the right. Nothing on its side: a stripe or a tick would be somebody's. */
export function sneaker(sheet: Sheet, x: number, foot: number, size: number): void {
  sheet.within(x, foot, size / 100, () => {
    sheet.shape([[-88, -28], [-90, -142], [-24, -146], [-14, -96], [40, -78], [92, -60], [104, -28]], "white", solid("charcoal"));
    sheet.fill([[-88, -30], [-89, -86], [-56, -84], [-46, -30]], "teal", { press: 1 }).fill([[54, -70], [92, -58], [102, -30], [50, -30]], "teal", { press: 1 }).fill([[-90, -142], [-24, -146], [-22, -124], [-90, -120]], "teal", { press: 1 });
    sheet.shape([[-98, -30], [106, -30], [112, -4], [100, 4], [-92, 4], [-102, -6]], "white", solid("charcoal"));
    for (const [from, to] of [[[-40, -108], [-8, -116]], [[-28, -88], [6, -100]], [[-6, -72], [30, -90]]] as const) sheet.line([from, to], "charcoal", 7, 1, 1);
    sheet.line([[-12, -112], [-40, -130], [-46, -104], [-14, -112], [16, -134], [24, -108], [-12, -112]], "charcoal", 6, 1, 1);
  });
}

/** The disk that computers had, lid up: a large bulge for the plate, a small one for the arm. */
export function disk(sheet: Sheet): void {
  sheet.sides([[-180, -112], [176, -122], [182, 112], [-174, 122]], "silver", { edge: "charcoal", press: 1, width: 11 });
  sheet.shape(Sheet.ring(-68, 0, 96, 94, 0, 36), "silver", { ...solid("pencil", 8), press: 0.5 }).ball(-68, 0, 22, 22, "white", { edge: "pencil", press: 1, width: 7, isLoose: false });
  sheet.line([[-140, -12], [-128, -44], [-100, -68]], "white", 11, 1);
  sheet.line([[26, 34], [60, 26], [88, 58], [66, 90], [18, 88]], "pencil", 8, 1);
  for (const [x, y] of [[-162, -96], [160, -104], [-158, 104], [166, 96], [-6, -106], [10, 104]] as const) sheet.dot(x, y, 13, "pencil");
  sheet.ball(130, 56, 32, 32, "orange", solid("ember", 6)).write("₿", 130, 74, 52, "white", { align: "center", press: 1, loose: 0 });
}

/** A square on its corner: its top and two sides. */
export function block(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.sides([[x - size, y - size * 0.52], [x, y], [x, y + size * 1.16], [x - size, y + size * 0.62]], "charcoal", { edge: "black", press: 1, width: 7, lean: 1.2 });
  sheet.sides([[x + size, y - size * 0.52], [x, y], [x, y + size * 1.16], [x + size, y + size * 0.62]], "charcoal", { edge: "black", press: 0.8, width: 7, lean: -1.2 });
  sheet.sides([[x - size, y - size * 0.52], [x, y - size], [x + size, y - size * 0.52], [x, y]], "grey", { edge: "black", press: 1, width: 7, lean: 0 });
}

/** The mask, as large as the paper allows. */
const masked = (id: DrawnMask, x: number, y: number, size: number, beside: Draw): Draw => (sheet) => {
  mask(sheet, id, x, y, size);
  beside(sheet);
};

const DRAWINGS: Record<PlaythingId, Draw> = {
  sock: (sheet) => {
    sheet.shape([[118, 138], [252, 130], [262, 262], [312, 286], [438, 282], [502, 318], [508, 384], [462, 428], [180, 432], [118, 398], [108, 300]], "charcoal", solid("black", 11));
    for (let x = 136; x < 250; x += 20) sheet.line([[x, 146], [x + 1, 190]], "pencil", 6, 0.9);
    sheet.line([[116, 200], [256, 194]], "black", 7, 1);
    // Where it is worn, and who looks out.
    sheet.ball(462, 350, 50, 48, "cream", { edge: "pencil", press: 1, width: 9, isLoose: false });
    sheet.shape([[446, 376], [448, 330], [484, 316], [526, 322], [544, 346], [530, 374], [488, 384]], "peach", solid("brown", 8)).shape([[508, 328], [532, 332], [538, 350], [512, 350]], "cream", solid("brown", 5));
    duck(sheet, 622, 384, 46, { mood: "oh" });
    sheet.write("hello!", 474, 268, 62, "red", { tilt: -0.06 });
  },
  safe: (sheet) => {
    for (const x of [212, 414]) sheet.box(x, 414, 56, 26, "charcoal", { press: 1 });
    sheet.shape([[176, 104], [196, 84], [486, 82], [506, 102], [508, 398], [488, 418], [196, 420], [176, 400]], "jade", solid("green", 12));
    sheet.sides([[210, 118], [472, 116], [474, 384], [210, 386]], "jade", { edge: "green", press: 0.6, width: 9 });
    for (const y of [156, 316]) sheet.box(192, y, 22, 44, "silver", { edge: "pencil", press: 1, width: 6 });
    sheet.ball(312, 210, 66, 66, "charcoal", { edge: "black", press: 1, width: 8, isLoose: false });
    for (let i = 0; i < 12; i++) sheet.line([[312 + Math.cos(i * 0.524) * 46, 210 + Math.sin(i * 0.524) * 46], [312 + Math.cos(i * 0.524) * 57, 210 + Math.sin(i * 0.524) * 57]], "white", 6, 1, 0.4);
    sheet.dot(312, 210, 26, "silver").line([[312, 208], [328, 176]], "white", 7, 1, 0.5);
    for (const turn of [-1.57, 0.52, 2.62]) sheet.line([[428, 214], [428 + Math.cos(turn) * 38, 214 + Math.sin(turn) * 38]], "pencil", 19, 1, 0.5).line([[428, 214], [428 + Math.cos(turn) * 37, 214 + Math.sin(turn) * 37]], "silver", 12, 1, 0.5);
    for (const [x, color] of [[270, "red"], [390, "blue"]] as const) sheet.ball(x, 332, 26, 26, color, { edge: color, press: 1, isLoose: false }).dot(x, 326, 17).line([[x, 328], [x, 346]], "black", 9, 1, 0.5);
    person(sheet, 84, 482, 210, { top: "red", arms: [[-0.24, 0.12], [0.27, -0.13]] });
    key(sheet, 146, 342, 42, "red", 1);
    duck(sheet, 606, 418, 56);
    key(sheet, 526, 386, 42, "blue", -1);
    sheet.write("now!", 34, 246, 58, "red", { tilt: -0.08 });
  },
  kitten: (sheet) => {
    kitten(sheet, 174, 452, 252, TABBY);
    kitten(sheet, 500, 452, 252, GREY);
    kitten(sheet, 340, 480, 118, { ...TABBY, stripes: "charcoal" });
    sheet.write("new!", 336, 140, 60, "red", { align: "center", tilt: -0.04 });
  },
  pizza: (sheet) => {
    sheet.sides([[176, 92], [508, 84], [516, 300], [170, 306]], "tan", { edge: "brown", press: 1, width: 11 });
    sheet.write("1 left", 342, 226, 92, "red", { align: "center", tilt: -0.03 });
    sheet.sides([[170, 306], [516, 300], [566, 428], [122, 434]], "cream", { edge: "brown", press: 1, width: 11 }).sides([[122, 434], [566, 428], [562, 466], [128, 472]], "tan", { edge: "brown", press: 1, width: 11 });
    sheet.shape([[266, 326], [430, 322], [350, 420]], "yellow", solid("orange", 10)).line([[258, 326], [346, 316], [440, 322]], "brown", 26, 1);
    for (const [x, y] of [[312, 350], [384, 348], [350, 384]] as const) sheet.ball(x, y, 15, 11, "red", { edge: "ember", press: 1, isLoose: false });
    duck(sheet, 640, 412, 50, { way: -1, mood: "oh" });
  },
  horse: (sheet) => {
    sheet.within(326, 446, 0.92, () => unicorn(sheet));
    duck(sheet, 66, 402, 50, { way: -1 });
    lemon(sheet, 172, 362, 27);
    for (const [x, y, size] of [[534, 432, 40], [612, 441, 24], [660, 448, 13]] as const) potato(sheet, x, y, size);
    sheet.write("more?", 28, 316, 56, "red", { tilt: -0.08 });
  },
  shoes: (sheet) => {
    // Its lid leans on it at the back.
    sheet.sides([[196, 128], [566, 104], [580, 200], [204, 220]], "orange", { edge: "brown", press: 0.7, width: 10 });
    sneaker(sheet, 302, 352, 128);
    sneaker(sheet, 446, 366, 128);
    sheet.sides([[146, 334], [596, 330], [578, 448], [164, 452]], "orange", { edge: "brown", press: 1, width: 11 });
    sheet.line([[562, 340], [600, 366]], "brown", 4).sides([[572, 366], [660, 358], [664, 410], [578, 418]], "white", { press: 1, width: 6 }).write("1 of 1", 620, 402, 34, "red", { align: "center", tilt: -0.08 });
    // Somebody has been out in them.
    for (const [x, y] of [[56, 452], [118, 484]] as const) sheet.ball(x, y, 27, 11, "brown", { edge: "brown", press: 1, isLoose: false }).ball(x - 42, y + 1, 10, 9, "brown", { edge: "brown", press: 1, isLoose: false });
  },
  mug: (sheet) => {
    sheet.line([[472, 224], [566, 214], [582, 300], [474, 344]], "orange", 50, 1).line([[472, 224], [566, 214], [582, 300], [474, 344]], "yellow", 34, 1, 1);
    sheet.shape([[186, 158], [474, 156], [470, 390], [440, 434], [222, 436], [190, 392]], "yellow", solid("orange", 11));
    sheet.shape([[176, 158], [214, 136], [330, 128], [446, 134], [484, 156], [446, 180], [330, 188], [214, 180]], "white", solid("orange")).fill(Sheet.ring(330, 158, 122, 17), "brown", { press: 1 });
    sheet.line([[330, 116], [350, 92], [322, 66], [342, 36], [368, 48]], "pencil", 12, 0.9);
    sheet.write("gm", 332, 366, 216, "red", { align: "center", press: 1, loose: 0 }).write("gm", 335, 367, 216, "red", { align: "center", press: 1, loose: 0 });
    duck(sheet, 92, 402, 52, { way: -1 });
    sheet.write("gm", 62, 306, 70, "blue", { tilt: -0.1 });
  },
  drive: (sheet) => {
    sheet.within(324, 168, 1, () => disk(sheet));
    sheet.sides([[206, 304], [450, 300], [430, 474], [228, 476]], "jade", { edge: "green", press: 1, width: 11 }).sides([[190, 282], [466, 276], [468, 310], [192, 316]], "jade", { edge: "green", press: 1, width: 10 });
    for (const x of [272, 328, 384]) sheet.line([[x, 336], [328 + (x - 328) * 0.86, 450]], "green", 9, 1);
    // What does belong in it.
    sheet.shape([[424, 274], [460, 262], [508, 280], [516, 338], [498, 342], [478, 304], [464, 300], [460, 348], [442, 348], [438, 302]], "yellow", solid("orange", 7));
    sheet.box(364, 34, 146, 132, "butter", { edge: "orange", press: 1, width: 6 }, 0.07);
    for (const [i, word] of ["don’t", "throw", "away"].entries()) for (const loose of [1, 0]) sheet.write(word, 434 - i * 3, 76 + i * 38, 46, "red", { align: "center", tilt: 0.07, press: 1, loose });
    duck(sheet, 598, 404, 56, { mood: "oh" });
  },
  keeper: (sheet) => {
    sheet.within(296, 414, 1, () => {
      const lean = (turn: number, points: readonly Point[]): Point[] => points.map(([x, y]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)]);
      const long = (wide: number): Point[] => [[-wide, 0], [-wide * 0.7, wide * 0.8], [0, wide * 1.08], [wide * 0.7, wide * 0.8], [wide, 0], [wide, -270], [wide * 0.8, -298], [-wide * 0.8, -298], [-wide, -270]];
      // Its cover, swung open, and behind it the stick.
      sheet.shape(lean(0.2, long(54)), "charcoal", solid("black", 11));
      for (const y of [-242, -128]) sheet.line(lean(0.2, [[57, y], [57, y + 38]]), "pencil", 13, 1, 0.5);
      sheet.sides(lean(0.2, [[-38, -276], [38, -276], [38, -128], [-38, -128]]), "black", { edge: "pencil", press: 1, width: 7 });
      sheet.shape(lean(-0.5, long(50)), "silver", solid("pencil", 11));
      for (const x of [-22, 4, 26]) sheet.line(lean(-0.5, [[x, -60], [x - 1, -264]]), "white", 5, 0.8);
      sheet.ball(0, 0, 30, 30, "charcoal", { edge: "pencil", press: 1, width: 10, isLoose: false }).ball(0, 0, 12, 12, "tan", { edge: "black", press: 1, width: 5, isLoose: false });
    });
    for (const loose of [1, 0]) sheet.write("NO", 338, 236, 58, "white", { align: "center", tilt: 0.2, press: 1, loose });
    burglar(sheet, 566, 476, 230, { hat: "blue", arms: [[-0.36, -0.08], [0.24, 0.14]], legs: 0.05 });
    sheet.write("secret", 482, 116, 62, "blue", { tilt: -0.05 }).write("words?", 492, 172, 62, "blue", { tilt: -0.05 });
  },
  cube: (sheet) => {
    for (const x of [92, 566]) sheet.sides([[x, 296], [x + 30, 296], [x + 26, HIGH - 8], [x, HIGH - 8]], "brown", { press: 0.9 });
    // One board, nearly two.
    sheet.sides([[20, 236], [262, 296], [320, 392], [282, 372], [258, 348], [20, 290]], "orange", { edge: "brown", press: 1, width: 10 });
    sheet.sides([[660, 236], [432, 294], [352, 392], [398, 374], [434, 346], [660, 290]], "orange", { edge: "brown", press: 1, width: 10 });
    for (const [from, to] of [[[320, 392], [330, 418]], [[352, 392], [344, 420]], [[296, 350], [282, 372]], [[390, 344], [404, 366]]] as const) sheet.line([from, to], "brown", 8, 1, 1);
    block(sheet, 338, 238, 96);
    duck(sheet, 604, 214, 54, { mood: "worried" });
    sheet.line([[526, 184], [482, 202], [432, 210]], "red", 10, 1, 1);
    drops(sheet, [[610, 124], [642, 146]], 10);
    sheet.write("heavy!", 60, 132, 84, "red", { tilt: -0.06 });
  },
  cap: (sheet) => {
    for (const side of [-1, 1]) sheet.ball(330 + side * 158, 288, 60, 66, "cocoa", solid("black", 10)).ball(330 + side * 160, 290, 34, 40, "peach", solid("cocoa", 6));
    sheet.shape([[184, 290], [204, 190], [276, 148], [384, 148], [456, 190], [476, 290], [448, 394], [376, 442], [284, 442], [212, 394]], "cocoa", solid("black", 11));
    sheet.shape([[232, 262], [266, 216], [318, 224], [330, 240], [342, 224], [394, 216], [428, 262], [416, 318], [440, 360], [400, 410], [330, 424], [260, 410], [220, 360], [244, 318]], "peach", solid("brown", 7));
    for (const side of [-1, 1]) sheet.dot(330 + side * 48, 280, 25).dot(330 + side * 48 - 7, 272, 9, "white").dot(330 + side * 12, 326, 9, "brown");
    sheet.line([[262, 352], [294, 380], [330, 388], [366, 380], [398, 352]], "brown", 10, 1, 1);
    sheet.shape([[196, 152], [180, 92], [236, 50], [330, 36], [424, 50], [480, 92], [464, 152], [330, 140]], "white", solid("pencil", 10));
    sheet.shape([[204, 134], [330, 120], [456, 134], [458, 170], [330, 158], [202, 170]], "charcoal", { ...solid("black", 8) });
    sheet.shape([[208, 168], [330, 158], [452, 168], [436, 200], [330, 214], [224, 200]], "black", { ...solid("black", 8), press: 1 });
    sheet.line([[330, 66], [330, 114]], "orange", 11, 1, 0.6).line([[304, 96], [314, 112], [330, 117], [346, 112], [356, 96]], "orange", 10, 1, 0.6).line([[314, 78], [346, 78]], "orange", 8, 1, 0.6).ball(330, 60, 8, 8, "white", { edge: "orange", press: 1, width: 7, isLoose: false });
    duck(sheet, 588, 414, 52);
    // A paper boat, for whoever has no cap.
    sheet.sides([[518, 362], [592, 356], [578, 340], [560, 340], [552, 312], [538, 344], [522, 346]], "white", { edge: "pencil", press: 1, width: 5 });
    sheet.write("captain!", 500, 196, 48, "blue", { tilt: -0.06 });
  },

  me: (sheet) => {
    sheet.line([[330, 58], [322, 26], [340, 14]], "brown", 9);
    sheet.shape(Sheet.ring(330, 244, 184, 184, 0, 36), "brown", solid("brown", 14)).shape(Sheet.ring(330, 244, 158, 158, 0, 36), "ice", { ...solid("white", 8), press: 1 });
    sheet.ball(330, 262, 104, 106, "peach", solid("brown", 9));
    for (let i = 0; i < 9; i++) {
      const angle = Math.PI * (1.06 + i * 0.11);
      sheet.line([[330 + Math.cos(angle) * 92, 262 + Math.sin(angle) * 92], [330 + Math.cos(angle) * 132, 262 + Math.sin(angle) * 128]], "brown", 17, 1, 1);
    }
    face(sheet, 330, 252, 84, "pleased");
    duck(sheet, 596, 406, 56);
    sheet.write("me", 538, 196, 96, "red", { tilt: -0.05 });
  },
  fox: masked("fox", 290, 240, 176, (sheet) => {
    sheet.line([[534, 452], [532, 260]], "brown", 10).box(484, 190, 116, 74, "white", { press: 1, width: 7 }, -0.04).write("NO", 542, 248, 62, "red", { align: "center", tilt: -0.04, press: 1 });
    duckWearing(sheet, "fox", 606, 420, 54);
  }),
  glasses: masked("glasses", 322, 156, 260, (sheet) => {
    duckWearing(sheet, "glasses", 494, 416, 78, -1);
    cat(sheet, 176, 366, 96, "orange", { stripes: true, tail: -1 });
    mask(sheet, "glasses", 170, 362, 52);
  }),
  squares: (sheet) => {
    // It hangs in a museum now, on the blue that they all have.
    sheet.sides([[128, 24], [530, 24], [530, 402], [128, 402]], "slate", { edge: "yellow", press: 1, width: 26 });
    mask(sheet, "squares", 329, 214, 186);
    duck(sheet, 610, 408, 50);
    sheet.write("free", 560, 150, 58, "red", { tilt: -0.05 });
  },
  toad: masked("toad", 290, 272, 254, (sheet) => {
    sheet.write("croak", 60, 86, 84, "green", { tilt: -0.06 });
    duck(sheet, 598, 420, 50, { mood: "pleased" });
    sheet.write("croak", 534, 240, 50, "orange", { tilt: -0.06 });
  }),
  ghost: (sheet) => {
    sheet.fill(Sheet.ring(306, 224, 210, 196), "violet", { press: 1 });
    mask(sheet, "ghost", 306, 226, 166);
    duckWearing(sheet, "ghost", 590, 410, 58);
    sheet.write("boo", 548, 288, 74, "purple", { tilt: -0.08 });
  },
  cow: (sheet) => {
    sheet.shape([[104, 40], [496, 36], [516, 60], [518, 384], [494, 406], [106, 408], [84, 386], [82, 62]], "charcoal", solid("charcoal", 10));
    mask(sheet, "cow", 300, 226, 186);
    duckWearing(sheet, "cow", 604, 412, 58);
    sheet.write("moo", 536, 288, 74, "red", { tilt: -0.08 });
  },
  nobody: (sheet) => {
    mask(sheet, "nobody", 300, 238, 182);
    // Whoever stands before it.
    sheet.within(312, 262, 1, () => {
      sheet.sides([[-52, -4], [-92, 14], [-50, 32]], "orange", { edge: "red", press: 1, width: 7 }).ball(0, 0, 54, 54, "yellow", solid("orange", 8)).dot(-18, -12, 17);
    });
    duck(sheet, 596, 408, 60);
    sheet.write("me?", 538, 278, 80, "red", { tilt: -0.08 });
  },
};

/** With a line round it, or, where there is room beside it, on a floor from edge to edge. */
export function drawToy(sheet: Sheet, id: PlaythingId, edges?: { left: number; right: number }): void {
  floor(sheet, edges?.left ?? 4, edges?.right ?? WIDE - 4);
  DRAWINGS[id](sheet);
  if (!edges) frame(sheet);
}
