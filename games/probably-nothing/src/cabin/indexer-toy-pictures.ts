import type { ToyPicture } from "../../shared/indexer-toy.ts";
import type { Measure } from "../../shared/types.ts";
import { arrow, cat, drops, face, house, person } from "../collapse/drawn-things.ts";
import { Sheet, type Color, type Point } from "../collapse/wax.ts";

/** The paper on a block or a sieve, in the units it is drawn in: a picture, and a word under it. */
export const PAPER = { width: 330, height: 300, words: 68 };
/** The one on the foot of a jar. */
export const JAR_PAPER = { width: 330, height: 146, words: 58 };
type Draw = (sheet: Sheet) => void;

const coin = (sheet: Sheet, x: number, y: number, size: number, says = "$", color: Color = "yellow") => {
  sheet.ball(x, y, size, size, color, { press: 0.9, width: 8 });
  if (says) sheet.write(says, x, y + size * 0.42, size * 1.25, "black", { align: "center" });
};
const hand = (sheet: Sheet, x: number, y: number, way: 1 | -1) => {
  sheet.line([[x - way * 62, y + 14], [x - way * 30, y + 6], [x, y]], "peach", 26, 0.95).line([[x - way * 62, y + 28], [x - way * 26, y + 20], [x + way * 8, y + 12]], "black", 6);
  for (const dy of [-10, 0, 11]) sheet.line([[x - way * 4, y + dy], [x + way * 20, y + dy - 2]], "peach", 11, 0.95);
};
const key = (sheet: Sheet, x: number, y: number, size: number, color: Color = "yellow", tilt = 0) => {
  const at = (dx: number, dy: number): Point => [x + (dx * Math.cos(tilt) - dy * Math.sin(tilt)) * size, y + (dx * Math.sin(tilt) + dy * Math.cos(tilt)) * size];
  sheet.line([at(0.4, 0), at(1.9, 0)], "black", size * 0.5).line([at(0.4, 0), at(1.9, 0)], color, size * 0.3, 1);
  for (const dx of [1.4, 1.85]) sheet.line([at(dx, 0), at(dx, 0.5)], "black", size * 0.24);
  const [cx, cy] = at(0, 0);
  sheet.ball(cx, cy, size * 0.6, size * 0.6, color, { press: 0.95, width: 7 }).dot(cx, cy, size * 0.34);
};
const padlock = (sheet: Sheet, x: number, y: number, size: number, color: Color = "yellow") => {
  sheet.line([[x - size * 0.5, y], [x - size * 0.5, y - size * 0.7], [x, y - size * 1.05], [x + size * 0.5, y - size * 0.7], [x + size * 0.5, y]], "grey", size * 0.24, 1);
  sheet.box(x - size * 0.8, y - size * 0.1, size * 1.6, size * 1.2, color, { press: 0.9, width: 8 }).dot(x, y + size * 0.4, size * 0.34).line([[x, y + size * 0.45], [x, y + size * 0.75]], "black", size * 0.16);
};
const envelope = (sheet: Sheet, x: number, y: number, wide: number, color: Color = "white") => {
  sheet.box(x - wide / 2, y - wide * 0.32, wide, wide * 0.64, color, { press: 0.95, width: 7 }, -0.05);
  sheet.line([[x - wide / 2, y - wide * 0.28], [x, y + wide * 0.08], [x + wide / 2, y - wide * 0.34]], "black", 7).dot(x, y + wide * 0.08, wide * 0.14, "red");
};
const chest = (sheet: Sheet, x: number, y: number, wide: number, color: Color) => sheet.box(x - wide / 2, y, wide, wide * 0.52, color, { press: 0.85 }).box(x - wide * 0.24, y - 8, wide * 0.48, 18, "black", { press: 0.95 });
const yam = (sheet: Sheet, x: number, y: number, size: number, hasFace = true) => {
  sheet.shape(([[-1, 0.05], [-0.62, -0.42], [0, -0.5], [0.6, -0.34], [1.06, 0.02], [0.55, 0.4], [-0.1, 0.52], [-0.66, 0.4]] as const).map(([dx, dy]) => [x + dx * size, y + dy * size] as const), "orange", { press: 0.9, width: 7 });
  if (hasFace) face(sheet, x, y - size * 0.08, size * 0.5);
};
const robot = (sheet: Sheet, x: number, y: number, size: number, color: Color) => {
  sheet.line([[x, y - size * 0.6], [x, y - size]], "black", 6).dot(x, y - size, size * 0.24, "red").box(x - size * 0.62, y - size * 0.6, size * 1.24, size * 0.95, color, { press: 0.85 });
  face(sheet, x, y - size * 0.22, size * 0.6, "pleased", { cheeks: true });
  sheet.box(x - size * 0.42, y + size * 0.4, size * 0.84, size * 0.55, color, { press: 0.6 });
  for (const side of [-1, 1]) sheet.line([[x + side * size * 0.42, y + size * 0.5], [x + side * size * 0.85, y + size * 0.3]], "black", 7);
};
const sweet = (sheet: Sheet, x: number, y: number, size: number) => {
  for (const side of [-1, 1]) sheet.sides([[x + side * size * 0.9, y], [x + side * size * 1.6, y - size * 0.6], [x + side * size * 1.45, y + size * 0.6]], "pink", { width: 7 });
  sheet.ball(x, y, size, size * 0.78, "purple", { press: 0.8 });
  sheet.sides([[x, y - size * 0.56], [x + size * 0.36, y], [x, y + size * 0.56], [x - size * 0.36, y]], "ice", { press: 1, width: 6 });
};
const sparks = (sheet: Sheet, points: readonly Point[]) => {
  for (const [x, y] of points) for (const angle of [0, 1.05, 2.1]) sheet.line([[x - Math.cos(angle) * 17, y - Math.sin(angle) * 17], [x + Math.cos(angle) * 17, y + Math.sin(angle) * 17]], "yellow", 7, 1);
};
const stall = (sheet: Sheet, color: Color) => {
  sheet.box(62, 118, 206, 80, "tan");
  for (let i = 0; i < 5; i++) sheet.sides([[50 + i * 46, 44], [96 + i * 46, 44], [96 + i * 46, 88 + (i % 2) * 6], [50 + i * 46, 88]], i % 2 ? "white" : color, { width: 6, press: 0.9 });
  for (const x of [66, 264]) sheet.line([[x, 92], [x, 120]], "brown", 9);
};

const PICTURES: Record<ToyPicture, Draw> = {
  club: (sheet) => {
    for (const [x, color, skin] of [[74, "red", "brown"], [258, "blue", "peach"], [166, "green", "tan"]] as const) person(sheet, x, 214, 190, { top: color, skin, arms: [[-0.24, -0.3], [0.24, -0.3]] });
    coin(sheet, 120, 30, 23, "");
    coin(sheet, 212, 26, 23, "");
  },
  fork: (sheet) => {
    sheet.line([[166, 208], [166, 128], [92, 78], [88, 26]], "brown", 26).line([[166, 128], [240, 78], [244, 26]], "brown", 26);
    sheet.write("?", 166, 74, 76, "red", { align: "center" });
    arrow(sheet, [[50, 74], [48, 24]], "blue", 9);
    arrow(sheet, [[284, 74], [286, 24]], "blue", 9);
  },
  market: (sheet) => {
    stall(sheet, "red");
    cat(sheet, 166, 122, 78, "orange", { body: false, stripes: true });
  },
  cats: (sheet) => {
    cat(sheet, 92, 106, 96, "grey", { tail: -1 });
    cat(sheet, 232, 100, 108, "orange", { stripes: true, mood: "smug" });
  },
  yam: (sheet) => yam(sheet, 165, 112, 122),
  sushi: (sheet) => {
    sheet.shape([[56, 170], [66, 122], [160, 108], [262, 122], [276, 170], [240, 196], [90, 196]], "white", { press: 1 });
    sheet.shape([[46, 132], [80, 74], [170, 56], [264, 78], [286, 132], [170, 122]], "orange", { press: 0.9 });
    face(sheet, 166, 142, 50, "asleep");
    for (const x of [110, 170, 226]) sheet.line([[x, 74], [x - 14, 110]], "peach", 8);
  },
  ape: (sheet) => {
    for (const side of [-1, 1]) sheet.ball(165 + side * 90, 110, 26, 30, "brown", { press: 0.85 });
    sheet.ball(165, 106, 86, 94, "brown", { press: 0.85 }).ball(165, 140, 60, 48, "tan", { press: 0.9, edge: "tan" });
    face(sheet, 165, 98, 62, "smug");
    sheet.sides([[74, 52], [92, 10], [238, 8], [258, 50]], "blue", { press: 0.9 }).line([[62, 54], [270, 50]], "black", 12);
  },
  land: (sheet) => {
    sheet.shape([[16, 170], [90, 104], [180, 124], [250, 92], [318, 168], [310, 208], [20, 208]], "green", { press: 0.8 });
    sheet.line([[164, 160], [164, 26]], "brown", 11).sides([[168, 26], [262, 48], [168, 80]], "red", { press: 0.95 });
    sheet.line([[232, 196], [290, 190]], "black", 5).ball(84, 154, 20, 14, "grey");
  },
  "cracked-coin": (sheet) => {
    coin(sheet, 165, 108, 92);
    sheet.line([[190, 14], [172, 58], [208, 84], [184, 128], [212, 158], [200, 200]], "black", 9);
    drops(sheet, [[290, 90], [306, 130]], 12);
  },
  "swap-shop": (sheet) => {
    stall(sheet, "blue");
    coin(sheet, 112, 150, 28);
    coin(sheet, 220, 150, 28, "$", "sky");
    arrow(sheet, [[144, 140], [190, 140]], "red", 7);
    arrow(sheet, [[190, 164], [144, 164]], "red", 7);
  },
  rocket: (sheet) => {
    sheet.shape([[118, 168], [112, 84], [166, 10], [220, 84], [214, 168]], "white", { press: 1 });
    for (const side of [-1, 1]) sheet.sides([[166 + side * 50, 116], [166 + side * 98, 182], [166 + side * 48, 168]], "red", { press: 0.9 });
    sheet.ball(166, 88, 26, 26, "sky").sides([[138, 172], [166, 216], [194, 172]], "orange", { edge: "red", press: 1 });
  },
  "deposit-box": (sheet) => {
    chest(sheet, 165, 104, 206, "sky");
    coin(sheet, 165, 58, 38, "", "ice");
    arrow(sheet, [[256, 20], [256, 82]], "red", 10);
  },
  sweet: (sheet) => sweet(sheet, 165, 106, 84),
  "home-made-coin": (sheet) => {
    coin(sheet, 150, 112, 86, "ME");
    sheet.line([[244, 200], [300, 60]], "red", 22, 1).line([[300, 60], [306, 40]], "black", 10);
  },
  "swap-machine": (sheet) => {
    sheet.box(92, 14, 146, 192, "blue", { press: 0.85 });
    face(sheet, 165, 62, 66);
    sheet.box(116, 130, 36, 48, "black", { press: 1 }).box(178, 130, 36, 48, "black", { press: 1 });
    coin(sheet, 42, 152, 27);
    coin(sheet, 290, 152, 27, "$", "lime");
    arrow(sheet, [[72, 152], [106, 152]], "red", 8);
    arrow(sheet, [[224, 152], [258, 152]], "red", 8);
  },
  letterbox: (sheet) => {
    for (const [x, color] of [[84, "red"], [240, "blue"]] as const) {
      sheet.line([[x, 134], [x, 212]], "brown", 18).shape([[x - 60, 134], [x - 60, 62], [x, 24], [x + 60, 62], [x + 60, 134]], color, { press: 0.85 });
      padlock(sheet, x, 88, 26);
    }
  },
  "post-office": (sheet) => {
    house(sheet, 165, 208, 164, { wall: "red", roof: "yellow" });
    envelope(sheet, 276, 58, 86);
  },
  dollar: (sheet) => {
    coin(sheet, 165, 108, 94, "$", "sky");
    sparks(sheet, [[40, 40], [296, 52], [292, 178]]);
  },
  "front-door": (sheet) => {
    sheet.box(92, 12, 146, 200, "red", { press: 0.85 }).ball(210, 118, 11, 11, "yellow");
    sheet.box(124, 36, 82, 52, "ice", { press: 0.9 });
    robot(sheet, 290, 152, 38, "lime");
  },
  vote: (sheet) => {
    chest(sheet, 165, 126, 210, "red");
    sheet.box(108, 12, 112, 104, "white", { press: 1 }, 0.04).line([[132, 62], [156, 92], [200, 30]], "green", 17, 1);
  },
  join: (sheet) => {
    sheet.shape([[70, 108], [80, 196], [166, 210], [252, 196], [262, 108]], "blue", { press: 0.85 }).ball(166, 108, 98, 22, "black", { press: 0.95 });
    coin(sheet, 166, 48, 36, "");
    arrow(sheet, [[248, 22], [238, 86]], "red", 9);
  },
  allow: (sheet) => {
    hand(sheet, 92, 138, 1);
    key(sheet, 134, 112, 48, "yellow", -0.2);
    sheet.write("ok!", 252, 196, 62, "green", { align: "center", tilt: -0.08 });
  },
  "price-tag": (sheet) => {
    cat(sheet, 108, 96, 104, "grey", { tail: -1 });
    sheet.sides([[186, 90], [218, 58], [314, 58], [314, 128], [218, 128]], "yellow", { press: 0.95 }).write("99", 268, 116, 56, "black", { align: "center" });
  },
  sold: (sheet) => {
    cat(sheet, 150, 92, 108, "orange", { stripes: true });
    sheet.sides([[72, 128], [292, 86], [302, 144], [82, 188]], "red", { press: 1 }).write("SOLD", 188, 160, 66, "white", { align: "center", tilt: -0.19 });
  },
  "going-home": (sheet) => {
    cat(sheet, 66, 120, 78, "grey", { tail: -1 });
    arrow(sheet, [[112, 72], [160, 48], [204, 70]], "red", 10);
    house(sheet, 254, 208, 118);
  },
  born: (sheet) => {
    sheet.shape([[56, 142], [78, 204], [252, 204], [276, 142]], "tan", { press: 0.9 });
    cat(sheet, 166, 108, 92, "orange", { body: false, stripes: true, mood: "oh" });
    sheet.line([[50, 146], [166, 160], [282, 146]], "brown", 18);
    sparks(sheet, [[58, 52], [278, 46]]);
  },
  expecting: (sheet) => {
    cat(sheet, 126, 82, 86, "purple", { body: false, mood: "smug" });
    sheet.ball(196, 160, 96, 52, "purple", { press: 0.75 });
    cat(sheet, 206, 160, 44, "pink", { body: false, mood: "asleep" });
  },
  "pass-on": (sheet) => {
    hand(sheet, 76, 160, 1);
    hand(sheet, 256, 160, -1);
    coin(sheet, 166, 122, 34, "");
    arrow(sheet, [[92, 84], [164, 40], [242, 82]], "red", 11);
  },
  resize: (sheet) => {
    yam(sheet, 72, 138, 48, false);
    yam(sheet, 236, 124, 86);
    arrow(sheet, [[92, 74], [132, 46], [176, 60]], "red", 10);
  },
  "brand-new": (sheet) => {
    yam(sheet, 165, 124, 92);
    sparks(sheet, [[48, 62], [130, 32], [214, 30], [288, 70]]);
  },
  deed: (sheet) => {
    hand(sheet, 74, 160, 1);
    sheet.box(108, 34, 132, 150, "white", { press: 1 }, 0.04).fill([[122, 116], [170, 82], [230, 118], [230, 142], [124, 142]], "green").line([[128, 164], [222, 166]], "black", 6);
    sheet.line([[176, 90], [176, 50]], "brown", 6).sides([[178, 50], [208, 60], [178, 72]], "red", { width: 5, press: 1 });
    hand(sheet, 270, 160, -1);
  },
  "all-the-keys": (sheet) => {
    sheet.line(Sheet.ring(165, 58, 44, 40), "grey", 12, 1);
    for (const [x, tilt, color] of [[126, 2.1, "yellow"], [166, 1.57, "red"], [206, 1.05, "blue"]] as const) key(sheet, x, 100, 40, color, tilt);
  },
  swap: (sheet) => {
    coin(sheet, 78, 108, 52);
    coin(sheet, 252, 108, 52, "$", "sky");
    arrow(sheet, [[92, 40], [166, 18], [234, 40]], "red", 10);
    arrow(sheet, [[234, 180], [166, 202], [92, 180]], "red", 10);
  },
  "lock-up": (sheet) => {
    padlock(sheet, 118, 104, 78);
    coin(sheet, 256, 142, 42, "", "ice");
    arrow(sheet, [[256, 82], [230, 34], [176, 30]], "red", 10);
  },
  unwrap: (sheet) => {
    sheet.shape([[52, 170], [80, 112], [120, 146], [166, 104], [212, 148], [254, 108], [282, 172], [166, 206]], "purple", { press: 0.8 });
    sheet.sides([[166, 10], [212, 76], [166, 142], [120, 76]], "ice", { press: 1 }).line([[122, 78], [166, 94], [210, 78]], "black", 6);
  },
  "take-out": (sheet) => {
    chest(sheet, 165, 116, 180, "blue");
    coin(sheet, 128, 58, 36);
    arrow(sheet, [[226, 104], [226, 22]], "red", 13);
  },
  "put-in": (sheet) => {
    chest(sheet, 165, 116, 180, "green");
    coin(sheet, 128, 58, 36);
    arrow(sheet, [[226, 18], [226, 100]], "red", 13);
  },
  "new-lock": (sheet) => {
    sheet.line([[120, 134], [120, 212]], "brown", 18).shape([[36, 138], [36, 66], [120, 18], [204, 66], [204, 138]], "red", { press: 0.85 });
    padlock(sheet, 120, 88, 32);
    key(sheet, 226, 96, 40, "sky", 0.5);
  },
  posted: (sheet) => {
    sheet.shape([[180, 210], [180, 70], [206, 30], [274, 30], [300, 70], [300, 210]], "red", { press: 0.9 }).box(196, 84, 88, 18, "black", { press: 1 });
    envelope(sheet, 86, 96, 118);
    arrow(sheet, [[92, 42], [140, 22], [186, 72]], "blue", 9);
  },
  collected: (sheet) => {
    envelope(sheet, 120, 142, 176);
    for (const [x, y] of [[202, 64], [258, 94], [264, 34]] as const) coin(sheet, x, y, 27, "");
    arrow(sheet, [[132, 84], [150, 34], [186, 30]], "red", 9);
  },
  wrap: (sheet) => {
    sheet.sides([[62, 50], [98, 106], [62, 162], [26, 106]], "ice", { press: 1 });
    arrow(sheet, [[108, 106], [150, 106]], "red", 11);
    sweet(sheet, 236, 106, 50);
  },
  robot: (sheet) => {
    robot(sheet, 150, 126, 94, "lime");
    sheet.line([[240, 150], [276, 96]], "black", 8).write("!", 290, 88, 82, "red", { align: "center" });
  },
  "new-robot": (sheet) => {
    sheet.box(82, 134, 166, 76, "tan");
    robot(sheet, 165, 86, 62, "sky");
    sheet.box(82, 146, 166, 64, "tan", { press: 0.95 });
    sparks(sheet, [[48, 62], [286, 58]]);
  },
  parcel: (sheet) => {
    // The far side of it has gone already.
    sheet.box(64, 60, 150, 140, "tan", { press: 0.9 }).line([[139, 60], [139, 200]], "red", 14, 1).line([[64, 124], [214, 124]], "red", 14, 1);
    for (const [x, y, size] of [[238, 84, 20], [244, 134, 15], [236, 180, 19], [276, 108, 11], [280, 160, 9], [304, 130, 6]] as const) sheet.dot(x, y, size, "tan");
  },
};

const JARS: Record<Measure["kind"], Draw> = {
  count: (sheet) => {
    for (const [i, color] of (["red", "blue", "green", "orange", "purple"] as const).entries()) sheet.line(i === 4 ? [[62, 70], [268, 22]] : [[90 + i * 48, 14], [88 + i * 48, 76]], color, 14, 1);
  },
  unique: (sheet) => {
    for (const [i, skin] of (["peach", "brown", "tan"] as const).entries()) {
      sheet.ball(70 + i * 94, 46, 36, 36, skin, { press: 0.85 });
      face(sheet, 70 + i * 94, 42, 30, (["pleased", "smug", "oh"] as const)[i]!);
    }
  },
  sum: (sheet) => {
    for (const [i, x] of [50, 126, 126, 202, 202, 202].entries()) coin(sheet, x, 58 - [0, 0, 17, 0, 17, 34][i]!, 21, "");
    sheet.line([[258, 44], [306, 44]], "red", 14, 1).line([[282, 20], [282, 68]], "red", 14, 1);
  },
};

function paper(seed: string, { width, height, words }: typeof PAPER, draw: Draw, word: string): HTMLCanvasElement {
  const sheet = new Sheet({ width, height, seed, scale: 1.6 });
  draw(sheet);
  let size = words;
  while (sheet.widthOf(word, size) > width * 0.92) size *= 0.95;
  sheet.write(word, width / 2, height - words * 0.3, size, "black", { align: "center", press: 1 });
  return sheet.canvas();
}
export const drawChoice = (picture: ToyPicture, word: string): HTMLCanvasElement => paper(`${picture} ${word}`, PAPER, PICTURES[picture], word);
/** Only words, as big as they go: a number, a year, or two short lines. */
export function drawWords(words: string): HTMLCanvasElement {
  const { width, height } = PAPER;
  const sheet = new Sheet({ width, height, seed: words, scale: 1.6 });
  const split = words.length > 9 ? words.split(" ") : [words];
  const half = Math.ceil(split.length / 2);
  const lines = split.length > 1 ? [split.slice(0, half).join(" "), split.slice(half).join(" ")] : split;
  const size = Math.min(150, ...lines.map((line) => (100 * width * 0.88) / sheet.widthOf(line, 100)), (height * 0.92) / lines.length);
  for (const [i, line] of lines.entries()) {
    const y = height / 2 + size * (0.34 + i - (lines.length - 1) / 2);
    // Gone over a few times: up in the sun, thin letters fade.
    for (const off of [-1, 0, 1]) sheet.write(line, width / 2 + off * size * 0.022, y, size, "black", { align: "center", press: 1, loose: 0 });
  }
  return sheet.canvas();
}
export const drawJar = (kind: Measure["kind"], word: string): HTMLCanvasElement => paper(`jar ${kind}`, JAR_PAPER, JARS[kind], word);
