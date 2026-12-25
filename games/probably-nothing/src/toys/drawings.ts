import { PICTURE } from "../collapse/drawings.ts";
import { arrow, bobbleHat, cat, cloud, cornerSun, dashes, drops, duck, face, ground, hamster, house, person, wobbles } from "../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../collapse/wax.ts";
import { childWearing, duckWearing, eyes, flower, LOOSE_SQUARE, mask, MASK_PICTURES, pillowcase, rosy } from "./drawn-masks.ts";
import type { MaskId, PlaythingId } from "./masks.ts";
import type { Plaything } from "./plaything.ts";

type Draw = (sheet: Sheet) => void;

const { width: WIDE, height: HIGH } = PICTURE;

/** Some are gone round, and some run off the paper. */
function frame(sheet: Sheet): void {
  sheet.line([[1, 1], [WIDE - 1, 2]], "black", 5).line([[WIDE - 1, 1], [WIDE - 2, HIGH - 1]], "black", 5).line([[WIDE - 1, HIGH - 2], [1, HIGH - 1]], "black", 5).line([[1, HIGH - 1], [2, 1]], "black", 5);
}
/** Moves points to where a thing is, turned as it is. */
const turned = (x: number, y: number, turn: number) => (points: readonly Point[]): Point[] => points.map(([dx, dy]) => [x + dx * Math.cos(turn) - dy * Math.sin(turn), y + dx * Math.sin(turn) + dy * Math.cos(turn)]);
const smiling = (sheet: Sheet, x: number, y: number, size: number, cheeks = true): void => face(sheet, x, y, size, "pleased", { cheeks });

/** Stood up as if a foot were in it, toe to the right, about 320 long and 320 high. */
function sock(sheet: Sheet): void {
  sheet.shape([[-74, -190], [58, -196], [62, -40], [110, -16], [196, -14], [246, 24], [246, 84], [204, 114], [-30, 116], [-92, 88], [-88, -20]], "grey", { edge: "pencil", press: 0.42, width: 13, isLoose: false });
  sheet.shape([[-88, -6], [-34, 26], [2, 114], [-34, 116], [-94, 90]], "red", { edge: "red", press: 0.95, width: 9 });
  for (const y of [-182, -158]) sheet.line([[-74, y], [58, y - 5]], "red", 15, 0.95);
}
function miniSock(sheet: Sheet, x: number, y: number, size: number, turn: number): void {
  const at = turned(x, y, turn);
  const by = (points: readonly Point[]) => at(points.map(([dx, dy]) => [dx * size, dy * size]));
  sheet.shape(by([[-0.4, -1], [0.26, -1], [0.3, -0.2], [1, -0.1], [1.1, 0.4], [0.8, 0.56], [-0.3, 0.56], [-0.5, 0.2]]), "grey", { edge: "pencil", press: 0.5, width: 6 });
  sheet.fill(by([[-0.46, 0], [-0.1, 0.1], [0.06, 0.54], [-0.3, 0.56], [-0.52, 0.3]]), "red", { press: 1, width: 7, gap: 5 }).line(by([[-0.38, -0.88], [0.24, -0.88]]), "red", 7, 1);
}
/** One big shoe for a left foot, toe to the left. */
function shoe(sheet: Sheet, x: number, y: number, size: number, body: readonly Color[], trim: Color, heel: readonly Color[] = []): void {
  sheet.within(x, y, size / 100, () => {
    const upper: Point[] = [[-108, 20], [-104, -14], [-64, -36], [-22, -48], [10, -98], [84, -102], [96, 22]];
    for (const [i, color] of body.entries()) sheet.fill(upper, color, { press: i ? 0.4 : 0.9, lean: i ? 0.5 : -0.6 });
    for (const [i, color] of heel.entries()) sheet.fill([[-6, 20], [6, -90], [84, -102], [96, 22]], color, { press: i ? 0.4 : 1, lean: i ? 0.5 : -0.6 });
    sheet.line([...upper, upper[0]!], trim, 10);
    sheet.shape([[-120, 18], [104, 18], [106, 46], [-108, 50]], "white", { edge: trim, press: 1, width: 9, isLoose: false });
    sheet.shape([[6, -96], [40, -116], [88, -104], [78, -82], [34, -80]], trim, { edge: trim, press: 0.6, width: 7 });
    for (const [dx, dy] of [[-20, -44], [0, -66], [16, -88]] as const) sheet.line([[dx - 16, dy], [dx + 22, dy + 14]], "white", 9, 1);
    eyes(sheet, -48, -14, 20, 14, { look: 0.4 });
    sheet.line([[-62, 6], [-48, 12], [-34, 5]], "black", 6, 1, 1);
  });
}
function biscuit(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.ball(x, y, size, size * 0.96, "tan", { edge: "brown", press: 0.85 });
  smiling(sheet, x, y - size * 0.1, size * 0.7, false);
}
const key = (sheet: Sheet, x: number, y: number, size: number, color: Color): void => {
  sheet.line([[x, y], [x, y - size]], color, size * 0.2, 1, 1).line([[x, y - size * 0.02], [x + size * 0.34, y]], color, size * 0.17, 1, 1).line([[x, y - size * 0.3], [x + size * 0.28, y - size * 0.3]], color, size * 0.17, 1, 1);
  sheet.ball(x, y - size * 1.26, size * 0.32, size * 0.32, "white", { edge: color, width: size * 0.2, press: 1, isLoose: false });
};
const note = (sheet: Sheet, x: number, y: number, size: number, color: Color): void => {
  sheet.line([[x + size * 0.3, y], [x + size * 0.34, y - size * 1.5], [x + size * 1.1, y - size * 1.7], [x + size * 1.06, y - size * 0.2]], color, size * 0.2, 1, 1).dot(x, y, size * 0.34, color).dot(x + size * 0.76, y - size * 0.16, size * 0.34, color);
};
function sponge(sheet: Sheet, x: number, y: number, size: number, isJumping: boolean): void {
  sheet.within(x, y, size / 100, () => {
    for (const side of [-1, 1]) {
      if (isJumping) sheet.line([[side * 70, 60], [side * 150, 96], [side * 104, 150], [side * 168, 190]], "green", 26, 1).line([[side * 84, 10], [side * 160, -44]], "green", 22, 1);
      else sheet.shape([[side * 64, 20], [side * 130, 32], [side * 146, 88], [side * 74, 96]], "lime", { edge: "green", press: 0.9, width: 11 }).line([[side * 62, 100], [side * 150, 100]], "green", 20, 1);
    }
    MASK_PICTURES.toad(sheet);
  });
}

function star(x: number, y: number, size: number): Point[] {
  return Array.from({ length: 10 }, (_, i) => [x + Math.sin((i / 10) * Math.PI * 2) * size * (i % 2 ? 0.45 : 1), y - Math.cos((i / 10) * Math.PI * 2) * size * (i % 2 ? 0.45 : 1)]);
}
function bubble(x: number, y: number): Point[] {
  return Array.from({ length: 16 }, (_, i) => [x + Math.cos((i / 16) * Math.PI * 2) * 100 * (i % 2 ? 1.02 : 0.92), y + Math.sin((i / 16) * Math.PI * 2) * 70 * (i % 2 ? 1.04 : 0.9)]);
}

const DRAWINGS: Record<PlaythingId | "slot", Draw> = {
  /** He is finished. All the others are the same, so they can wait. */
  sock: (sheet) => {
    ground(sheet, 440, "yellow", null);
    for (let row = 0; row < 7; row++) for (let k = 0; k <= row; k++) miniSock(sheet, 552 + (k - row / 2) * 52 + (sheet.random.next() - 0.5) * 12, 118 + row * 52, 33, (sheet.random.next() - 0.5) * 0.9);
    sheet.write("all the same", 540, 50, 44, "blue", { align: "center", tilt: 0.03 });
    sheet.within(118, 330, 1, () => {
      sock(sheet);
      eyes(sheet, -8, -92, 30, 21, { look: 0.7, up: -0.5 });
      sheet.line([[-40, -44], [-18, -30], [8, -30], [30, -46]], "black", 9, 0.95, 1);
      rosy(sheet, -8, -58, 48, 12);
      // Somebody lives there.
      sheet.ball(198, 38, 42, 32, "black", { press: 1, isLoose: false });
      // Dressed for it.
      sheet.shape([[172, 48], [170, -44], [184, -62], [212, -62], [226, -44], [224, 48]], "peach", { edge: "black", press: 1, width: 8, isLoose: false });
      sheet.line([[174, 14], [146, -4], [134, -34]], "black", 7).line([[224, 14], [252, -4], [262, -34]], "black", 7);
      eyes(sheet, 198, -20, 12, 10);
      sheet.line([[188, 4], [198, 10], [208, 4]], "black", 5, 1, 0.5);
      bobbleHat(sheet, 198, -42, 40, "blue", "yellow");
      wobbles(sheet, 276, -44, 26, 1);
      wobbles(sheet, 122, -44, 26, -1);
    });
    sheet.write("hallo", 228, 186, 66, "red", { tilt: -0.1 });
    frame(sheet);
  },

  /** For when the first story isn't told. */
  slot: (sheet) => {
    ground(sheet, 440, "sky", null);
    sheet.within(170, 316, 1.12, () => {
      sock(sheet);
      eyes(sheet, -8, -92, 30, 21, { look: 0.8, up: -0.5 });
      rosy(sheet, -8, -58, 48, 12);
      sheet.ball(196, 26, 40, 15, "black", { press: 1, isLoose: false }, 0.12);
      sheet.ball(200, -18, 40, 40, "orange", { edge: "red", press: 0.95, width: 10, isLoose: false });
      for (const [x, y] of [[188, -30], [212, -30], [188, -6], [212, -6]] as const) sheet.dot(x, y, 7);
    });
    sheet.write("hic!", 300, 160, 78, "red", { tilt: -0.12 });
    dashes(sheet, [[496, 150], [592, 146], [596, 256], [640, 270], [656, 330], [620, 372], [506, 374], [474, 330], [490, 270], [496, 150]], "purple", { width: 9, long: 18, gap: 13 });
    sheet.write("?", 566, 326, 150, "purple", { align: "center" });
    sheet.write("the other one", 556, 118, 40, "purple", { align: "center", tilt: -0.04 });
    frame(sheet);
  },

  /** Nobody in it is sure, not even the chair. */
  fox: (sheet) => {
    ground(sheet, 448, "tan", null);
    // The lamp, which bends down to ask.
    sheet.line([[420, -4], [430, 40], [470, 62]], "black", 7);
    sheet.sides([[430, 66], [512, 40], [566, 130], [412, 158]], "red", { press: 0.95, width: 10 });
    sheet.fill([[418, 160], [566, 134], [640, 250], [390, 270]], "yellow", { press: 0.35, gap: 12 });
    eyes(sheet, 488, 108, 25, 15, { look: -0.9, up: -0.5 });
    // The chair.
    sheet.sides([[548, 254], [642, 246], [646, 372], [552, 376]], "blue", { press: 0.9, width: 10 }).sides([[516, 372], [646, 368], [650, 394], [512, 398]], "blue", { press: 0.9, width: 9 });
    for (const x of [526, 634]) sheet.line([[x, 396], [x, 474]], "blue", 14, 0.95);
    eyes(sheet, 598, 302, 22, 15, { look: -0.9 });
    sheet.line([[580, 340], [596, 334], [612, 342]], "black", 7);
    duckWearing(sheet, "fox", 446, 424, 64);
    childWearing(sheet, "fox", 214, 494, 356, { top: "lime", arms: [[-0.25, 0.03], [0.27, -0.05]] });
    for (const [x, y, size, color, tilt] of [[556, 62, 58, "red", 0.1], [340, 330, 52, "orange", -0.08], [540, 234, 46, "blue", 0.03], [12, 92, 78, "purple", -0.14]] as const) sheet.write("sure?", x, y, size, color, { tilt });
    frame(sheet);
  },

  /** One may see the biscuits, but that is all. */
  safe: (sheet) => {
    ground(sheet, 460);
    for (const x of [276, 598]) sheet.box(x, 440, 44, 34, "brown", { edge: "brown", press: 0.9 });
    sheet.sides([[240, 126], [656, 118], [660, 446], [242, 452]], "tan", { edge: "brown", press: 0.62, width: 15, lean: 0.1 });
    sheet.sides([[266, 150], [606, 146], [610, 422], [268, 428]], "peach", { edge: "brown", press: 0.55, width: 9 });
    for (const y of [180, 380]) sheet.box(612, y, 26, 40, "grey", { edge: "pencil", press: 0.5, width: 7 });
    // It is only cardboard, so one can see them in there.
    for (const [x, y] of [[312, 384], [380, 390], [500, 390], [568, 384], [346, 336], [534, 336], [440, 392]] as const) biscuit(sheet, x, y, 32);
    for (const [x, y, size, color] of [[352, 224, 42, "red"], [528, 220, 42, "yellow"], [440, 298, 34, "blue"]] as const) {
      sheet.ball(x, y, size, size, color, { press: 0.95, width: 10, isLoose: false }).dot(x, y - 8, 15).line([[x, y - 4], [x, y + 20]], "black", 15, 1);
    }
    sheet.shape([[454, 124], [470, 66], [540, 48], [596, 78], [606, 122]], "orange", { edge: "brown", press: 0.85, isLoose: false }).line([[592, 114], [620, 110], [632, 84]], "orange", 14, 1);
    cat(sheet, 448, 88, 68, "orange", { mood: "asleep", stripes: true, body: false });
    sheet.write("z", 400, 52, 40, "purple", { tilt: -0.1 }).write("Z", 372, 40, 54, "purple", { tilt: 0.08 });
    person(sheet, 104, 496, 232, { top: "red", mood: "pleased", arms: [[-0.24, 0.16], [0.24, -0.52]] });
    key(sheet, 162, 232, 62, "red");
    // It has the other one, and it has heard the question.
    duck(sheet, 250, 448, 56, { mood: "smug" });
    key(sheet, 304, 428, 48, "yellow");
    sheet.write("no", 172, 366, 62, "orange", { tilt: -0.1, press: 1 });
    sheet.write("pleese", 16, 124, 60, "red", { tilt: -0.1 });
    frame(sheet);
  },

  /** With one wing it can only be done in a circle. */
  horse: (sheet) => {
    ground(sheet, 474);
    house(sheet, 62, 478, 62);
    cloud(sheet, 70, 84, 46);
    dashes(sheet, Array.from({ length: 23 }, (_, i): Point => [366 + Math.cos(2.5 + i * 0.235) * 262, 250 + Math.sin(2.5 + i * 0.235) * 196]), "sky", { width: 10, long: 18, gap: 14 });
    const at = turned(352, 262, -0.2);
    const line = (points: readonly Point[], color: Color, width: number) => sheet.line(at(points), color, width, 0.95);
    // Wool: rust, mustard and the green of the sea, each out of two crayons.
    const curl = ([x, y]: Point, size: number, i: number) => {
      const [under, over] = ([["orange", "brown"], ["yellow", "tan"], ["green", "sky"]] as const)[i % 3]!;
      const round: Point[] = Array.from({ length: 15 }, (_, step) => [x + Math.cos(i + step * 0.85) * size * (1 - step * 0.055), y + Math.sin(i + step * 0.85) * size * (1 - step * 0.055)]);
      sheet.line(round, under, 14, 1, 1.5).line(round.slice(0, 12), over, 6, 0.8, 1.5);
    };
    // Four legs, of four lengths.
    for (const [x, long] of [[-74, 62], [-30, 80], [44, 58], [92, 74]] as const) sheet.shape(at([[x - 19, 66], [x + 19, 66], [x + 20, 70 + long], [x - 20, 72 + long]]), "tan", { edge: "brown", press: 0.6, width: 10, isLoose: false });
    // Behind, hair. In front, more hair.
    for (const [i, [x, y]] of ([[142, -28], [176, -46], [208, -26], [222, 12], [212, 50], [230, 84], [214, 116]] as const).entries()) curl(at([[x, y]])[0]!, 31, i);
    sheet.shape(at([[-104, -10], [-60, -58], [40, -66], [124, -40], [146, 24], [112, 84], [0, 100], [-86, 78], [-116, 32]]), "tan", { edge: "brown", press: 0.55, width: 12, isLoose: false });
    // The one that got finished.
    sheet.sides(at([[24, 14], [12, -112], [58, -88], [84, -136], [104, -84], [148, -104], [124, 6]]), "white", { edge: "brown", press: 1, width: 10 });
    for (const x of [48, 74, 100]) line([[x, 0], [x + 4, -64]], "brown", 6);
    sheet.shape(at([[-190, -70], [-150, -110], [-90, -108], [-66, -56], [-88, 0], [-150, 14], [-204, -4], [-214, -40]]), "tan", { edge: "brown", press: 0.55, width: 12, isLoose: false });
    const [[ex, ey]] = at([[-152, -48]]) as [Point];
    sheet.ball(ex, ey, 23, 25, "white", { press: 1, isLoose: false }).dot(ex - 6, ey + 4, 15).dot(ex - 11, ey - 3, 5, "white");
    line([[-204, -6], [-186, 0], [-166, -8]], "black", 8);
    for (const [x, y] of [[-122, -18], [-108, -26], [-112, -8]] as const) sheet.dot(...at([[x, y]])[0]!, 4, "brown");
    sheet.sides(at([[-172, -104], [-176, -198], [-132, -108]]), "yellow", { edge: "brown", press: 0.95, width: 10 });
    sheet.flat(at([[-190, -122], [-120, -126], [-120, -106], [-188, -102]]), "#e9d9ac", 0.95);
    for (const [i, [x, y]] of ([[-122, -122], [-90, -132], [-58, -118], [-108, -92], [-34, -90], [-74, -86], [-20, -56], [-56, -50], [-34, -18], [-66, -12], [-40, 20], [-22, 50], [-52, 56], [-34, 88]] as const).entries()) curl(at([[x, y]])[0]!, 36, i);
    // What was in there.
    duck(sheet, 590, 404, 44, { mood: "oh" });
    for (const x of [566, 594, 622]) sheet.line([[x, 340], [x + 2, 314]], "orange", 6);
    sheet.shape([[430, 442], [464, 426], [470, 452]], "orange", { edge: "red", press: 1, width: 6 }).line([[466, 436], [488, 424]], "green", 8);
    sheet.write("weeee", 500, 74, 70, "red", { tilt: 0.16 });
    frame(sheet);
  },

  /** The photograph on the wall, the first one with all three. */
  shoes: (sheet) => {
    sheet.fill([[0, 0], [WIDE, 0], [WIDE, HIGH], [0, HIGH]], "ice", { press: 0.72, lean: 1.5, gap: 9, width: 13 });
    const at = turned(340, 262, -0.035);
    sheet.flat(at([[-318, -196], [318, -196], [318, 196], [-318, 196]]), "#fbf4e2");
    sheet.sides(at([[-318, -196], [318, -196], [318, 196], [-318, 196]]), "yellow", { edge: "orange", press: 0, width: 27 });
    sheet.line([[330, 58], [342, 14], [362, 56]], "brown", 5).dot(342, 12, 8, "red");
    sheet.line([[40, 410], [330, 402], [640, 388]], "tan", 20, 0.8);
    shoe(sheet, 178, 288, 108, ["orange"], "brown");
    shoe(sheet, 510, 280, 108, ["green", "sky"], "blue");
    // Half and half. Nobody can say who it takes after.
    shoe(sheet, 342, 368, 62, ["orange"], "brown", ["green", "sky"]);
    for (const [x, y, size] of [[336, 268, 1], [366, 222, 0.7]] as const) sheet.shape([[x, y + 18 * size], [x - 24 * size, y - 6 * size], [x - 13 * size, y - 22 * size], [x, y - 10 * size], [x + 13 * size, y - 22 * size], [x + 24 * size, y - 6 * size]], "red", { edge: "red", press: 1, width: 6, isLoose: false });
    for (const [x, y] of [[176, 146], [500, 130], [462, 428]] as const) sheet.write("left", x, y, 46, "blue", { align: "center", tilt: -0.04 });
  },

  /** They look good on everybody but one. */
  glasses: (sheet) => {
    ground(sheet, 444);
    sheet.shape([[600, 16], [544, 28], [508, 78], [516, 136], [560, 170], [612, 166], [572, 134], [558, 92], [570, 50]], "yellow", { edge: "orange", press: 0.95, width: 11, isLoose: false });
    mask(sheet, "glasses", 536, 86, 50);
    house(sheet, 580, 456, 158, { wall: "pink", roof: "blue" });
    mask(sheet, "glasses", 580, 374, 52);
    duck(sheet, 128, 398, 84);
    mask(sheet, "glasses", 70, 342, 44);
    // It was only holding still because it was asleep.
    sheet.shape([[258, 330], [230, 420], [244, 486], [398, 486], [412, 420], [384, 330]], "orange", { edge: "brown", press: 0.75, width: 13, isLoose: false });
    cat(sheet, 322, 262, 236, "orange", { stripes: true, body: false });
    sheet.fill([[226, 214], [418, 214], [404, 340], [244, 340]], "orange", { press: 1 }).fill([[226, 214], [418, 214], [404, 340], [244, 340]], "orange", { press: 1, lean: 0.5 });
    sheet.dot(322, 284, 12, "pink").line([[276, 330], [298, 314], [322, 310], [346, 314], [368, 330]], "black", 12, 1, 1);
    for (const side of [-1, 1]) for (const up of [0, 20]) sheet.line([[322 + side * 66, 296 + up * 0.4], [322 + side * 150, 284 + up * 1.6]], "black", 6);
    mask(sheet, "glasses", 322, 232, 104);
    sheet.line([[222, 152], [296, 182]], "black", 17, 1).line([[422, 150], [350, 182]], "black", 17, 1);
    sheet.write("nice", 24, 262, 50, "blue", { tilt: -0.05 }).write("nice", 592, 236, 50, "blue", { tilt: 0.05 }).write("NO", 60, 128, 122, "red", { tilt: -0.1, press: 1 });
    frame(sheet);
  },

  /** Ask it for a number. */
  wool: (sheet) => {
    const loops = (count: number, wide: number, high: number, from: number): Point[] => Array.from({ length: count }, (_, i) => [312 + Math.cos(from + i * 0.83) * wide * (0.55 + 0.45 * Math.sin(i * 0.37)), 236 + Math.sin(from + i * 0.83) * high * (0.6 + 0.4 * Math.cos(i * 0.29))]);
    sheet.line(loops(84, 262, 206, 0), "orange", 13, 0.95, 4).line(loops(60, 250, 200, 2), "red", 7, 0.8, 4).line(loops(70, 256, 214, 4), "orange", 12, 0.95, 4);
    sheet.line([[520, 330], [600, 380], [560, 450], [650, 470], [690, 440]], "orange", 13, 0.95);
    // In the middle of it, and quite sure that this was the plan.
    sheet.flat([[210, 140], [216, 70], [276, 112], [352, 110], [410, 66], [420, 150], [414, 220], [380, 284], [250, 284], [212, 222]], "#fbf4e2");
    cat(sheet, 314, 196, 210, "purple", { body: false, mood: "smug" });
    rosy(sheet, 314, 236, 78, 15);
    for (const side of [-1, 1]) sheet.shape([[314 + side * 40, 330], [314 + side * 44, 296], [314 + side * 84, 292], [314 + side * 94, 330], [314 + side * 66, 346]], "purple", { edge: "purple", press: 0.9 });
    sheet.line([[208, 160], [250, 130], [318, 112], [392, 124], [424, 160]], "orange", 13, 1).line([[232, 320], [320, 342], [420, 316]], "orange", 13, 1);
    // Everything that came out so far.
    for (const [text, x, y, size, color, tilt] of [["7", 46, 90, 84, "red", -0.3], ["3", 588, 96, 92, "blue", 0.3], ["41", 22, 250, 70, "green", 0.2], ["0", 610, 220, 80, "purple", -0.2], ["9", 72, 392, 86, "blue", 0.35], ["1", 560, 330, 74, "red", 0.1], ["6", 142, 492, 76, "green", -0.4], ["22", 470, 488, 70, "blue", 0.12]] as const) sheet.write(text, x, y, size, color, { tilt, press: 1 });
    sheet.write("a millionty", 236, 480, 50, "red", { tilt: -0.05 });
  },

  /** It hasn't noticed, or it has, and doesn't mind. */
  scout: (sheet) => {
    cornerSun(sheet, 4, 2, 70);
    ground(sheet, 446);
    for (const x of [178, 270, 442, 530]) sheet.box(x, 396, 48, 58, "brown", { edge: "brown", press: 0.85 });
    sheet.shape([[62, 288], [84, 226], [160, 206], [232, 222], [330, 212], [500, 214], [586, 262], [606, 340], [576, 412], [420, 424], [210, 422], [118, 400], [72, 358]], "tan", { edge: "brown", press: 0.92, width: 14, isLoose: false });
    // Fur, but not all of it. It took ages.
    for (const [x, y] of [[330, 280], [380, 330], [440, 270], [500, 320], [540, 370], [420, 380], [350, 380], [300, 340]] as const) sheet.line([[x, y], [x + 15, y + 7]], "brown", 6).line([[x + 6, y + 14], [x + 21, y + 21]], "brown", 6);
    for (const x of [106, 184]) sheet.dot(x, 280, 14).dot(x - 5, 275, 4, "white").line([[x - 18, 262], [x, 256], [x + 18, 262]], "brown", 6, 0.9, 1);
    sheet.ball(136, 324, 34, 21, "brown", { edge: "brown", press: 0.95, isLoose: false }).line([[104, 356], [122, 366], [138, 360], [154, 366], [174, 354]], "black", 9);
    rosy(sheet, 144, 336, 66, 13);
    sheet.shape([[206, 222], [252, 226], [262, 392], [214, 398], [228, 320]], "red", { edge: "red", press: 1, width: 8 }).shape([[220, 392], [270, 388], [282, 438], [228, 444]], "red", { edge: "red", press: 1, width: 8 });
    sheet.shape([[42, 218], [150, 196], [262, 206], [258, 226], [150, 220], [50, 236]], "green", { press: 1, width: 9, isLoose: false }).shape([[92, 206], [104, 146], [148, 160], [190, 142], [210, 204]], "green", { press: 1, width: 9, isLoose: false });
    // Whoever else needed to sit down.
    duck(sheet, 160, 122, 30);
    cat(sheet, 356, 148, 80, "orange", { stripes: true });
    hamster(sheet, 480, 172, 44, "pink");
    sheet.write("chair", 412, 82, 74, "red", { tilt: -0.03 });
    arrow(sheet, [[552, 72], [612, 124], [576, 214]], "red", 7);
    sheet.write("hm.", 14, 408, 50, "brown", { tilt: -0.05 });
    frame(sheet);
  },

  /** Everybody says it. One of them has just come home. */
  mug: (sheet) => {
    ground(sheet, 456, "red", null);
    cornerSun(sheet, 676, 2, 112);
    // The stove.
    sheet.box(18, 212, 154, 240, "pink", { edge: "red", press: 0.85, width: 12 }).box(64, -10, 44, 216, "grey", { edge: "pencil", press: 0.4, width: 9 });
    sheet.sides([[42, 330], [148, 330], [148, 420], [42, 420]], "black", { press: 0.9 });
    sheet.sides([[52, 416], [66, 360], [82, 392], [98, 344], [112, 390], [130, 362], [140, 416]], "yellow", { edge: "red", press: 1, width: 8 });
    smiling(sheet, 94, 264, 52);
    const gown: Point[] = [[280, 330], [372, 330], [408, 452], [246, 452]];
    person(sheet, 326, 494, 262, { top: "sky", mood: "asleep", arms: [[-0.3, -0.5], [0.3, -0.5]] });
    sheet.fill(gown, "white", { press: 0 });
    for (const x of [306, 326, 346]) sheet.dot(x, 366 + Math.abs(x - 326) * 0.6, 7, "yellow");
    // It is nearly as big as whoever holds it.
    sheet.line([[442, 100], [500, 96], [506, 168], [440, 184]], "orange", 34, 1).line([[442, 100], [500, 96], [506, 168], [440, 184]], "yellow", 19, 1, 1);
    sheet.shape([[210, 66], [444, 62], [440, 212], [400, 236], [258, 238], [214, 214]], "yellow", { edge: "orange", press: 0.95, width: 13, isLoose: false });
    sheet.ball(328, 64, 118, 17, "brown", { edge: "orange", press: 0.95, width: 11, isLoose: false });
    sheet.write("gm", 328, 142, 96, "red", { align: "center", press: 1 }).write("gm", 330, 142, 96, "red", { align: "center", press: 1, loose: 0 });
    for (const side of [-1, 1]) sheet.line([[328 + side * 44 - 16, 178], [328 + side * 44, 188], [328 + side * 44 + 16, 178]], "black", 8, 1, 1);
    sheet.line([[314, 200], [328, 208], [342, 200]], "black", 8, 1, 1);
    rosy(sheet, 328, 200, 74, 15);
    for (const x of [270, 330, 388]) sheet.line([[x, 38], [x - 12, 18], [x + 8, 0], [x - 4, -20]], "sky", 9, 0.9);
    duck(sheet, 560, 420, 62);
    sheet.write("gm", 178, 306, 60, "purple", { tilt: -0.1 }).write("gm", 506, 226, 66, "orange", { tilt: 0.08 }).write("gm", 428, 344, 60, "blue", { tilt: -0.05 });
    cat(sheet, 648, 300, 48, "grey", { mood: "asleep", tail: -1 });
    sheet.write("gn", 604, 256, 40, "purple");
    frame(sheet);
  },

  /** It was none of them. */
  nobody: (sheet) => {
    // The road goes away over the hill, and so does the row.
    sheet.fill([[0, 300], [260, 214], [480, 190], [WIDE, 182], [WIDE, HIGH], [0, HIGH]], "lime", { press: 0.62, lean: 0.05, gap: 9, width: 13 });
    cornerSun(sheet, 676, 2, 74);
    const row: readonly [x: number, foot: number, size: number, top: Color][] = [[340, 252, 84, "purple"], [436, 290, 124, "orange"], [572, 356, 190, "blue"]];
    for (const [x, foot, size, top] of row) childWearing(sheet, "nobody", x, foot, size, { top, arms: [[-0.24, 0.12], [0.24, 0.12]] });
    duckWearing(sheet, "nobody", 440, 436, 62);
    // Off, with other things to do.
    childWearing(sheet, "nobody", 132, 502, 392, { top: "red", arms: [[-0.24, 0.12], [0.34, -0.04]] });
    wobbles(sheet, 286, 262, 34, 1);
    sheet.write("bye", 248, 92, 98, "red", { tilt: -0.08, press: 1 });
    for (const [x, y, size] of [[334, 146, 28], [430, 138, 36], [556, 130, 44]] as const) sheet.write("not me", x + 6, y, size, "blue", { align: "center", tilt: 0.02 });
    sheet.write("not me ether", 268, 498, 46, "blue", { tilt: -0.02 });
    frame(sheet);
  },

  /** Somebody has to be told, and it is the bin. */
  drive: (sheet) => {
    for (const side of [-1, 1]) {
      const x = side < 0 ? 0 : WIDE;
      sheet.shape([[x, -4], [x - side * 118, -4], [x - side * 96, 130], [x - side * 34, 210], [x - side * 46, 400], [x, 420]], "red", { edge: "red", press: 0.85, width: 10, lean: 1.5 });
      sheet.line([[x - side * 88, 144], [x - side * 30, 200]], "yellow", 13, 1);
    }
    ground(sheet, 452, "purple", null);
    sheet.shape([[106, 398], [120, 372], [280, 384], [448, 370], [466, 400], [452, 446], [286, 434], [118, 450]], "blue", { edge: "blue", press: 0.95, width: 11, isLoose: false });
    for (const [x, y] of [[104, 372], [466, 368], [106, 452], [464, 450]] as const) sheet.ball(x, y, 15, 15, "yellow", { edge: "orange", press: 1 });
    // More tape than box.
    sheet.ball(286, 236, 160, 150, "tan", { edge: "brown", press: 0.9, width: 13, isLoose: false });
    for (const [a, b, c] of [[[134, 190], [280, 150], [430, 184]], [[128, 254], [290, 296], [444, 244]], [[214, 98], [190, 230], [236, 378]], [[372, 106], [390, 240], [346, 374]], [[150, 318], [300, 340], [420, 312]]] as const) sheet.line([a, b, c], "brown", 7, 0.7);
    // Labels, so that it can be read from far away.
    sheet.box(178, 112, 214, 72, "white", { edge: "brown", press: 1, width: 7 }, -0.04).box(144, 258, 284, 62, "white", { edge: "brown", press: 1, width: 7 }, 0.03);
    sheet.write("DO NOT", 286, 176, 72, "red", { align: "center", tilt: -0.04, press: 1 }).write("DO NOT", 287, 176, 72, "red", { align: "center", tilt: -0.04, press: 1, loose: 0 });
    sheet.write("THROW AWAY", 288, 312, 58, "red", { align: "center", tilt: 0.03, press: 1 }).write("THROW AWAY", 289, 312, 58, "red", { align: "center", tilt: 0.03, press: 1, loose: 0 });
    sheet.write("do not throw away", 288, 350, 30, "blue", { align: "center", tilt: -0.03, press: 1 }).write("i said no", 286, 375, 26, "purple", { align: "center", press: 1 });
    sheet.shape([[190, 200], [286, 190], [386, 200], [390, 246], [286, 256], [188, 246]], "black", { press: 0.95, width: 8, isLoose: false });
    eyes(sheet, 288, 222, 42, 24, { look: 0.8, up: -0.1 });
    // A crown, of course.
    sheet.sides([[222, 96], [208, 32], [254, 64], [286, 18], [320, 62], [364, 28], [354, 94]], "yellow", { edge: "orange", press: 1, width: 10 });
    note(sheet, 126, 96, 32, "green");
    note(sheet, 70, 256, 26, "purple");
    sheet.write("la", 120, 160, 40, "green", { tilt: -0.1 });
    // It only asked.
    sheet.sides([[510, 292], [650, 286], [632, 470], [528, 472]], "lime", { edge: "green", press: 0.9, width: 12 }).sides([[496, 268], [662, 262], [664, 292], [498, 298]], "green", { edge: "green", press: 0.9 });
    face(sheet, 578, 364, 62, "worried");
    sheet.write("just a", 520, 184, 44, "green", { tilt: 0.04 }).write("bit?", 542, 232, 54, "green", { tilt: 0.04 });
  },

  /** He can't tell what he can't hear. */
  keeper: (sheet) => {
    ground(sheet, 458, "yellow", null);
    // The telephone, which is lunch.
    sheet.line([[-10, 96], [30, 130], [40, 180]], "black", 8);
    sheet.shape([[28, 130], [66, 106], [100, 170], [112, 252], [82, 334], [38, 350], [20, 326], [48, 256], [44, 188]], "yellow", { edge: "brown", press: 0.95, width: 12, isLoose: false });
    eyes(sheet, 78, 206, 17, 12, { look: 0.9 });
    sheet.ball(84, 254, 13, 16, "red", { width: 6 }).line([[24, 336], [14, 352]], "brown", 12);
    // The window, which is a box.
    sheet.sides([[508, 80], [668, 66], [676, 268], [518, 276]], "tan", { edge: "brown", press: 0.7, width: 12 }).sides([[508, 80], [668, 66], [669, 98], [510, 112]], "blue", { edge: "blue", press: 0.95 });
    eyes(sheet, 590, 162, 32, 21, { look: -0.9 });
    sheet.line([[552, 218], [588, 234], [628, 212]], "red", 13, 1).line([[518, 234], [484, 250], [470, 230]], "brown", 11, 1);
    // Him, with everything shut.
    for (const x of [256, 362]) sheet.shape([[x - 40, 410], [x + 40, 410], [x + 44, 470], [x - 44, 472]], "sky", { edge: "blue", press: 0.95, width: 12, isLoose: false });
    for (const x of [234, 256, 278, 340, 362, 384]) sheet.line([[x - 7, 466], [x + 7, 466]], "white", 7, 1);
    for (const x of [186, 432]) sheet.ball(x, 186, 50, 50, "sky", { edge: "blue", press: 0.95, width: 12, isLoose: false });
    sheet.shape([[184, 280], [206, 196], [270, 156], [350, 156], [414, 196], [434, 280], [426, 376], [386, 428], [232, 430], [192, 378]], "sky", { edge: "blue", press: 0.95, width: 14, isLoose: false });
    sheet.sides([[224, 214], [394, 210], [396, 338], [226, 342]], "ice", { edge: "blue", press: 0.95, width: 11 });
    // Eyes shut too, to be safe.
    for (const x of [272, 348]) sheet.line([[x - 22, 254], [x, 268], [x + 22, 252]], "black", 11, 1, 1);
    sheet.line([[288, 306], [302, 298], [316, 306], [330, 298]], "black", 9, 1, 1);
    rosy(sheet, 310, 296, 62, 14);
    // His arms are too short, so he bends them.
    for (const side of [-1, 1]) {
      const by = (points: readonly Point[]): Point[] => points.map(([dx, dy]) => [309 + dx * side, dy]);
      const arm = by([[112, 366], [166, 330], [172, 270], [136, 214]]);
      sheet.line(arm, "blue", 46, 1, 1).line(arm, "sky", 28, 1, 1).line(arm, "sky", 24, 1, 1);
      const [[px, py]] = by([[126, 194]]) as [Point];
      sheet.ball(px, py, 35, 32, "ice", { edge: "blue", press: 1, width: 10, isLoose: false });
      for (const dx of [-11, 3, 17]) sheet.line([[px + dx * side - 3 * side, py - 20], [px + dx * side - 3 * side, py - 4]], "blue", 6, 1, 0.8);
    }
    sheet.write("la la la", 310, 104, 88, "red", { align: "center", tilt: -0.02 });
    sheet.write("tell me", 10, 84, 46, "brown", { tilt: -0.08 }).write("tell us", 536, 46, 46, "blue", { tilt: 0.04 });
    // Nobody ever looks at a hat.
    duck(sheet, 580, 430, 54);
    sheet.sides([[500, 368], [546, 314], [596, 364]], "white", { press: 1, width: 7 }).line([[522, 362], [546, 330], [570, 360]], "black", 4);
    sheet.write("only a hat", 512, 306, 36, "purple", { tilt: 0.02 });
    frame(sheet);
  },

  /** All that sky, and this much of it is used. */
  aeroplane: (sheet) => {
    ground(sheet, 430);
    cloud(sheet, 110, 66, 58);
    cloud(sheet, 300, 40, 40);
    sheet.line([[572, 128], [612, 116], [660, 134]], "sky", 6);
    // How high it is. Somebody has measured.
    for (const x of [240, 392]) sheet.ball(x, 378, 30, 30, "white", { press: 1, width: 10 }).dot(x, 378, 9, "red");
    sheet.shape([[104, 250], [148, 190], [260, 172], [420, 182], [560, 214], [596, 250], [560, 288], [410, 338], [250, 350], [146, 326]], "yellow", { edge: "orange", press: 0.95, width: 14, isLoose: false });
    sheet.sides([[544, 220], [580, 128], [640, 122], [606, 258]], "orange", { edge: "red", press: 0.9, width: 10 });
    sheet.line([[612, 254], [620, 292]], "black", 5).write("A", 600, 344, 66, "green", { tilt: 0.24, press: 1 });
    sheet.write("ero", 392, 288, 92, "green", { tilt: -0.02, press: 1 }).write("ero", 393, 289, 92, "green", { tilt: -0.02, press: 1, loose: 0 });
    eyes(sheet, 190, 240, 32, 22, { look: -0.5, up: 0.2 });
    sheet.line([[160, 292], [192, 308], [228, 290]], "black", 11, 1, 1);
    rosy(sheet, 192, 280, 60, 15);
    // The spoon.
    sheet.line([[92, 254], [104, 160]], "brown", 14, 1).ball(108, 132, 24, 34, "tan", { edge: "brown", press: 0.95, width: 9, isLoose: false }).line([[92, 254], [84, 344]], "brown", 14, 1).dot(94, 254, 14, "red");
    for (const [x, y] of [[54, 160], [40, 330]] as const) sheet.line([[x + 12, y - 26], [x, y], [x + 8, y + 26]], "sky", 7);
    sheet.sides([[276, 262], [372, 252], [360, 318], [236, 330]], "tan", { edge: "brown", press: 0.9, width: 10 });
    // Its whole strength.
    sheet.line([[316, 340], [330, 372], [300, 384]], "pencil", 10).line([[288, 388], [312, 382]], "red", 14, 1);
    duck(sheet, 356, 152, 66, { way: 1 });
    sheet.line([[288, 104], [350, 100]], "black", 9).ball(304, 104, 21, 21, "ice", { edge: "red", press: 1, width: 9, isLoose: false }).dot(300, 106, 8);
    drops(sheet, [[372, 70], [400, 88], [396, 50]], 10);
    sheet.line([[462, 366], [462, 432]], "red", 9, 1).line([[446, 366], [478, 366]], "red", 9, 1).line([[446, 432], [478, 432]], "red", 9, 1).write("this high", 490, 416, 50, "red", { tilt: 0.02 });
    // The two who came to see it off.
    for (const [x, color] of [[84, "purple"], [206, "blue"]] as const) {
      for (const side of [-1, 1]) sheet.ball(x + side * 32, 478, 21, 21, "white", { press: 0.9, edge: color, width: 7 });
      sheet.line([[x - 32, 478], [x - 14, 446], [x + 20, 446], [x + 32, 478], [x, 478], [x - 14, 446]], color, 7).line([[x + 20, 446], [x + 14, 430]], color, 7).line([[x - 18, 440], [x - 46, 424]], color, 7);
      eyes(sheet, x + 12, 420, 12, 10, { look: 0.6, up: 0.6 });
    }
    frame(sheet);
  },

  /** It isn't even trying. */
  cube: (sheet) => {
    // The floor from the side, with the dent, and what is under it.
    sheet.fill([[0, 344], [58, 344], [92, 398], [112, 462], [196, 464], [214, 400], [246, 344], [WIDE, 336], [WIDE, HIGH], [0, HIGH]], "orange", { press: 0.62, lean: 0.04, gap: 9, width: 13 });
    sheet.line([[0, 342], [56, 344], [92, 398], [110, 460], [198, 462], [216, 398], [248, 342], [450, 338], [WIDE, 334]], "brown", 13, 1, 2);
    for (const [x, y] of [[300, 400], [470, 440], [600, 392], [380, 474], [34, 452]] as const) sheet.line([[x, y], [x + 48, y - 2]], "brown", 6, 0.7);
    sheet.box(120, 388, 68, 66, "grey", { edge: "pencil", press: 0.45, width: 10 });
    eyes(sheet, 154, 414, 16, 11);
    sheet.line([[142, 435], [154, 441], [166, 434]], "black", 6, 1, 1);
    rosy(sheet, 154, 432, 24, 6);
    // The rope goes up out of it, and then there is everybody.
    sheet.line([[154, 392], [172, 340], [230, 276], [420, 250], [640, 236]], "red", 11, 1, 2);
    const lean = 0.34;
    for (const [x, size, top, hair] of [[254, 190, "blue", "brown"], [564, 262, "white", "brown"]] as const) {
      const at = turned(x, 342, lean);
      const u = (points: readonly Point[]) => at(points.map(([dx, dy]) => [dx * size, dy * size]));
      for (const side of [-1, 1]) sheet.line(u([[side * 0.06, -0.3], [side * 0.1 - 0.12, -0.1], [side * 0.12 - 0.1, 0.0]]), "black", 10);
      sheet.sides(u([[-0.11, -0.58], [0.11, -0.58], [0.19, -0.26], [-0.19, -0.26]]), top, { press: 0.9, width: 9 });
      const [[hx, hy]] = u([[0, -0.78]]) as [Point];
      for (const up of [-0.52, -0.46]) sheet.line([u([[0, up]])[0]!, [x - size * 0.2, 262 - size * 0.03]], "black", 9);
      sheet.ball(hx, hy, size * 0.21, size * 0.21, "peach", { press: 0.8, isLoose: false });
      for (let i = 0; i < 7; i++) {
        const angle = Math.PI * (1.2 + (i / 6) * 0.84);
        sheet.line([[hx + Math.cos(angle) * size * 0.17, hy + Math.sin(angle) * size * 0.17], [hx + Math.cos(angle) * size * 0.27, hy + Math.sin(angle) * size * 0.26]], hair, 10, 0.95);
      }
      face(sheet, hx - 4, hy, size * 0.17, "worried", { cheeks: true });
    }
    duck(sheet, 396, 300, 44, { mood: "worried" });
    cat(sheet, 474, 286, 58, "orange", { mood: "worried", stripes: true });
    sheet.write("Mum", 566, 408, 46, "white", { press: 1, tilt: 0.02 });
    drops(sheet, [[236, 134], [262, 118], [356, 206], [520, 206], [664, 62]], 11);
    sheet.write("heeeeave", 336, 88, 78, "red", { align: "center", tilt: -0.05 });
    sheet.write("hallo", 14, 316, 46, "blue", { tilt: -0.08 });
    arrow(sheet, [[72, 330], [84, 372], [112, 402]], "blue", 5);
    frame(sheet);
  },

  /** A captain, and a crew that would do anything for him. He is a lemon. */
  cap: (sheet) => {
    cornerSun(sheet, 676, 2, 74);
    // The crew, all standing up straight.
    for (const [x, y, color, size] of [[446, 262, "red", 36], [538, 252, "orange", 39], [626, 264, "lime", 34]] as const) {
      sheet.ball(x, y, size, size, color, { press: 0.92, isLoose: false }).line([[x, y - size], [x + 6, y - size - 18]], "brown", 8);
      face(sheet, x, y - 6, size * 0.8, "pleased", { cheeks: true });
      sheet.line([[x + size * 0.96, y + 12], [x + size * 1.32, y - 14], [x + size * 0.52, y - size * 0.6]], "black", 7);
    }
    // He is the biggest, and so is his chin.
    sheet.shape([[72, 282], [40, 236], [74, 226], [104, 158], [186, 112], [280, 120], [346, 180], [364, 238], [398, 262], [366, 292], [326, 362], [216, 392], [112, 356]], "yellow", { edge: "orange", press: 0.97, width: 14, isLoose: false });
    for (const [x, y] of [[100, 292], [130, 330], [310, 324], [330, 212], [290, 356], [122, 194]] as const) sheet.dot(x, y, 5, "orange");
    for (const x of [166, 268]) sheet.line([[x - 24, 234], [x, 222], [x + 24, 234]], "black", 12, 1, 1).line([[x - 26, 200], [x + 24, x < 200 ? 194 : 190]], "black", 10, 1);
    sheet.line([[156, 288], [212, 306], [276, 284]], "black", 12, 1, 1);
    rosy(sheet, 214, 272, 98, 20);
    // It would be, if it fitted.
    for (const x of [150, 272]) sheet.ball(x, 102, 25, 27, "tan", { edge: "brown", press: 0.9, width: 9 }).ball(x, 104, 12, 13, "pink", { edge: "pink", press: 0.9 });
    sheet.shape([[160, 88], [156, 50], [210, 32], [266, 48], [262, 86]], "white", { edge: "pencil", press: 1, width: 9, isLoose: false });
    sheet.shape([[156, 88], [264, 84], [270, 104], [152, 108]], "black", { press: 0.95, width: 7, isLoose: false });
    sheet.line([[210, 46], [210, 78]], "orange", 8, 1).line([[194, 66], [210, 80], [226, 66]], "orange", 8, 1).line([[202, 54], [218, 54]], "orange", 7, 1);
    // The ship, which is for fruit.
    sheet.shape([[18, 320], [664, 306], [616, 416], [520, 462], [180, 466], [70, 424]], "sky", { edge: "blue", press: 0.97, width: 14, isLoose: false });
    for (const x of [130, 230, 330, 430, 530]) flower(sheet, x, 386, 17, x % 200 === 130 ? "red" : "white");
    for (const y of [456, 486]) sheet.line(Array.from({ length: 18 }, (_, i): Point => [-6 + i * 41, y + (i % 2 ? 13 : -9)]), "blue", 15, 0.95);
    sheet.write("aye aye!", 392, 158, 66, "red", { tilt: -0.05 });
    sheet.line([[90, 250], [60, 198], [118, 170]], "black", 12, 1);
    frame(sheet);
  },

  /** Out of all those, this one. */
  me: (sheet) => {
    sheet.line([[-4, 64], [340, 58], [686, 66]], "brown", 14, 1);
    const hung: readonly Exclude<MaskId, "me">[] = ["fox", "squares", "toad", "honey", "owl", "cow"];
    for (const [i, id] of hung.entries()) {
      const x = 62 + i * 112;
      sheet.line([[x, 62], [x + 2, 84]], "brown", 7);
      mask(sheet, id, x, 126, 42);
    }
    ground(sheet, 470, "pink", null);
    duck(sheet, 522, 392, 112);
    sheet.within(200, 0, 1, () => {
      person(sheet, 0, 690, 500, { top: "orange", mood: "pleased", arms: [[-0.32, -0.16], [0.24, 0.1]] });
      rosy(sheet, 0, 336, 74, 17);
    });
    wobbles(sheet, 24, 300, 30, -1);
    // Nose to nose, to be certain.
    sheet.line([[392, 366], [446, 452]], "brown", 17, 1).ball(376, 316, 70, 70, "ice", { edge: "red", press: 0.6, width: 15, isLoose: false });
    sheet.ball(378, 316, 44, 46, "white", { press: 1, width: 10, isLoose: false }).dot(366, 318, 27).dot(356, 306, 8, "white");
    for (const [x, y, size] of [[470, 232, 50], [526, 232, 68], [592, 246, 92]] as const) sheet.write("?", x, y, size, "blue", { tilt: 0.1 });
    sheet.write("hallo", 6, 214, 46, "red", { tilt: -0.06, press: 1 });
    frame(sheet);
  },

  /** One is on the floor. They are both being very calm about it. */
  squares: (sheet) => {
    ground(sheet, 446, "lime", null);
    duckWearing(sheet, "squares", 556, 340, 108);
    childWearing(sheet, "squares", 206, 496, 424, { top: "blue", arms: [[-0.25, 0.06], [0.25, 0.06]] });
    // Where it was.
    sheet.flat([[191, 53], [221, 53], [221, 83], [191, 83]], "#fbf4e2").line([[191, 53], [221, 53], [221, 83], [191, 83], [191, 53]], "orange", 4);
    for (const x of [520, 576]) sheet.line([[x, 402], [x + 2, 442], [x - 20, 448]], "orange", 10);
    sheet.box(368, 414, 46, 46, LOOSE_SQUARE, { edge: "orange", press: 1, width: 9 }, 0.24);
    dashes(sheet, [[214, 40], [280, 20], [352, 60], [386, 180], [396, 400]], "orange", { width: 7 });
    sheet.write("plop", 300, 396, 46, "red", { tilt: -0.08 });
    sheet.write("free", 560, 96, 100, "red", { align: "center", tilt: 0.05, press: 1 });
    arrow(sheet, [[474, 96], [420, 104], [330, 132]], "red", 7);
    frame(sheet);
  },

  /** He means it, and he is sorry. */
  ghost: (sheet) => {
    // It has to be night, and that took a whole crayon.
    const night: Point[] = [[-6, -6], [WIDE + 6, -6], [WIDE + 6, HIGH + 6], [-6, HIGH + 6]];
    sheet.fill(night, "blue", { press: 0.86, lean: 0.12, gap: 9, width: 14 });
    for (const [x, y, size] of [[52, 60, 12], [420, 44, 9], [470, 150, 8], [40, 300, 9]] as const) {
      sheet.flat(star(x, y, size * 1.9), "#fbf4e2").fill(star(x, y, size * 1.9), "yellow", { press: 1, gap: 4 });
    }
    const paper = (points: readonly Point[]) => sheet.flat(points, "#fbf4e2");
    paper([[84, 70], [130, 52], [280, 52], [322, 72], [330, 250], [352, 422], [66, 422], [80, 250]]);
    // Socks. He has socks.
    for (const x of [156, 258]) sheet.flat([[x - 26, 414], [x + 26, 414], [x + 24, 492], [x - 62, 492], [x - 58, 462], [x - 26, 458]], "#fbf4e2").shape([[x - 22, 416], [x + 22, 416], [x + 20, 486], [x - 56, 488], [x - 52, 466], [x - 22, 458]], "red", { edge: "red", press: 0.95, width: 8, isLoose: false });
    sheet.within(206, 222, 1.32, () => pillowcase(sheet, 96, 150));
    paper([[518, 316], [590, 316], [606, 380], [612, 476], [488, 476], [502, 380]]);
    sheet.within(550, 400, 0.6, () => pillowcase(sheet, 92, 124));
    sheet.sides([[492, 384], [446, 398], [494, 414]], "orange", { edge: "red", press: 1, width: 7 });
    for (const x of [532, 566]) sheet.line([[x, 476], [x, 496], [x - 18, 498]], "orange", 10, 1);
    for (const [text, x, y, size, color] of [["BOO", 368, 236, 172, "yellow"], ["sorry", 446, 296, 52, "white"], ["boo", 610, 356, 40, "yellow"], ["sorry", 618, 388, 26, "white"]] as const) sheet.write(text, x, y, size, color, { tilt: -0.05, press: 1 }).write(text, x, y, size, color, { tilt: -0.05, press: 1, loose: 0 });
  },

  /** They were going to push in. This is better. */
  honey: (sheet) => {
    ground(sheet, 446, "lime", null);
    // The one you can go through, and the one that somebody painted.
    sheet.sides([[20, 130], [136, 126], [140, 448], [22, 450]], "blue", { edge: "blue", press: 0.9, width: 12 }).ball(116, 296, 10, 10, "yellow", { edge: "orange", press: 1 });
    sheet.write("door", 78, 106, 52, "blue", { align: "center", tilt: -0.03 });
    dashes(sheet, [[540, 450], [536, 130], [658, 126], [662, 448]], "red", { width: 10, long: 20, gap: 10 });
    sheet.fill([[552, 150], [644, 146], [650, 300], [554, 330]], "red", { press: 0.8, gap: 11 }).line([[590, 318], [592, 372]], "red", 9, 1).line([[626, 306], [628, 352]], "red", 9, 1).dot(560, 296, 9, "yellow");
    sheet.write("dor", 600, 106, 58, "red", { align: "center", tilt: 0.04 });
    sheet.line([[646, 380], [612, 420]], "brown", 9).line([[614, 418], [600, 434]], "red", 17, 1);
    childWearing(sheet, "honey", 322, 492, 440, { top: "purple", arms: [[-0.25, 0.08], [0.25, 0.08]] });
    duckWearing(sheet, "honey", 498, 440, 66);
    // Stuck, and delighted.
    const robot = (x: number, y: number, size: number, turn: number, color: Color, edge: Color): void => {
      const at = turned(x, y, turn);
      const u = (points: readonly Point[]) => at(points.map(([dx, dy]) => [dx * size, dy * size]));
      for (const side of [-1, 1]) sheet.line(u([[side * 0.25, 0.9], [side * 0.36, 1.4]]), "black", 8).line(u([[side * 0.5, 0.4], [side * 0.95, side * 0.3 - 0.1]]), "black", 7);
      sheet.sides(u([[-0.5, 0.1], [0.5, 0.1], [0.46, 0.95], [-0.46, 0.95]]), color, { edge, press: 0.95, width: 7 }).sides(u([[-0.66, -0.85], [0.66, -0.85], [0.66, 0.1], [-0.66, 0.1]]), color, { edge, press: 0.95, width: 8 });
      const [a, b, c, d, e] = u([[-0.28, -0.42], [0.28, -0.42], [-0.3, -0.16], [0, -0.04], [0.3, -0.16]]) as [Point, Point, Point, Point, Point];
      sheet.dot(...a, size * 0.17).dot(...b, size * 0.17).line([c, d, e], "black", 6, 1, 0.8);
      sheet.line(u([[0, -0.85], [0.05, -1.2]]), "black", 6).dot(...u([[0.06, -1.24]])[0]!, 7, "red");
    };
    robot(194, 118, 42, -1.2, "sky", "blue");
    robot(448, 78, 42, 1.0, "orange", "red");
    robot(210, 236, 34, -1.9, "pink", "red");
    robot(434, 208, 36, 1.7, "lime", "green");
    sheet.write("yum", 462, 274, 44, "green", { tilt: 0.06 });
    frame(sheet);
  },

  /** He is a different dinosaur now, and he thinks it suits him. */
  dinosaur: (sheet) => {
    ground(sheet, 402, "tan", null);
    // The television has seen a lot, but not this.
    sheet.line([[552, 62], [522, 14]], "black", 7).line([[572, 62], [612, 18]], "black", 7);
    sheet.sides([[468, 66], [656, 58], [662, 224], [472, 232]], "orange", { edge: "brown", press: 0.9, width: 12 }).sides([[488, 86], [616, 80], [620, 204], [490, 210]], "ice", { edge: "brown", press: 0.95, width: 9 });
    eyes(sheet, 552, 134, 30, 22, { look: -0.4, up: -0.9 });
    sheet.ball(554, 182, 13, 11, "red", { width: 6 }).dot(638, 108, 9, "red").dot(640, 140, 9, "yellow");
    for (const x of [500, 630]) sheet.line([[x, 230], [x + (x < 560 ? -8 : 8), 262]], "brown", 11);
    sheet.line([[456, 264], [672, 258]], "brown", 13, 1);
    childWearing(sheet, "dinosaur", 156, 392, 296, { top: "red", arms: [[-0.25, 0.08], [0.28, 0.12]] });
    duckWearing(sheet, "dinosaur", 340, 334, 62);
    // Flat.
    for (const [x, y, size] of [[126, 384, 34], [214, 366, 46], [330, 358, 62], [446, 366, 44], [546, 386, 32]] as const) sheet.shape([[x - size * 0.5, y + 18], [x - 7, y - size * 0.5], [x + 9, y - size * 0.5], [x + size * 0.5, y + 18]], "yellow", { edge: "orange", press: 1, width: 9, isLoose: false });
    sheet.shape([[28, 448], [70, 398], [200, 378], [350, 372], [500, 380], [612, 402], [654, 448], [598, 484], [420, 496], [210, 496], [74, 484]], "lime", { edge: "green", press: 0.97, width: 15, isLoose: false });
    // Whoever it was sat about here.
    for (const x of [468, 540]) sheet.ball(x, 432, 38, 24, "green", { edge: "green", press: 0.7, width: 8, isLoose: false });
    eyes(sheet, 236, 424, 56, 25);
    sheet.line([[146, 446], [190, 470], [238, 476], [286, 470], [330, 444]], "black", 12, 1, 1).box(242, 474, 22, 18, "white", { press: 1, width: 6 });
    rosy(sheet, 236, 450, 118, 16);
    sheet.write("sorry", 272, 106, 78, "red", { tilt: -0.08 });
    sheet.write("i sat here", 432, 324, 38, "blue", { tilt: 0.02 });
    arrow(sheet, [[556, 332], [590, 366], [540, 408]], "blue", 6);
    frame(sheet);
  },

  /** Each is best at something. */
  toad: (sheet) => {
    sheet.fill([[-4, 424], [220, 412], [460, 426], [WIDE, 416], [WIDE, HIGH + 4], [-4, HIGH + 4]], "sky", { press: 0.85, lean: 0.05, gap: 8, width: 13 });
    sheet.shape([[224, 440], [356, 424], [496, 438], [488, 462], [356, 470], [232, 460]], "green", { edge: "green", press: 0.95, width: 10, isLoose: false });
    dashes(sheet, [[414, 408], [426, 300], [450, 220], [486, 196]], "red", { width: 8, long: 16, gap: 13 });
    sponge(sheet, 520, 114, 74, true);
    sponge(sheet, 356, 376, 88, false);
    childWearing(sheet, "toad", 104, 500, 312, { top: "red", arms: [[-0.25, 0.08], [0.36, -0.04]] });
    duckWearing(sheet, "toad", 606, 420, 60);
    sheet.write("his", 330, 84, 76, "blue", { tilt: -0.08 }).write("mine", 208, 214, 82, "red", { tilt: -0.08, press: 1 });
    arrow(sheet, [[260, 226], [270, 250], [292, 268]], "red", 7);
    sheet.write("good at sitting", 362, 498, 40, "black", { align: "center", press: 1 });
    frame(sheet);
  },

  /** Each has what the other one is thinking of. */
  cow: (sheet) => {
    ground(sheet, 434);
    childWearing(sheet, "cow", 322, 420, 164, { top: "red" });
    duckWearing(sheet, "cow", 420, 396, 40);
    const cow = (way: 1 | -1, x: number, patch: Color, tail: Color) => {
      const by = (points: readonly Point[]): Point[] => points.map(([dx, dy]) => [x + dx * way, dy]);
      for (const dx of [-70, -28, 34, 70]) sheet.box(x + dx - 14, 424, 28, 56, "white", { edge: "pencil", press: 1, width: 9 });
      sheet.line(by([[-104, 344], [-140, 322], [-134, 282]]), "pencil", 9).dot(...by([[-134, 276]])[0]!, 13, tail);
      sheet.ball(x, 370, 112, 82, "white", { edge: "pencil", press: 1, width: 13, isLoose: false });
      sheet.shape(by([[-76, 330], [-34, 310], [-10, 344], [-34, 386], [-78, 376]]), patch, { edge: patch, press: 0.85, width: 7 });
      sheet.shape(by([[10, 408], [44, 396], [58, 424], [16, 438]]), patch, { edge: patch, press: 0.85, width: 7 });
      mask(sheet, "cow", x + way * 66, 292, 78);
      return by;
    };
    cow(1, 108, "brown", "brown");
    cow(-1, 572, "brown", "brown");
    const lemon = (x: number, y: number, size: number) => sheet.shape([[x - size * 1.25, y], [x - size * 0.7, y - size * 0.6], [x, y - size * 0.8], [x + size * 0.7, y - size * 0.6], [x + size * 1.25, y], [x + size * 0.7, y + size * 0.64], [x, y + size * 0.8], [x - size * 0.7, y + size * 0.6]], "yellow", { edge: "orange", press: 1, isLoose: false });
    const yam = (x: number, y: number, size: number) => sheet.shape([[x - size * 1.4, y + size * 0.1], [x - size * 0.7, y - size * 0.6], [x + size * 0.4, y - size * 0.66], [x + size * 1.4, y - size * 0.1], [x + size * 0.5, y + size * 0.56], [x - size * 0.6, y + size * 0.6]], "purple", { edge: "purple", press: 1, isLoose: false });
    for (let coat = 0; coat < 2; coat++) {
      yam(214, 336, 36);
      lemon(466, 336, 34);
    }
    for (const [x, way] of [[160, 1], [520, -1]] as const) {
      sheet.shape(bubble(x, 86), "white", { edge: "blue", press: 1, width: 10, isLoose: false });
      for (const [dx, y, size] of [[14, 170, 11], [20, 194, 7]] as const) sheet.ball(x + dx * way, y, size, size, "white", { edge: "blue", press: 1, width: 6 });
    }
    lemon(160, 82, 42);
    yam(520, 82, 40);
    sheet.write("moo", 272, 84, 58, "red", { tilt: -0.08 }).write("moo", 296, 160, 58, "red", { tilt: 0.06 });
    frame(sheet);
  },

  /** It has been there for a while. */
  owl: (sheet) => {
    // The word, as big as the paper, and what the wind did to it.
    for (const [letter, x] of [["W", 8], ["I", 134], ["N", 178], ["D", 278], ["W", 536]] as const) sheet.write(letter, x, 224, 222, "blue", { press: 1 }).write(letter, x + 3, 225, 222, "blue", { press: 1, loose: 0 });
    for (const [x, y, long] of [[366, 24, 130], [60, 30, 120], [520, 262, 130]] as const) sheet.line([[x, y], [x + long * 0.6, y - 4], [x + long, y + 6], [x + long * 0.9, y + 24], [x + long * 0.72, y + 16]], "sky", 9, 0.95);
    dashes(sheet, [...Sheet.ring(456, 140, 80, 104, 0, 20), Sheet.ring(456, 140, 80, 104, 0, 20)[0]!], "blue", { width: 8 });
    mask(sheet, "owl", 456, 158, 62);
    ground(sheet, 460, "lime", null);
    // It went quite far.
    sheet.ball(600, 396, 48, 58, "white", { edge: "blue", press: 1, width: 24, isLoose: false }, 0.4);
    for (const x of [582, 616]) sheet.line([[x, 452], [x + 3, 482], [x + 20, 484]], "black", 8);
    for (const y of [360, 392, 424]) sheet.line([[510, y], [540, y - 2]], "pencil", 6);
    sheet.write("bye", 604, 322, 40, "blue", { align: "center" });
    childWearing(sheet, "owl", 130, 496, 214, { top: "red", arms: [[-0.25, 0.06], [0.26, 0.06]] });
    // It only shut them for a moment.
    duckWearing(sheet, "owl", 372, 440, 72, -1);
    for (const x of [396, 438]) sheet.ball(x, 384, 19, 19, "tan", { edge: "brown", press: 1, width: 7, isLoose: false }).line([[x - 11, 384], [x, 391], [x + 11, 384]], "black", 7, 1, 0.8);
    sheet.write("blink!", 236, 320, 70, "red", { tilt: -0.08 });
    frame(sheet);
  },

  /** She is late, and it was such a good horn. */
  horn: (sheet) => {
    ground(sheet, 330);
    sheet.fill([[0, 380], [260, 340], [WIDE, 326], [WIDE, HIGH], [0, HIGH]], "lime", { press: 0.6, lean: 0.05, gap: 9, width: 13 });
    // His face is not to be forgotten.
    sheet.fill(Sheet.ring(100, 268, 56, 56), "peach");
    person(sheet, 100, 496, 288, { top: "red", mood: "oh", arms: [[-0.2, -0.36], [0.24, -0.5]] });
    // Balloons, tied to the only party there is.
    for (const [x, y, color] of [[596, 60, "red"], [642, 104, "yellow"], [560, 110, "purple"]] as const) sheet.line([[x, y + 34], [612, 236]], "black", 4).ball(x, y, 30, 36, color, { press: 0.95, isLoose: false });
    house(sheet, 618, 326, 88, { wall: "pink", roof: "purple" });
    // Most of her is wool, and she is not looking back.
    for (const [x, toX, foot] of [[384, 330, 362], [424, 410, 412], [482, 520, 408], [520, 574, 372]] as const) sheet.line([[x, 270], [(x + toX) / 2, 330], [toX, foot]], "brown", 27, 1).line([[toX - 14, foot + 4], [toX + 14, foot]], "black", 15, 1);
    for (const side of [-1, 1]) sheet.shape([[450 + side * 46, 100], [450 + side * 104, 92], [450 + side * 108, 44], [450 + side * 82, 70], [450 + side * 40, 70]], "yellow", { edge: "orange", press: 1, width: 8, isLoose: false });
    const curls: Point[] = Array.from({ length: 27 }, (_, i) => {
      const [angle, out] = [(i / 27) * Math.PI * 2, i % 2 ? 1.1 : 0.95];
      return [450 + Math.cos(angle) * 122 * out, 206 + Math.sin(angle) * 104 * out];
    });
    sheet.ball(450, 100, 62, 54, "brown", { edge: "brown", press: 0.92, isLoose: false }).shape(curls, "brown", { edge: "brown", press: 0.92, width: 14, isLoose: false });
    sheet.line([[450, 178], [480, 214], [462, 262], [500, 296]], "tan", 15, 1).ball(508, 306, 21, 27, "tan", { edge: "brown", press: 1 });
    // It used to be here.
    sheet.ball(450, 62, 23, 17, "pink", { edge: "red", press: 1, width: 7, isLoose: false }).line([[438, 62], [462, 62]], "red", 5, 1, 0.8).line([[450, 53], [450, 71]], "red", 5, 1, 0.8);
    for (const [x, y, size] of [[288, 398, 26], [252, 376, 18], [322, 424, 19]] as const) sheet.ball(x, y, size, size * 0.8, "white", { edge: "tan", press: 1, width: 7 });
    mask(sheet, "horn", 172, 192, 60);
    sheet.write("oi!", 16, 96, 112, "red", { tilt: -0.1, press: 1 }).write("your horn", 150, 50, 44, "red", { tilt: -0.04 });
    // Somebody already had a spare.
    duckWearing(sheet, "horn", 510, 460, 54);
    sheet.sides([[400, 448], [456, 446], [450, 492], [406, 494]], "white", { edge: "blue", press: 1, width: 8 }).line([[400, 448], [456, 446]], "pink", 12, 1);
    sheet.write("yum", 588, 446, 48, "red", { tilt: 0.05 });
    frame(sheet);
  },
};

/** The sock has two stories, and only one of them is about a person. */
const drawingOf = ({ id, nod }: Plaything<PlaythingId>): Draw => DRAWINGS[id === "sock" && nod.kind !== "person" ? "slot" : id];

export function drawToy(sheet: Sheet, plaything: Plaything<PlaythingId>): void {
  drawingOf(plaything)(sheet);
}
