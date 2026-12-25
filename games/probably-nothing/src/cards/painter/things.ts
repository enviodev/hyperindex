import { bobbleHat, cat, dashes, duck, hamster, house, yam } from "../../collapse/drawn-things.ts";
import { type Color, type Point, Sheet } from "../../collapse/wax.ts";
import { car, roll, sign } from "../../ride/street-drawings.ts";
import { duckWearing, mask } from "../../toys/drawn-masks.ts";
import { block, disk, GREY, kitten, lemon, potato, sneaker, TABBY, unicorn } from "../../toys/drawings.ts";
import type { LinkId } from "../words.ts";
import { type Drawn, type Sticker, sticker } from "./sticker.ts";

// What is on each sticker. One group that stands together, for the knife goes round all of it, and fat enough to be known when it is as big as a thumb.

const solid = (edge: Color, width = 9) => ({ edge, width, press: 0.95, isLoose: false });
const ring = (x: number, y: number, wide: number, high = wide): Point[] => Sheet.ring(x, y, wide, high, 0, 28);
const closed = (points: readonly Point[]): Point[] => [...points, points[0]!];
const placed = (points: readonly Point[], x: number, y: number, size = 1): Point[] => points.map(([px, py]) => [x + px * size, y + py * size]);
/** A box on its corner. */
const turnedBox = (x: number, y: number, width: number, height: number, angle: number): Point[] =>
  ([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const).map(([px, py]) => [x + px * width * Math.cos(angle) - py * height * Math.sin(angle), y + px * width * Math.sin(angle) + py * height * Math.cos(angle)]);
/** Gone over twice, to be read when it is small. */
const write = (sheet: Sheet, text: string, x: number, y: number, size: number, color: Color, tilt = 0): void => {
  for (const aside of [-1, 1]) sheet.write(text, x + aside, y, size, color, { align: "center", loose: 0.3, press: 1, tilt });
};

export function key(sheet: Sheet, x: number, y: number, size: number, color: Color, way: 1 | -1, thick = 13): void {
  const tooth = (along: number, down: number): Point[] => [[x + way * size * along, y], [x + way * size * along, y + size * down]];
  sheet.line([[x, y], [x + way * size, y]], color, thick, 1, 1).line(tooth(1, 0.34), color, thick - 1, 1, 0.6).line(tooth(0.72, 0.26), color, thick - 1, 1, 0.6);
  sheet.line(closed(Sheet.ring(x - way * size * 0.3, y, size * 0.3)), color, thick - 1, 1, 1);
}
/** To the left, for that is back in time. It stands on 0 and is 400 long. */
function engine(sheet: Sheet): void {
  for (const [x, y, size] of [[150, -330, 34], [88, -300, 26], [98, -252, 18]] as const) sheet.ball(x, y, size, size * 0.86, "white", solid("grey", 7));
  sheet.sides([[66, -118], [128, -118], [120, -222], [74, -222]], "charcoal", { press: 1, width: 9 }).sides([[54, -218], [140, -218], [132, -244], [62, -244]], "yellow", { edge: "orange", press: 1, width: 8 });
  sheet.shape([[30, -64], [30, -140], [50, -166], [260, -166], [260, -60], [40, -56]], "red", solid("black", 10)).line([[176, -160], [176, -66]], "yellow", 12, 1);
  sheet.shape([[186, -166], [190, -194], [214, -206], [236, -194], [240, -166]], "yellow", solid("orange", 8));
  sheet.sides([[244, -272], [382, -272], [382, -56], [244, -56]], "blue", { press: 0.95, width: 10 }).sides([[274, -240], [350, -240], [350, -164], [274, -164]], "ice", { press: 1, width: 8 }).sides([[222, -296], [404, -296], [396, -268], [232, -268]], "red", { press: 1, width: 9 });
  sheet.ball(26, -112, 21, 27, "yellow", solid("orange", 8));
  for (const [x, size] of [[96, 42], [200, 42], [314, 52]] as const) sheet.ball(x, -size, size, size, "yellow", solid("black", 13)).dot(x, -size, size * 0.42);
}
function smallRobot(sheet: Sheet, x: number, foot: number): void {
  sheet.line([[x + 30, foot - 168], [x + 50, foot - 216]], "pencil", 7, 1).dot(x + 50, foot - 218, 15, "red");
  sheet.sides([[x - 34, foot - 168], [x + 34, foot - 168], [x + 34, foot - 114], [x - 34, foot - 114]], "silver", { edge: "charcoal", press: 1, width: 8 }).dot(x - 17, foot - 142, 14).dot(x + 17, foot - 142, 14);
  sheet.sides([[x - 56, foot - 112], [x + 56, foot - 112], [x + 56, foot], [x - 56, foot]], "flame", { edge: "ember", press: 0.95, width: 9 }).ball(x - 16, foot - 54, 30, 30, "cream", solid("charcoal", 7));
  for (const down of [-12, 0, 12]) sheet.line([[x - 36, foot - 54 + down], [x + 4, foot - 54 + down]], "charcoal", 5, 1, 0.5);
  sheet.dot(x + 34, foot - 74, 15, "yellow").dot(x + 34, foot - 44, 15, "yellow");
}
/** GM-9 from top to toe, 250 high to the top of its head. The hands are where `hands` says, seen from between its feet. */
function wholeRobot(sheet: Sheet, x: number, foot: number, size: number, hands: readonly [left: Point, right: Point]): void {
  sheet.within(x, foot, size, () => {
    sheet.line([[34, -248], [56, -286]], "pencil", 9, 1).ball(58, -292, 14, 14, "red", solid("ember", 6));
    for (const side of [-1, 1]) sheet.line([[side * 34, -44], [side * 34, -18]], "pencil", 22, 1).box(side * 36 - 30, -22, 60, 24, "charcoal", { press: 1 });
    for (const [i, [hx, hy]] of hands.entries()) {
      const side = i ? 1 : -1;
      sheet.line([[side * 60, -122], [side * 60 + (hx - side * 60) * 0.5, -122 + (hy + 122) * 0.5 + 12], [hx, hy]], "pencil", 18, 1).ball(hx, hy, 19, 19, "silver", solid("charcoal", 8));
    }
    sheet.sides([[-72, -148], [72, -148], [66, -36], [-66, -36]], "flame", { edge: "ember", press: 1, width: 11 }).ball(-22, -92, 34, 34, "cream", solid("charcoal", 8));
    for (const down of [-13, 0, 13]) sheet.line([[-44, -92 + down], [0, -92 + down]], "charcoal", 6, 1, 0.4);
    for (const down of [-112, -74]) sheet.dot(42, down, 19, "yellow");
    sheet.sides([[-60, -250], [60, -250], [64, -156], [-64, -156]], "silver", { edge: "charcoal", press: 1, width: 11 });
    for (const side of [-1, 1]) sheet.ball(side * 28, -212, 19, 20, "white", solid("charcoal", 7)).dot(side * 28 + 4, -209, 15);
    sheet.line([[-26, -176], [26, -176]], "charcoal", 8, 1, 0.6);
  });
}
/** The same one with a box on its head, which has come down to its shoulders. It stands between 452 and `foot`. */
function flatRobot(sheet: Sheet, x: number, foot: number): void {
  sheet.within(x, foot, 1, () => {
    for (const side of [-1, 1]) {
      sheet.line([[side * 92, -60], [side * 148, -84], [side * 164, -176]], "pencil", 24, 1).ball(side * 164, -182, 26, 22, "silver", solid("charcoal", 9));
      sheet.box(side * 66 - 42, -18, 84, 28, "charcoal", { press: 1 });
    }
    sheet.sides([[-104, -84], [104, -84], [116, -14], [-116, -14]], "flame", { edge: "ember", press: 1, width: 12 }).ball(-44, -48, 40, 25, "cream", solid("charcoal", 8));
    for (const down of [-9, 4]) sheet.line([[-68, -48 + down], [-20, -48 + down]], "charcoal", 6, 1, 0.4);
    for (const aside of [34, 78]) sheet.dot(aside, -48, 22, "yellow");
    sheet.sides([[-96, -180], [96, -180], [104, -92], [-104, -92]], "silver", { edge: "charcoal", press: 1, width: 12 });
    for (const side of [-1, 1]) sheet.ball(side * 44, -144, 25, 23, "white", solid("charcoal", 8)).dot(side * 44, -152, 19);
    sheet.line([[-34, -108], [-16, -116], [0, -108], [16, -116], [34, -108]], "charcoal", 8, 1, 0.5);
  });
}
/** Boards round the edge and one across. `x` and `y` are its middle, and it is a third wider than it is high. */
function woodenBox(sheet: Sheet, x: number, y: number, size: number, turn: number, color: Color): void {
  const at = (dx: number, dy: number): Point => [x + (dx * Math.cos(turn) - dy * Math.sin(turn)) * size, y + (dx * Math.sin(turn) + dy * Math.cos(turn)) * size];
  sheet.sides([at(-0.66, -0.48), at(0.66, -0.48), at(0.66, 0.48), at(-0.66, 0.48)], color, { edge: "brown", press: 1, width: 13 });
  sheet.line([at(-0.42, 0.26), at(0.42, -0.26)], "brown", size * 0.24, 1, 0.5).line([at(-0.42, 0.26), at(0.42, -0.26)], color, size * 0.13, 1, 0.5);
  sheet.line([at(-0.45, -0.28), at(0.45, -0.28), at(0.45, 0.28), at(-0.45, 0.28), at(-0.45, -0.28)], "brown", 9, 1, 0.5);
  for (const [dx, dy] of [[-0.55, -0.37], [0.55, -0.37], [0.55, 0.37], [-0.55, 0.37]] as const) sheet.dot(...at(dx, dy), size * 0.09, "cocoa");
}
/** In a striped jumper, with something over its eyes and a woolly hat. Everybody can see who it is. */
function duckThief(sheet: Sheet, x: number, y: number, size: number): void {
  const at = (dx: number, dy: number): Point => [x + dx * size, y + dy * size];
  duck(sheet, x, y, size, { mood: "worried" });
  sheet.shape([at(-0.62, -0.16), at(-0.2, -0.2), at(0.5, -0.22), at(0.56, 0.12), at(0.5, 0.57), at(-0.1, 0.66), at(-0.62, 0.49), at(-0.8, 0.14)], "white", solid("black", 9));
  for (const [dx, top, bottom] of [[-0.5, -0.12, 0.5], [-0.2, -0.16, 0.6], [0.1, -0.17, 0.6], [0.38, -0.18, 0.56]] as const) sheet.line([at(dx, top), at(dx + 0.03, bottom)], "black", size * 0.12, 1, 0.5);
  sheet.line([at(-1.1, -0.74), at(-0.76, -0.76), at(-0.14, -0.7)], "black", size * 0.3, 1, 0.5);
  sheet.ball(...at(-0.76, -0.75), size * 0.13, size * 0.12, "white", solid("white", 4)).dot(...at(-0.79, -0.73), size * 0.12);
  sheet.shape([at(-1.08, -0.98), at(-1, -1.26), at(-0.62, -1.42), at(-0.24, -1.26), at(-0.14, -0.94)], "blue", solid("navy", 10)).line([at(-1.12, -0.98), at(-0.62, -1.02), at(-0.1, -0.94)], "navy", size * 0.17, 1, 0.5);
}
const BEECH = "#efcf98";
/** Turned on a lathe: a ball on a skittle, bare wood where there is no paint. Nobody in particular. It is 500 high. */
function pegDoll(sheet: Sheet, x: number, foot: number): void {
  sheet.within(x, foot, 1, () => {
    sheet.shape([[-56, -306], [-84, -262], [-112, -160], [-120, -60], [-112, -14], [0, 0], [112, -14], [120, -60], [112, -160], [84, -262], [56, -306]], BEECH, solid("brown", 13));
    sheet.shape([[-60, -296], [-84, -258], [-110, -160], [-117, -78], [0, -62], [117, -78], [110, -160], [84, -258], [60, -296], [0, -286]], "red", solid("ember", 10));
    // Where the chisel has been.
    for (const [up, wide] of [[44, 112], [24, 108]] as const) sheet.line([[-wide, -up - 4], [0, -up + 10], [wide, -up - 4]], "brown", 6, 1, 0.5);
    sheet.ball(0, -390, 112, 108, BEECH, solid("brown", 13));
    // The grain runs down both sides, and stays away from the eyes: there it would be a beard.
    for (const side of [-1, 1]) for (const [aside, high] of [[94, 34], [80, 58]] as const) sheet.line([[side * aside, -384 - high * 0.4], [side * (aside + 5), -376], [side * (aside - 3), -384 + high]], "tan", 7, 1, 0.5);
    sheet.line([[-54, -290], [0, -280], [54, -290]], "brown", 10, 1, 0.4);
    for (const side of [-1, 1]) sheet.dot(side * 40, -372, 21).dot(side * 40 - 6, -379, 7, "white");
  });
}
/** A stuffed one, sewn together. Its head is 170 wide, and it walks to the right on the tips of its feet. */
function plushRaccoon(sheet: Sheet, x: number, foot: number): void {
  sheet.within(x, foot, 1, () => {
    const tail: readonly Point[] = [[-46, -92], [-108, -84], [-138, -140], [-122, -204]];
    sheet.line(tail, "charcoal", 58, 1, 1).line(tail, "grey", 44, 1, 1);
    for (const [from, to] of [[[-88, -66], [-80, -110]], [[-150, -122], [-108, -134]], [[-150, -176], [-106, -176]]] as const) sheet.line([from, to], "charcoal", 20, 1, 0.5);
    for (const [from, to] of [[[-26, -54], [-44, -6]], [[24, -54], [52, -10]]] as const) sheet.line([from, to], "charcoal", 34, 1, 0.5).line([to, [to[0] + 24, to[1] + 2]], "charcoal", 26, 1, 0.5);
    sheet.ball(0, -106, 66, 78, "grey", solid("charcoal", 11)).ball(8, -98, 38, 50, "cream", solid("pencil", 6));
    for (const side of [-1, 1]) sheet.ball(side * 62, -312, 30, 32, "grey", solid("charcoal", 10)).ball(side * 62, -308, 13, 15, "pink", solid("charcoal", 5));
    sheet.shape([[-96, -232], [-74, -302], [0, -322], [74, -302], [96, -232], [58, -178], [0, -166], [-58, -178]], "grey", solid("charcoal", 11));
    sheet.shape([[-92, -222], [-68, -264], [-20, -256], [0, -240], [20, -256], [68, -264], [92, -222], [56, -200], [0, -218], [-56, -200]], "charcoal", solid("black", 7));
    sheet.ball(0, -196, 34, 24, "cream", solid("pencil", 6)).ball(0, -210, 13, 9, "black", solid("black", 5));
    // One eye is a button, for the other got lost.
    sheet.ball(-40, -236, 16, 16, "white", solid("white", 4)).dot(-36, -235, 17);
    sheet.ball(40, -236, 19, 19, "yellow", solid("orange", 6)).dot(35, -241, 6).dot(45, -231, 6);
    sheet.line([[0, -316], [0, -272]], "charcoal", 5, 1, 0.5);
    for (const y of [-306, -292, -278]) sheet.line([[-10, y], [10, y]], "charcoal", 5, 1, 0.4);
  });
}
function sandwich(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.within(x, y, size, () => {
    sheet.shape([[-134, 62], [134, 62], [126, 96], [-126, 96]], "tan", solid("brown"));
    sheet.line([[-138, 56], [-90, 70], [-46, 54], [0, 70], [46, 54], [92, 70], [138, 54]], "green", 24, 1).line([[-126, 36], [126, 36]], "red", 22, 1);
    sheet.sides([[-136, 14], [136, 14], [70, 44], [30, 20]], "yellow", { edge: "orange", press: 1, width: 7 });
    sheet.shape([[-134, 10], [-128, -52], [-72, -90], [0, -100], [72, -90], [128, -52], [134, 10]], "tan", solid("brown", 10));
    for (const [px, py] of [[-66, -48], [-14, -66], [44, -56], [-34, -26], [80, -28], [20, -22]] as const) sheet.line([[px - 8, py], [px + 8, py - 3]], "white", 10, 1, 0.5);
  });
}
const sunburst = (x: number, y: number, inner: number, outer: number): Point[] => Array.from({ length: 36 }, (_, i) => {
  const [angle, far] = [(i / 36) * Math.PI * 2, i % 2 ? inner : outer];
  return [x + Math.cos(angle) * far * 1.12, y + Math.sin(angle) * far * 0.82];
});
const SOCK = { x: -100, y: -112, size: 1.18 };
const GHOST: readonly Point[] = [[-80, 20], [-68, -54], [-32, -92], [0, -100], [32, -92], [68, -54], [80, 20], [94, 84], [66, 100], [34, 81], [0, 101], [-34, 81], [-66, 100], [-94, 84]];
/** Round the middle of a frame, and `wide` of the frame itself. */
const frameOf = (left: number, top: number, right: number, bottom: number, wide: number): Point[] => [[left - wide, top - wide], [right + wide, top - wide], [right + wide, bottom + wide], [left - wide, bottom + wide], [left - wide, top - wide], [left, top], [left, bottom], [right, bottom], [right, top], [left, top]];

const LEANING_TOWER = [
  { x: 176, y: 608, size: 154, turn: 0, color: "tan" },
  { x: 210, y: 482, size: 146, turn: 0.06, color: "amber" },
  { x: 276, y: 366, size: 134, turn: -0.05, color: "tan" },
  { x: 332, y: 260, size: 122, turn: 0.07, color: "amber" },
] as const;

type Thing = Drawn & {
  /** Which corner has come up, as an angle, and how far. Never one with a face or a word in it. */
  peel?: readonly [angle: number, depth: number];
};

const STICKERS: Record<LinkId, Thing> = {
  front: {
    width: 800, height: 420, close: 30, peel: [0.75, 58],
    draw: (sheet) => {
      sheet.line([[380, 344], [450, 344]], "charcoal", 14, 1);
      duck(sheet, 560, 200, 88);
      smallRobot(sheet, 706, 262);
      sheet.within(0, 410, 1, () => engine(sheet));
      sheet.sides([[446, 236], [790, 236], [774, 352], [462, 352]], "jade", { edge: "green", press: 0.95, width: 11 }).line([[462, 292], [776, 292]], "yellow", 14, 1);
      for (const x of [530, 706]) sheet.ball(x, 364, 44, 44, "yellow", solid("black", 13)).dot(x, 364, 19);
    },
    foil: [{ points: [[36, 246], [256, 246], [256, 352], [40, 352]], on: ["red"], tint: 20, strength: 0.4 }],
  },

  // ---- The endings ----

  tin: {
    width: 420, height: 560, peel: [0.7, 44],
    draw: (sheet) => {
      cat(sheet, 268, 52, 84, "purple", { mood: "oh", tail: 1 });
      house(sheet, 236, 262, 142, { tilt: 0.07 });
      sheet.sides([[98, 345], [138, 345], [148, 410], [88, 410]], "orange", { edge: "brown", press: 1, width: 6 });
      cat(sheet, 118, 330, 78, "orange", { stripes: true, tail: -1 });
      sheet.within(142, 420, 0.5, () => engine(sheet));
      cat(sheet, 372, 330, 74, "grey", { mood: "asleep", tail: 1 });
      sheet.sides([[36, 430], [384, 430], [378, 554], [42, 554]], "red", { edge: "brown", press: 1, width: 11 }).sides([[26, 408], [394, 408], [396, 442], [24, 442]], "yellow", { edge: "orange", press: 1, width: 10 });
      sheet.sides([[54, 462], [314, 462], [314, 534], [54, 534]], "white", { edge: "brown", press: 1, width: 7 });
      write(sheet, "BISCUITS", 184, 520, 62, "red");
    },
    foil: [{ points: [[28, 414], [392, 414], [393, 438], [27, 438]], tint: 20 }],
  },
  rubber: {
    width: 640, height: 500, close: 34, peel: [0.75, 50],
    draw: (sheet) => {
      duck(sheet, 330, 316, 188, { mood: "worried" });
      // Bare paper, up to where the rubber has come.
      const bare: readonly Point[] = [[352, 90], [334, 150], [360, 214], [330, 286], [358, 356], [336, 462], [440, 462], [530, 400], [574, 310], [580, 180], [480, 90]];
      sheet.flat(bare, "#fffdf6");
      for (const [from, to] of [[[372, 236], [470, 214]], [[366, 300], [520, 262]], [[374, 366], [500, 344]]] as const) sheet.line([from, to], "butter", 24, 0.4);
      dashes(sheet, [[372, 276], [450, 268], [540, 200], [534, 330], [466, 420], [360, 448]], "orange", { width: 10, long: 24, gap: 18 });
      sheet.shape(turnedBox(500, 150, 290, 156, -0.72), "pink", solid("red", 12));
      sheet.sides(turnedBox(532, 122, 128, 168, -0.72), "blue", { edge: "navy", press: 1, width: 9 });
      for (const [x, y, size] of [[396, 398, 13], [446, 426, 10], [420, 330, 9], [480, 384, 12]] as const) sheet.ball(x, y, size * 1.6, size, "pink", solid("red", 5));
    },
    foil: [{ points: turnedBox(532, 122, 118, 158, -0.72), tint: 200, strength: 0.55 }],
  },
  cats: {
    width: 620, height: 640, peel: [2.75, 52],
    draw: (sheet) => {
      for (const [x, y, size, color, mood] of [[120, 118, 116, "grey", "asleep"], [310, 88, 128, "orange", "pleased"], [500, 118, 116, "purple", "oh"], [214, 146, 108, "pink", "smug"], [406, 146, 108, "lime", "pleased"]] as const) cat(sheet, x, y, size, color, { mood, body: false, stripes: color === "orange" });
      sheet.sides([[30, 184], [590, 184], [570, 452], [50, 452]], "tan", { edge: "brown", press: 1, width: 13 });
      sheet.sides([[30, 184], [590, 184], [588, 226], [33, 226]], "amber", { edge: "brown", press: 1, width: 10 });
      sheet.sides([[268, 186], [352, 186], [350, 330], [270, 330]], "butter", { edge: "orange", press: 1, width: 7 });
      cat(sheet, 146, 344, 100, "tan", { stripes: true, body: false, mood: "oh" });
      sheet.line(closed(ring(146, 338, 72, 68)), "brown", 12, 1);
      cat(sheet, 472, 344, 100, "sky", { body: false });
      sheet.line(closed(ring(472, 338, 72, 68)), "brown", 12, 1);
      flatRobot(sheet, 310, 640);
    },
    foil: [{ points: [[270, 190], [350, 190], [348, 328], [272, 328]], tint: 30, strength: 0.6 }],
  },
  yams: {
    width: 620, height: 540, peel: [0.7, 62],
    draw: (sheet) => {
      sheet.shape(sunburst(310, 172, 148, 206), "yellow", solid("orange", 8));
      const colors: readonly Color[] = ["purple", "orange", "lilac", "brown", "orange", "purple", "lilac"];
      for (let row = 0; row < 3; row++) {
        const count = 4 + row;
        for (let i = 0; i < count; i++) {
          const aside = i - (count - 1) / 2;
          yam(sheet, 310 + aside * 104 + (sheet.random.next() - 0.5) * 12, 318 + row * 78 + Math.abs(aside) * 8, 74, colors[(i * 5 + row * 3) % 7]!, (sheet.random.next() - 0.5) * 0.8);
        }
      }
      sandwich(sheet, 310, 168, 1);
      sheet.box(196, 408, 236, 72, "white", { press: 1, edge: "red", width: 9 }, -0.04);
      write(sheet, "1,000,001", 316, 456, 58, "red", -0.04);
    },
    foil: [{ points: sunburst(310, 172, 142, 196), on: ["yellow"], tint: 30, strength: 0.62 }],
  },
  twins: {
    width: 650, height: 600, peel: [2.4, 22],
    draw: (sheet) => {
      for (const [x, y] of [[110, 224], [325, 224], [540, 224], [110, 506], [540, 506]] as const) {
        sheet.line([[x + 70, y + 20], [x + 74, y - 84]], "brown", 15, 1);
        hamster(sheet, x, y, 82, "tan");
        bobbleHat(sheet, x, y - 58, 56, "red", "yellow");
        sheet.box(x - 70, y - 210, 152, 78, "white", { edge: "blue", press: 1, width: 8 });
        write(sheet, "FISH", x + 6, y - 150, 66, "blue");
      }
      // And one who has worked it out by himself.
      sheet.line([[372, 530], [378, 460]], "brown", 13, 1);
      hamster(sheet, 325, 540, 54, "grey");
      sheet.box(284, 346, 92, 116, "yellow", { edge: "orange", press: 1, width: 10 });
      write(sheet, "4", 330, 444, 122, "red");
    },
    foil: [{ points: [[288, 350], [372, 350], [372, 458], [288, 458]], on: ["yellow"], tint: 40, strength: 0.6 }],
  },
  doorman: {
    width: 620, height: 640, peel: [0.7, 52],
    draw: (sheet) => {
      pegDoll(sheet, 220, 632);
      sheet.shape([[106, 138], [112, 82], [220, 46], [328, 82], [334, 138]], "red", solid("black", 12)).sides([[100, 128], [340, 128], [344, 158], [96, 158]], "yellow", { edge: "orange", press: 1, width: 8 });
      sheet.stamp("NOT TODAY", 220, 196, 52, -0.04);
      sheet.line([[220, 362], [220, 542]], "ember", 9, 1);
      for (const y of [390, 446, 502]) for (const side of [-1, 1]) sheet.ball(220 + side * 38, y, 19, 19, "yellow", solid("orange", 6));
      // The crayon forgets a shape now and then, and must not forget this one.
      sheet.shape([[514, 470], [500, 532], [508, 566], [588, 566], [596, 532], [582, 470]], "purple", solid("purple"));
      cat(sheet, 548, 440, 116, "purple", { mood: "worried", tail: 1 });
      duck(sheet, 452, 582, 74, { mood: "worried" });
    },
    foil: [{ points: [[150, 362], [290, 362], [290, 530], [150, 530]], on: ["yellow"], tint: 30, strength: 0.75 }],
  },
  robot: {
    width: 660, height: 580, close: 32, peel: [2.4, 52],
    draw: (sheet) => {
      sheet.line([[190, 92], [170, 34]], "pencil", 14, 1).ball(168, 28, 20, 20, "red", solid("ember", 7));
      sheet.sides([[62, 86], [330, 78], [336, 296], [66, 300]], "silver", { edge: "charcoal", press: 1, width: 12 });
      for (const side of [-1, 1]) sheet.ball(198 + side * 62, 156, 34, 36, "white", solid("charcoal", 9)).dot(198 + side * 62 + 8, 162, 27);
      sheet.sides([[92, 214], [306, 210], [302, 274], [98, 278]], "white", { edge: "charcoal", press: 1, width: 9 }).line([[94, 246], [304, 242]], "charcoal", 7, 1, 0.6);
      for (let x = 122; x < 300; x += 30) sheet.line([[x, 214], [x + 1, 276]], "charcoal", 7, 1, 0.6);
      sheet.sides([[80, 312], [330, 312], [320, 568], [90, 568]], "flame", { edge: "ember", press: 1, width: 12 }).sides([[120, 350], [288, 350], [284, 494], [124, 494]], "cream", { edge: "charcoal", press: 1, width: 9 });
      for (const [x, color] of [[158, "red"], [204, "yellow"], [250, "green"]] as const) sheet.ball(x, 460, 16, 16, color, solid("charcoal", 6));
      sheet.line([[148, 398], [262, 398]], "charcoal", 11, 1);
      // The thumb is most of it.
      sheet.line([[326, 372], [400, 434], [440, 440]], "pencil", 46, 1);
      sheet.shape([[430, 384], [436, 352], [470, 306], [478, 236], [506, 214], [540, 234], [544, 300], [534, 350], [612, 352], [632, 380], [626, 520], [600, 542], [456, 542], [430, 510]], "silver", solid("charcoal", 13));
      for (const y of [398, 446, 494]) sheet.line([[540, y], [624, y]], "charcoal", 9, 1, 1);
      // What isn't there any more.
      sheet.sides([[384, 22], [646, 28], [640, 186], [388, 182]], "cream", { edge: "brown", press: 1, width: 11 }).dot(422, 62, 22, "pencil");
      dashes(sheet, [[422, 74], [422, 160]], "grey", { width: 9, long: 15, gap: 13 });
      write(sheet, "key", 536, 96, 66, "red", -0.03);
      write(sheet, "was here", 536, 152, 54, "red", -0.03);
    },
    foil: [{ points: [[126, 356], [284, 356], [280, 490], [130, 490]], on: ["cream"], tint: 190, strength: 0.5, isPale: true }],
  },
  words: {
    width: 640, height: 580, peel: [-0.72, 48],
    draw: (sheet) => {
      sheet.sides([[92, 26], [548, 20], [550, 424], [90, 426]], "white", { edge: "blue", press: 1, width: 13 }).sides([[90, 22], [550, 18], [550, 92], [90, 96]], "blue", { edge: "navy", press: 1, width: 10 });
      for (const [x, color] of [[132, "red"], [180, "yellow"], [228, "green"]] as const) sheet.ball(x, 57, 17, 17, color, solid("navy", 6));
      for (const side of [-1, 1]) sheet.ball(320 + side * 92, 176, 28, 34, "black", solid("black", 6)).dot(320 + side * 92 - 8, 164, 13, "white");
      sheet.shape([[210, 236], [262, 268], [320, 278], [378, 268], [430, 236], [404, 300], [320, 328], [236, 300]], "red", solid("black", 10));
      // Everything they had.
      sheet.line([[128, 516], [128, 408]], "pencil", 17, 1).sides([[84, 412], [172, 412], [150, 318], [106, 318]], "yellow", { edge: "orange", press: 1, width: 10 }).sides([[92, 512], [164, 512], [170, 540], [86, 540]], "red", { edge: "brown", press: 1, width: 8 });
      house(sheet, 516, 536, 150, { wall: "pink", roof: "green" });
      for (const side of [-1, 1]) sheet.ball(258 + side * 44, 378, 23, 23, "brown", solid("cocoa", 7));
      sheet.ball(258, 496, 62, 58, "brown", solid("cocoa", 9)).ball(258, 414, 58, 52, "brown", solid("cocoa", 9)).ball(258, 430, 27, 20, "cream", solid("cocoa", 5)).dot(236, 402, 12).dot(280, 402, 12).dot(258, 424, 12);
      duck(sheet, 390, 490, 62, { mood: "worried" });
      for (const side of [-1, 1]) {
        const arm = [[320 + side * 230, 260], [320 + side * 298, 350], [320 + side * 282, 470], [320 + side * 170, 548], [320 + side * 34, 556]] as const;
        sheet.line(arm, "navy", 44, 1, 2).line(arm, "sky", 28, 1, 1).ball(320 + side * 30, 554, 34, 27, "white", solid("navy", 9));
      }
    },
    foil: [{ points: [[94, 26], [546, 22], [546, 88], [94, 92]], on: ["blue"], tint: 200, strength: 0.5 }],
  },
  snooze: {
    width: 760, height: 540, peel: [2.4, 48],
    draw: (sheet) => {
      sheet.sides([[16, 156], [74, 156], [74, 520], [16, 520]], "brown", { edge: "cocoa", press: 1, width: 11 }).sides([[404, 344], [450, 344], [450, 520], [404, 520]], "brown", { edge: "cocoa", press: 1, width: 11 });
      sheet.shape([[80, 236], [208, 224], [214, 322], [84, 330]], "white", solid("sky", 9));
      for (const side of [-1, 1]) sheet.ball(216 + side * 78, 140, 44, 36, "yellow", solid("orange", 10), side * 0.6);
      sheet.ball(216, 246, 134, 132, "red", solid("ember", 13)).ball(216, 246, 104, 102, "cream", solid("ember", 8));
      for (let i = 0; i < 12; i += 3) sheet.dot(216 + Math.sin(i * 0.524) * 84, 246 - Math.cos(i * 0.524) * 84, 12);
      sheet.line([[216, 246], [216, 182]], "charcoal", 13, 1, 0.6).line([[216, 246], [262, 268]], "charcoal", 13, 1, 0.6).dot(216, 246, 20, "red");
      for (const [x, y, size] of [[384, 214, 84], [430, 158, 108]] as const) write(sheet, "z", x, y, size, "blue", -0.1);
      sheet.shape([[120, 150], [170, 84], [260, 40], [352, 74], [300, 104], [312, 154], [214, 124]], "blue", solid("navy", 11)).ball(360, 84, 25, 25, "white", solid("sky", 8));
      sheet.line([[116, 160], [214, 126], [318, 162]], "white", 27, 1);
      sheet.shape([[60, 366], [140, 344], [260, 350], [414, 360], [416, 488], [60, 490]], "green", solid("green", 12));
      for (const [x, y] of [[112, 412], [196, 446], [282, 404], [360, 444]] as const) sheet.dot(x, y, 27, "yellow");
      plushRaccoon(sheet, 604, 520);
      // It didn't even need to break one.
      for (const [color, thick] of [["orange", 32], ["yellow", 17]] as const) key(sheet, 578, 404, 136, color, 1, thick);
      for (const [from, to] of [[[550, 366], [548, 384]], [[658, 366], [664, 390]]] as const) sheet.line([from, to], "charcoal", 30, 1, 0.5);
    },
    foil: [{ points: [...ring(138, 140, 60, 50), [138, 140], [294, 140], ...ring(294, 140, 60, 50)], on: ["yellow"], tint: 30, strength: 0.62 }],
  },
  "stayed-up": {
    width: 560, height: 680, peel: [0.75, 46],
    draw: (sheet) => {
      // Each stands a bit further out than the one below, and it holds.
      for (const { x, y, size, turn, color } of LEANING_TOWER) woodenBox(sheet, x, y, size, turn, color);
      duck(sheet, 394, 162, 116, { mood: "asleep" });
      for (const [x, y, size] of [[170, 130, 78], [108, 80, 104]] as const) write(sheet, "z", x, y, size, "blue", -0.1);
    },
    foil: [{ points: turnedBox(210, 482, 150 * 0.86, 150 * 0.52, 0.06), on: ["amber"], tint: 20, strength: 0.6 }],
  },

  // ---- The toys ----

  sock: {
    width: 620, height: 430, peel: [2.3, 60],
    draw: (sheet) => {
      sheet.within(SOCK.x, SOCK.y, SOCK.size, () => {
        sheet.shape([[118, 118], [258, 110], [264, 262], [312, 284], [438, 278], [512, 314], [518, 388], [470, 432], [180, 436], [116, 402], [104, 300]], "charcoal", solid("black", 13));
        for (let x = 138; x < 250; x += 20) sheet.line([[x, 128], [x + 1, 178]], "slate", 8, 1);
        sheet.line([[114, 194], [260, 188]], "black", 9, 1).sides([[122, 392], [176, 430], [210, 432], [118, 352]], "slate", { edge: "black", press: 0.95, width: 7 });
        // Somebody lives in it.
        sheet.ball(446, 350, 80, 74, "black", solid("pencil", 11)).ball(452, 352, 62, 60, "yellow", solid("orange", 9));
        sheet.ball(462, 332, 14, 15, "white", solid("black", 6)).dot(466, 334, 12);
        sheet.sides([[494, 326], [596, 356], [494, 388]], "orange", { edge: "red", press: 1, width: 9 }).line([[500, 358], [566, 357]], "red", 7, 1, 0.5);
      });
    },
    foil: [{ points: placed([[122, 126], [254, 118], [256, 184], [116, 190]], SOCK.x, SOCK.y, SOCK.size), tint: 190, strength: 0.38 }],
  },
  fox: {
    width: 680, height: 560, peel: [2.3, 52],
    draw: (sheet) => {
      mask(sheet, "fox", 252, 292, 232);
      sheet.line([[606, 330], [604, 480]], "brown", 17, 1);
      duck(sheet, 556, 484, 88, { mood: "smug" });
      sheet.box(516, 196, 162, 132, "white", { edge: "red", press: 1, width: 11 }, -0.04);
      write(sheet, "NO", 598, 296, 112, "red", -0.04);
    },
    foil: [{ points: placed([[92, -122], [102, -52], [104, 26], [88, 74], [48, 60], [56, 26], [42, -8], [20, 2], [15, -62], [28, -62]], 252, 292, 2.32), on: ["flame", "coral", "ember"], tint: 20, strength: 0.42 }],
  },
  kitten: {
    width: 760, height: 540, peel: [2.4, 46],
    draw: (sheet) => {
      kitten(sheet, 178, 512, 312, TABBY);
      kitten(sheet, 546, 512, 312, GREY);
      kitten(sheet, 374, 536, 154, { ...TABBY, stripes: "charcoal" });
    },
    foil: ([[178, 1.56], [546, 1.56]] as const).flatMap(([x, size]) => [-47, 47].map((aside) => ({ points: ring(x + aside * size, 512 - 209 * size, 24 * size, 26 * size), on: ["orange"] as const, tint: 30, strength: 0.7 }))),
  },
  pizza: {
    width: 700, height: 500, peel: [-2.4, 52],
    draw: (sheet) => {
      sheet.sides([[92, 26], [500, 18], [510, 262], [84, 270]], "tan", { edge: "brown", press: 1, width: 14 });
      sheet.ball(296, 146, 92, 88, "red", solid("ember", 10)).ball(296, 146, 66, 62, "butter", solid("orange", 7));
      for (const [x, y] of [[270, 124], [320, 130], [290, 172]] as const) sheet.dot(x, y, 24, "red");
      sheet.sides([[84, 270], [510, 262], [576, 430], [24, 438]], "cream", { edge: "brown", press: 1, width: 14 }).sides([[24, 438], [576, 430], [570, 482], [32, 490]], "tan", { edge: "brown", press: 1, width: 14 });
      sheet.shape([[180, 300], [428, 294], [300, 420]], "yellow", solid("orange", 12)).line([[168, 300], [300, 284], [442, 294]], "brown", 38, 1);
      for (const [x, y] of [[250, 330], [356, 326], [302, 372]] as const) sheet.ball(x, y, 23, 17, "red", solid("ember", 6));
      duck(sheet, 594, 384, 88, { mood: "oh" });
    },
    foil: [{ points: [[196, 312], [414, 306], [300, 410]], on: ["yellow"], tint: 30, strength: 0.6 }],
  },
  horse: {
    width: 780, height: 530, peel: [2.4, 24],
    draw: (sheet) => {
      potato(sheet, 696, 466, 74);
      sheet.within(436, 524, 1.08, () => unicorn(sheet));
      duck(sheet, 118, 436, 84, { way: -1 });
      lemon(sheet, 276, 388, 34);
    },
    foil: [{ points: placed([[-88, -336], [-54, -350], [-130, -470]], 436, 524, 1.08), tint: 40, strength: 0.7, isPale: true }],
  },
  shoes: {
    width: 700, height: 500, peel: [0.7, 48],
    draw: (sheet) => {
      sheet.sides([[150, 66], [616, 36], [634, 190], [160, 216]], "orange", { edge: "brown", press: 1, width: 13 });
      sneaker(sheet, 296, 330, 176);
      sneaker(sheet, 478, 346, 176);
      sheet.sides([[92, 306], [672, 300], [650, 466], [114, 472]], "orange", { edge: "brown", press: 1, width: 14 });
      write(sheet, "do not wear", 384, 418, 104, "white", -0.01);
      // Somebody has.
      for (const [x, y] of [[52, 452], [24, 372]] as const) sheet.ball(x, y, 38, 19, "brown", solid("cocoa", 6), -0.5).ball(x - 30, y + 26, 14, 13, "brown", solid("cocoa", 5));
    },
    foil: [{ points: placed([[-90, -142], [-24, -146], [-22, -124], [-90, -120]], 478, 346, 1.76), on: ["teal"], tint: 150, strength: 0.7 }],
  },
  safe: {
    width: 730, height: 470, peel: [-0.72, 74],
    draw: (sheet) => sheet.within(34, 0, 1, () => {
      for (const x of [212, 414]) sheet.box(x, 410, 56, 34, "charcoal", { press: 1 });
      sheet.shape([[176, 24], [196, 4], [486, 2], [506, 22], [508, 398], [488, 418], [196, 420], [176, 400]], "jade", solid("green", 13)).sides([[208, 38], [474, 36], [476, 386], [208, 388]], "jade", { edge: "green", press: 0.9, width: 9 });
      for (const y of [86, 296]) sheet.box(188, y, 24, 52, "silver", { edge: "pencil", press: 1, width: 7 });
      sheet.ball(304, 150, 84, 84, "charcoal", solid("black"));
      const at = (angle: number, far: number): Point => [304 + Math.cos(angle) * far, 150 + Math.sin(angle) * far];
      for (let i = 0; i < 12; i++) sheet.line([at(i * 0.524, 60), at(i * 0.524, 74)], "white", 8, 1, 0.4);
      sheet.ball(304, 150, 32, 32, "silver", solid("pencil", 6)).line([[304, 148], [324, 106]], "white", 9, 1, 0.5);
      for (const [color, wide] of [["pencil", 23], ["silver", 14]] as const) for (const turn of [-1.57, 0.52, 2.62]) sheet.line([[432, 156], [432 + Math.cos(turn) * 40, 156 + Math.sin(turn) * 40]], color, wide, 1, 0.5);
      for (const [x, color] of [[270, "red"], [406, "blue"]] as const) sheet.ball(x, 312, 36, 36, color, solid(color)).dot(x, 304, 23).line([[x, 306], [x, 330]], "black", 12, 1, 0.5);
      wholeRobot(sheet, 34, 444, 0.92, [[-104, -62], [100, -158]]);
      key(sheet, 152, 296, 50, "red", 1);
      duck(sheet, 606, 386, 74);
      key(sheet, 512, 354, 48, "blue", -1);
    }),
    foil: [{ points: ring(338, 150, 80), on: ["charcoal"], tint: 200, strength: 0.5 }],
  },
  mug: {
    width: 700, height: 510, peel: [0.7, 50],
    draw: (sheet) => {
      const handle: readonly Point[] = [[560, 190], [660, 182], [676, 290], [562, 344]];
      sheet.line(handle, "orange", 66, 1).line(handle, "yellow", 44, 1, 1);
      sheet.shape([[228, 112], [572, 110], [568, 410], [530, 480], [272, 484], [232, 412]], "yellow", solid("orange", 14));
      sheet.shape([[216, 112], [262, 84], [400, 74], [538, 82], [584, 110], [538, 140], [400, 150], [262, 142]], "white", solid("orange", 11)).fill(ring(400, 112, 148, 22), "brown", { press: 1 });
      write(sheet, "gm", 400, 378, 280, "red");
      duck(sheet, 120, 420, 82, { way: -1 });
      sheet.shape([[24, 170], [40, 140], [170, 138], [188, 170], [184, 262], [164, 282], [142, 282], [146, 330], [104, 282], [40, 280], [22, 258]], "white", solid("blue", 10));
      write(sheet, "gm", 106, 246, 116, "blue");
    },
    foil: [{ points: [[576, 150], [700, 150], [700, 360], [576, 372]], on: ["yellow"], tint: 30, strength: 0.65 }],
  },
  nobody: {
    width: 660, height: 560, peel: [2.4, 40],
    draw: (sheet) => {
      mask(sheet, "nobody", 250, 298, 236);
      sheet.within(264, 316, 1.36, () => sheet.sides([[-52, -4], [-92, 14], [-50, 32]], "orange", { edge: "red", press: 1, width: 7 }).ball(0, 0, 54, 54, "yellow", solid("orange", 8)).dot(-18, -12, 19));
      duck(sheet, 542, 470, 98);
    },
    foil: [{ points: ring(250, 298, 134, 172), on: ["silver"], tint: 200, strength: 0.6 }],
  },
  drive: {
    width: 600, height: 600, peel: [2.4, 40],
    draw: (sheet) => {
      sheet.within(262, 176, 1.36, () => disk(sheet));
      sheet.box(332, 16, 222, 216, "butter", { edge: "orange", press: 1, width: 10 }, 0.07);
      for (const [i, word] of ["don’t", "throw", "away"].entries()) write(sheet, word, 438 - i * 4, 80 + i * 62, 72, "red", 0.07);
      sheet.sides([[122, 358], [424, 352], [396, 580], [150, 584]], "jade", { edge: "green", press: 1, width: 14 }).sides([[96, 326], [446, 318], [450, 366], [98, 374]], "jade", { edge: "green", press: 1, width: 13 });
      for (const x of [204, 272, 340]) sheet.line([[x, 402], [272 + (x - 272) * 0.86, 550]], "green", 13, 1);
    },
    foil: [{ points: placed([[-172, -104], [168, -114], [174, 104], [-166, 114]], 262, 176, 1.36), on: ["silver"], tint: 190, strength: 0.42 }],
  },
  keeper: {
    width: 720, height: 560, peel: [2.4, 40],
    draw: (sheet) => {
      const lean = (angle: number, points: readonly Point[]): Point[] => points.map(([x, y]) => [250 + (x * Math.cos(angle) - y * Math.sin(angle)) * 1.5, 456 + (x * Math.sin(angle) + y * Math.cos(angle)) * 1.5]);
      const long = (wide: number): Point[] => [[-wide, 0], [-wide * 0.7, wide * 0.8], [0, wide * 1.08], [wide * 0.7, wide * 0.8], [wide, 0], [wide, -250], [wide * 0.8, -278], [-wide * 0.8, -278], [-wide, -250]];
      sheet.shape(lean(0.2, long(58)), "charcoal", solid("black", 14)).sides(lean(0.2, [[-44, -258], [44, -258], [44, -116], [-44, -116]]), "black", { edge: "pencil", press: 1, width: 9 });
      sheet.shape(lean(-0.5, long(52)), "silver", solid("pencil", 14)).ball(250, 456, 44, 44, "charcoal", solid("pencil", 13)).ball(250, 456, 18, 18, "tan", solid("black", 6));
      write(sheet, "NO", 308, 210, 112, "white", 0.2);
      duckThief(sheet, 580, 452, 134);
    },
    foil: [{ points: ([[-46, -30], [-46, -250], [46, -250], [46, -30]] as const).map(([x, y]) => [250 + (x * Math.cos(0.5) + y * Math.sin(0.5)) * 1.5, 456 + (y * Math.cos(0.5) - x * Math.sin(0.5)) * 1.5] as const), on: ["silver"], tint: 200, strength: 0.5 }],
  },
  cube: {
    width: 740, height: 500, peel: [2.4, 44],
    draw: (sheet) => {
      sheet.sides([[20, 268], [298, 336], [370, 470], [316, 442], [286, 404], [20, 344]], "orange", { edge: "brown", press: 1, width: 14 });
      sheet.sides([[720, 268], [474, 336], [404, 470], [462, 442], [490, 404], [720, 344]], "orange", { edge: "brown", press: 1, width: 14 });
      for (const [from, to] of [[[324, 392], [306, 424]], [[452, 392], [470, 424]]] as const) sheet.line([from, to], "brown", 12, 1, 1);
      block(sheet, 382, 210, 164);
      sheet.line([[540, 184], [580, 200], [606, 196]], "red", 17, 1, 1);
      duck(sheet, 650, 222, 74, { mood: "worried" });
    },
    foil: [{ points: [[546, 125], [382, 210], [382, 400], [546, 312]], on: ["charcoal"], tint: 210, strength: 0.5 }],
  },
  cap: {
    width: 620, height: 640, peel: [0.7, 44],
    draw: (sheet) => sheet.within(-114, 60, 1.28, () => {
      for (const side of [-1, 1]) sheet.ball(330 + side * 158, 288, 60, 66, "cocoa", solid("black", 11)).ball(330 + side * 160, 290, 34, 40, "peach", solid("cocoa", 6));
      sheet.shape([[184, 290], [204, 190], [276, 148], [384, 148], [456, 190], [476, 290], [448, 394], [376, 442], [284, 442], [212, 394]], "cocoa", solid("black", 12)).shape([[232, 262], [266, 216], [318, 224], [330, 240], [342, 224], [394, 216], [428, 262], [416, 318], [440, 360], [400, 410], [330, 424], [260, 410], [220, 360], [244, 318]], "peach", solid("brown", 7));
      for (const side of [-1, 1]) sheet.dot(330 + side * 48, 280, 28).dot(330 + side * 48 - 7, 272, 10, "white").dot(330 + side * 12, 326, 9, "brown");
      sheet.line([[262, 352], [294, 380], [330, 388], [366, 380], [398, 352]], "brown", 12, 1, 1);
      sheet.shape([[196, 152], [180, 92], [236, 50], [330, 36], [424, 50], [480, 92], [464, 152], [330, 140]], "white", solid("pencil", 10)).shape([[204, 134], [330, 120], [456, 134], [458, 170], [330, 158], [202, 170]], "charcoal", solid("black", 8)).shape([[208, 168], [330, 158], [452, 168], [436, 200], [330, 214], [224, 200]], "black", solid("black", 8));
      sheet.line([[330, 66], [330, 114]], "orange", 12, 1, 0.6).line([[300, 92], [312, 110], [330, 117], [348, 110], [360, 92]], "orange", 12, 1, 0.6).line([[312, 78], [348, 78]], "orange", 10, 1, 0.6);
      sheet.sides([[268, 40], [392, 38], [370, 6], [344, 6], [328, -40], [306, 8], [286, 8]], "white", { edge: "pencil", press: 1, width: 9 });
    }),
    foil: [{ points: placed([[290, 56], [370, 56], [370, 122], [290, 122]], -114, 60, 1.28), on: ["orange"], tint: 30, strength: 0.75 }],
  },

  // ---- The masks ----

  me: {
    width: 640, height: 580, peel: [2.4, 44],
    draw: (sheet) => {
      sheet.line([[270, 60], [250, 24], [284, 12], [294, 40], [270, 62]], "brown", 13, 1);
      sheet.shape(ring(270, 312, 252), "brown", solid("cocoa", 14)).shape(ring(270, 312, 214), "ice", solid("sky"));
      // Nobody in it, only light.
      for (const [from, to, wide] of [[[128, 330], [270, 158], 40], [[178, 392], [366, 166], 22]] as const) sheet.line([from, to], "white", wide, 1, 0.5);
      duck(sheet, 552, 474, 86);
    },
    foil: [{ points: ring(270, 312, 206), on: ["ice"], tint: 190, strength: 0.6 }],
  },
  glasses: {
    width: 660, height: 560, peel: [0.7, 60],
    draw: (sheet) => {
      duck(sheet, 380, 372, 206);
      mask(sheet, "glasses", 214, 218, 208);
    },
    foil: [{ points: [[0, 130], [432, 130], [432, 300], [0, 300]], on: ["white"], tint: 190, strength: 0.5, isPale: true }],
  },
  squares: {
    width: 520, height: 520, peel: [0.7, 56],
    draw: (sheet) => {
      sheet.sides([[56, 56], [464, 56], [464, 464], [56, 464]], "slate", { edge: "slate", press: 1, width: 8 });
      mask(sheet, "squares", 262, 264, 200);
      for (const side of [[[8, 8], [512, 8], [464, 56], [56, 56]], [[512, 8], [512, 512], [464, 464], [464, 56]], [[512, 512], [8, 512], [56, 464], [464, 464]], [[8, 512], [8, 8], [56, 56], [56, 464]]] as const) sheet.sides(side, "yellow", { edge: "orange", press: 1, width: 9 });
    },
    foil: [{ points: frameOf(56, 56, 464, 464, 48), on: ["yellow"], tint: 30, strength: 0.62 }],
  },
  ghost: {
    width: 640, height: 480, peel: [2.4, 66],
    draw: (sheet) => {
      mask(sheet, "ghost", 240, 246, 226);
      for (const side of [-1, 1]) sheet.flat(ring(240 + side * 60, 188, 48, 76), "#fffdf6").flat(ring(240 + side * 60, 188, 32, 58), "#3b3a44");
      duckWearing(sheet, "ghost", 556, 412, 76);
    },
    foil: [{ points: [...placed(GHOST.slice(6), 240, 246, 2.26).filter(([, y]) => y > 380), [40, 380], [440, 380]], on: ["white"], tint: 190, strength: 0.75, isPale: true }],
  },
  toad: {
    width: 720, height: 480, peel: [2.4, 44],
    draw: (sheet) => {
      sheet.shape([[60, 214], [140, 50], [430, 40], [480, 160], [560, 240], [566, 330], [500, 366], [90, 366], [28, 330], [28, 250]], "charcoal", solid("charcoal", 14));
      mask(sheet, "toad", 296, 206, 268);
      duck(sheet, 618, 384, 80, { mood: "oh" });
      sheet.shape([[506, 72], [526, 46], [690, 44], [712, 72], [708, 146], [684, 168], [624, 170], [606, 218], [590, 170], [528, 168], [506, 146]], "white", solid("green", 10));
      write(sheet, "croak", 609, 134, 78, "green");
    },
    foil: [{ points: placed([[-88, -16], [66, -16], [66, 14], [-88, 14]], 296, 206, 2.68), on: ["butter"], tint: 40, strength: 0.65 }],
  },
  cow: {
    width: 720, height: 560, peel: [2.4, 40],
    draw: (sheet) => {
      mask(sheet, "cow", 268, 296, 232);
      duckWearing(sheet, "cow", 600, 470, 92);
      sheet.shape([[528, 182], [550, 150], [690, 148], [712, 182], [708, 262], [684, 286], [610, 288], [580, 336], [576, 286], [548, 284], [526, 260]], "white", solid("red", 10));
      write(sheet, "moo", 619, 248, 92, "red");
    },
    foil: [-1, 1].map((side) => ({ points: placed(([[34, -54], [74, -72], [84, -112], [100, -100], [92, -62], [62, -42]] as const).map(([x, y]) => [x * side, y] as const), 268, 296, 2.32), on: ["cream"] as const, tint: 30, strength: 0.8, isPale: true })),
  },

  // ---- What is in the shop windows ----

  sushi: {
    width: 640, height: 500, peel: [0.7, 44],
    draw: (sheet) => {
      sheet.box(20, 396, 600, 62, "tan", { edge: "brown", press: 1, width: 13 }).box(76, 456, 60, 38, "brown", { press: 1 }).box(500, 456, 60, 38, "brown", { press: 1 });
      sheet.shape([[330, 252], [596, 240], [608, 396], [330, 400]], "charcoal", solid("black", 13));
      roll(sheet, 330, 326, 72);
      for (const x of [96, 226]) roll(sheet, x, 334, 62);
      sheet.shape([[264, 366], [250, 326], [306, 200], [410, 86], [444, 114], [352, 236]], "silver", solid("grey", 12)).line([[278, 340], [334, 218], [422, 114]], "white", 11, 1);
      sheet.line([[392, 58], [470, 128]], "yellow", 30, 1).line([[442, 82], [536, 16]], "red", 50, 1);
      for (const [x, y] of [[466, 66], [498, 43]] as const) sheet.dot(x, y, 20, "white");
    },
    foil: [{ points: [[264, 366], [250, 326], [306, 200], [410, 86], [444, 114], [352, 236]], on: ["silver"], tint: 190, strength: 0.6 }],
  },
  judge: {
    width: 700, height: 600, peel: [2.4, 44],
    draw: (sheet) => {
      sheet.box(196, 14, 300, 286, "ice", { edge: "orange", press: 1, width: 24 });
      for (const side of [-1, 1]) sheet.ball(346 + side * 92, 156, 33, 72, "brown", solid("cocoa"), side * -0.25);
      sheet.ball(346, 150, 92, 90, "amber", solid("brown", 11)).ball(346, 194, 48, 38, "cream", solid("brown", 8)).ball(346, 176, 19, 14, "black", solid("black", 6));
      for (const side of [-1, 1]) sheet.dot(346 + side * 36, 130, 22);
      for (const [i, x] of [116, 336, 556].entries()) {
        duck(sheet, x, 496, 82);
        sheet.within(x + 66, 360, 1.24, () => sign(sheet, 0, 0, i === 2 ? "no" : "yes", i === 2 ? "red" : "green"));
      }
      sheet.box(8, 540, 684, 52, "purple", { edge: "purple", press: 1, width: 13 });
      sheet.line([[540, 236], [650, 166]], "tan", 25, 1).sides(turnedBox(560, 200, 82, 130, 0.98), "brown", { edge: "cocoa", press: 1, width: 12 });
    },
    foil: [{ points: turnedBox(560, 200, 72, 120, 0.98), on: ["brown"], tint: 20, strength: 0.6 }],
  },
  passenger: {
    width: 700, height: 500, peel: [2.4, 44],
    draw: (sheet) => {
      sheet.ball(560, 58, 56, 50, "white", solid("purple", 12)).shape([[454, 470], [454, 146], [484, 102], [636, 102], [666, 146], [666, 470]], "purple", solid("purple", 14)).box(432, 456, 256, 38, "white", { edge: "grey", press: 1, width: 11 });
      sheet.box(476, 150, 168, 122, "white", { edge: "black", press: 1, width: 10 });
      write(sheet, "PAID", 560, 236, 80, "green");
      for (const y of [320, 360, 400]) sheet.line([[500, y], [620, y]], "white", 14, 1);
      sheet.line([[454, 244], [416, 262], [412, 340], [436, 400], [462, 380]], "charcoal", 18, 1);
      car(sheet, 212, 440, 180);
    },
    foil: [{ points: [[482, 156], [638, 156], [638, 266], [482, 266]], on: ["white"], tint: 190, strength: 0.7, isPale: true }],
  },
  pieces: {
    width: 800, height: 480, peel: [2.4, 44],
    draw: (sheet) => {
      const brick = (x: number, y: number, size: number, hasDoor = false) => {
        sheet.box(x, y, size, size, "cream", { edge: "brown", press: 1, width: 11 });
        if (hasDoor) sheet.box(x + size * 0.28, y + size * 0.24, size * 0.44, size * 0.74, "red", { edge: "brown", press: 1, width: 8 }).dot(x + size * 0.6, y + size * 0.62, 12, "yellow");
        else sheet.box(x + size * 0.24, y + size * 0.22, size * 0.52, size * 0.52, "sky", { edge: "charcoal", press: 1, width: 8 });
      };
      sheet.box(48, 32, 44, 110, "red", { edge: "brown", press: 1, width: 10 });
      sheet.sides([[2, 218], [143, 40], [284, 218]], "jade", { edge: "green", press: 1, width: 14 });
      for (const [x, y] of [[18, 230], [146, 230], [18, 358], [146, 358]] as const) brick(x, y, 120, x > 100 && y > 300);
      // Each goes off with one.
      for (const [x, y] of [[414, 414], [648, 414]] as const) {
        duck(sheet, x, y, 94, { way: -1 });
        brick(x - 96, y - 134, 112);
      }
    },
    foil: [{ points: [[14, 214], [143, 52], [272, 214]], on: ["jade"], tint: 120, strength: 0.5 }],
  },
  plane: {
    width: 700, height: 520, peel: [0.95, 44],
    draw: (sheet) => {
      duck(sheet, 286, 186, 88);
      duck(sheet, 452, 180, 88);
      sheet.sides([[566, 240], [678, 56], [690, 254]], "red", { edge: "ember", press: 1, width: 14 });
      sheet.shape([[72, 300], [108, 236], [212, 196], [390, 190], [560, 216], [688, 250], [690, 298], [560, 380], [370, 414], [200, 398], [100, 360]], "white", solid("charcoal", 14));
      sheet.sides([[190, 210], [240, 200], [240, 400], [190, 388]], "red", { edge: "red", press: 1, width: 7 }).sides([[256, 198], [306, 194], [306, 408], [256, 402]], "blue", { edge: "blue", press: 1, width: 7 });
      sheet.sides([[374, 312], [506, 306], [590, 478], [454, 490]], "yellow", { edge: "orange", press: 1, width: 13 });
      sheet.shape([[50, 294], [26, 176], [46, 126], [72, 176], [70, 292]], "tan", solid("brown", 10)).shape([[50, 306], [32, 416], [48, 472], [74, 418], [70, 306]], "tan", solid("brown", 10)).ball(62, 300, 30, 30, "yellow", solid("orange", 10));
      sheet.line([[240, 408], [232, 446]], "charcoal", 15, 1).ball(228, 464, 44, 44, "charcoal", solid("black", 10)).ball(228, 464, 17, 17, "white", solid("black", 6));
    },
    foil: [{ points: [[26, 120], [78, 120], [78, 476], [26, 476]], on: ["tan"], tint: 20, strength: 0.75 }],
  },
  owl: {
    width: 600, height: 540, peel: [2.4, 48],
    draw: (sheet) => {
      for (const side of [-1, 1]) sheet.sides([[232 + side * 60, 96], [232 + side * 162, 12], [232 + side * 146, 170]], "navy", { edge: "charcoal", press: 1, width: 13 });
      sheet.shape(ring(232, 280, 200, 234), "navy", solid("charcoal", 14));
      for (const side of [-1, 1]) {
        sheet.shape([[232 + side * 170, 220], [232 + side * 222, 286], [232 + side * 210, 396], [232 + side * 156, 450], [232 + side * 148, 330]], "blue", solid("charcoal", 11));
        sheet.ball(232 + side * 78, 232, 66, 66, "white", solid("white", 6)).dot(232 + side * 70, 236, 62).dot(232 + side * 70 - 12, 220, 19, "white");
        sheet.line([[232 + side * 2, 214], [232 + side * 166, 152]], "white", 40, 1, 1);
        for (const toe of [-26, 0, 26]) sheet.line([[232 + side * 66 + toe, 502], [232 + side * 66 + toe, 526]], "tan", 19, 1);
      }
      sheet.sides([[206, 272], [258, 272], [232, 338]], "orange", { edge: "ember", press: 1, width: 9 });
      duck(sheet, 520, 478, 66, { mood: "oh" });
    },
    foil: [-1, 1].map((side) => ({ points: [[232 + side * 2, 192], [232 + side * 168, 128], [232 + side * 172, 176], [232 + side * 4, 238]] as const, on: ["white"] as const, tint: 200, strength: 0.7, isPale: true })),
  },
  curtain: {
    width: 700, height: 500, peel: [0.7, 48],
    draw: (sheet) => {
      sheet.sides([[12, 10], [346, 24], [346, 488], [12, 472]], "charcoal", { edge: "black", press: 1, width: 14 }).sides([[352, 24], [688, 10], [688, 472], [352, 488]], "charcoal", { edge: "black", press: 1, width: 14 });
      sheet.sides([[36, 36], [332, 48], [332, 462], [36, 448]], "cream", { edge: "lime", press: 1, width: 11 }).sides([[366, 48], [664, 36], [664, 448], [366, 462]], "cream", { edge: "lime", press: 1, width: 11 });
      sheet.box(96, 74, 180, 220, "sky", { edge: "charcoal", press: 1, width: 10 });
      duck(sheet, 198, 212, 64);
      const tape = (points: readonly Point[]) => sheet.sides(points, "amber", { edge: "orange", press: 1, width: 8 });
      tape(turnedBox(186, 176, 264, 60, 0.7));
      tape(turnedBox(186, 176, 264, 60, -0.7));
      tape(turnedBox(184, 364, 252, 58, 0.04));
      tape(turnedBox(514, 100, 252, 58, -0.04));
      write(sheet, "over 18", 514, 236, 88, "black");
      sheet.box(424, 262, 182, 104, "lime", { edge: "green", press: 1, width: 10 });
      write(sheet, "yes", 514, 344, 108, "black");
      tape(turnedBox(514, 412, 252, 52, 0.02));
    },
    foil: [{ points: [[40, 56], [664, 56], [664, 440], [40, 440]], on: ["amber"], tint: 40, strength: 0.55 }],
  },

  today: {
    width: 560, height: 540, peel: [0.7, 54],
    draw: (sheet) => {
      sheet.sides([[20, 196], [100, 108], [460, 108], [540, 196]], "amber", { edge: "brown", press: 1, width: 13 }).box(20, 196, 520, 326, "tan", { edge: "brown", press: 1, width: 14 });
      sheet.sides([[88, 196], [146, 196], [146, 522], [88, 522]], "red", { edge: "ember", press: 1, width: 8 }).sides([[88, 196], [146, 196], [180, 108], [130, 108]], "red", { edge: "ember", press: 1, width: 8 });
      write(sheet, "?", 336, 462, 330, "red");
      for (const side of [-1, 1]) sheet.ball(156 + side * 66, 74, 62, 36, "red", solid("ember", 11), side * -0.4);
      sheet.ball(156, 92, 27, 25, "red", solid("ember", 9));
    },
    foil: [{ points: [[86, 30], [294, 24], [294, 110], [184, 110], [148, 196], [148, 520], [86, 520]], on: ["red"], tint: 330, strength: 0.5 }],
  },
  machine: {
    width: 680, height: 580, peel: [2.4, 50],
    draw: (sheet) => {
      cat(sheet, 262, 116, 176, "orange", { stripes: true, body: false });
      for (const x of [130, 392]) sheet.ball(x, 178, 27, 25, "orange", solid("brown", 9));
      sheet.sides([[24, 190], [500, 184], [496, 552], [30, 558]], "brown", { edge: "cocoa", press: 1, width: 15 }).sides([[12, 184], [512, 178], [510, 226], [14, 232]], "tan", { edge: "cocoa", press: 1, width: 12 });
      for (const x of [58, 398]) sheet.box(x, 552, 74, 24, "cocoa", { edge: "cocoa", press: 1, width: 8 });
      // The question goes in, and the answer comes out.
      sheet.box(84, 268, 356, 96, "cream", { edge: "cocoa", press: 1, width: 12 });
      write(sheet, "kittens?", 262, 340, 86, "red");
      sheet.box(120, 414, 284, 42, "black", { edge: "orange", press: 1, width: 12 });
      sheet.sides([[166, 436], [358, 436], [352, 520], [172, 520]], "white", { edge: "pencil", press: 1, width: 8 });
      write(sheet, "?", 262, 510, 84, "blue");
      // A handle to turn, as on a mincer, and not one to pull.
      sheet.ball(532, 330, 46, 46, "yellow", solid("orange", 11)).line([[532, 330], [590, 430]], "pencil", 34, 1, 1).line([[532, 330], [590, 430]], "silver", 22, 1, 1).dot(532, 330, 24, "charcoal");
      sheet.box(566, 420, 92, 40, "red", { edge: "ember", press: 1, width: 10 });
    },
    foil: [{ points: ring(532, 330, 42), on: ["yellow"], tint: 30, strength: 0.65 }],
  },
};

/** What looks in from the side, to say that there are others. */
const NEIGHBOURS = {
  duck: { width: 260, height: 190, draw: (sheet) => duck(sheet, 150, 110, 88) },
  cat: { width: 200, height: 200, draw: (sheet) => cat(sheet, 90, 80, 110, "orange", { stripes: true }) },
  yam: { width: 200, height: 130, draw: (sheet) => yam(sheet, 95, 65, 88, "purple", -0.2) },
  sandwich: { width: 300, height: 180, draw: (sheet) => sandwich(sheet, 150, 100, 0.9) },
  house: { width: 180, height: 170, draw: (sheet) => house(sheet, 88, 166, 134) },
  key: { width: 170, height: 90, draw: (sheet) => key(sheet, 60, 40, 100, "yellow", 1) },
  hamster: { width: 200, height: 190, draw: (sheet) => hamster(sheet, 100, 100, 84, "tan") },
} as const satisfies Record<string, Drawn>;
export type Neighbour = keyof typeof NEIGHBOURS;

const SMALL_ONES: Record<"game" | "pretend", Drawn> = {
  /** Like the small sticker on an apple. */
  game: {
    width: 214, height: 128, rim: 7, close: 6,
    draw: (sheet) => {
      sheet.shape(ring(107, 64, 102, 60), "red", { edge: "red", width: 6, press: 1, isLoose: false });
      write(sheet, "Probably", 107, 54, 47, "white");
      write(sheet, "Nothing", 107, 93, 47, "white");
    },
  },
  pretend: {
    width: 226, height: 74, rim: 5, close: 4, ink: 0, hasGloss: false,
    draw: (sheet) => {
      sheet.flat([[0, 0], [226, 0], [226, 74], [0, 74]], "#fffdf6").box(9, 9, 208, 56, "white", { edge: "red", width: 6, press: 0 });
      write(sheet, "PRETEND", 113, 54, 50, "red");
    },
  },
};
/** On a round one, the only number there is. */
const year = (text: string): Drawn => ({
  width: 108, height: 108, rim: 6, close: 4, hasGloss: false,
  draw: (sheet) => {
    sheet.shape(ring(54, 54, 50), "yellow", solid("orange", 7));
    write(sheet, text, 54, 70, 46, "charcoal", -0.08);
  },
});

const made = new Map<string, Sticker>();
function once(name: string, thing: () => Drawn): Sticker {
  const before = made.get(name);
  if (before) return before;
  const now = sticker(name, thing());
  made.set(name, now);
  return now;
}
export const peelOf = (id: LinkId): readonly [angle: number, depth: number] => STICKERS[id].peel ?? [0.75, 58];
let last: { id: LinkId; drawn: Sticker } | undefined;
/** Only the last one is kept, for both of its pictures: each is thirty megabytes of dots. */
export function drawnFor(id: LinkId): Sticker {
  if (last?.id !== id) last = { id, drawn: sticker(id, STICKERS[id]) };
  return last.drawn;
}
export const neighbour = (name: Neighbour): Sticker => once(name, () => NEIGHBOURS[name]);
export const smallOne = (name: keyof typeof SMALL_ONES): Sticker => once(name, () => SMALL_ONES[name]);
export const yearSticker = (text: string): Sticker => once(text, () => year(text));
