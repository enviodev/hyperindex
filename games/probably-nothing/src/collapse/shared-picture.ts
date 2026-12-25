import { FONTS } from "../engine/text.ts";
import type { CardId } from "./cards.ts";
import { cardOf } from "./draw-card.ts";
import { drawPicture, PICTURE, stampPicture } from "./drawings.ts";
import { burglar, bobbleHat, cat, cloud, dashes, duck, hamster, house, person, yam } from "./drawn-things.ts";
import { biggest, brokenUp, foldsOf, LINE, type WidthOf } from "./note-layout.ts";
import { type Canvas, type Color, contextOf, type Point, Sheet } from "./wax.ts";

/** What pages ask for when a link is unfurled. */
export const SHARED = { width: 1200, height: 630 };
/** Some chats cut a square out of the middle, and this much is in it. */
const MIDDLE = 600;
/** For the tail of a g in the title. */
const TAIL = 14;
const INK = "#120c08";
const PAPER = "#fbf4e2";

const earth = (sheet: Sheet, y: number, left: number, right: number, color: Color): void => {
  sheet.fill([[left, y], [right, y], [right, 720], [left, 720]], color, { lean: 0.05, press: 0.66, gap: 8, width: 12 });
};
const grass = (sheet: Sheet, y: number, from: number, to: number): void => {
  for (let x = from; x < to; x += 17 + sheet.random.next() * 20) sheet.line([[x, y + 8], [x + 3, y - 12 - sheet.random.next() * 9]], "green", 5, 0.85, 1);
};
/** Everybody looks up and waves. */
const WAVES: readonly Point[] = [[-0.24, -0.34], [0.24, -0.32]];

/**
 * There is more room beside the drawing than there is drawing. This goes on where it stops, on both sides, in the units
 * of the drawing: it starts at 0 and ends at 680. `behind` comes first, and the drawing goes over it.
 */
const BESIDE: Record<CardId, { behind(sheet: Sheet, left: number, right: number): void; before?(sheet: Sheet, left: number, right: number): void }> = {
  // All of it belongs to somebody.
  tin: {
    behind: (sheet, left, right) => {
      earth(sheet, 462, left, right, "green");
      for (const [from, to] of [[left, 0], [690, right]] as const) grass(sheet, 462, from, to);
      cloud(sheet, 900, 170, 50);
    },
    before: (sheet, left) => {
      sheet.line([[left, 590], [-200, 530], [6, 486]], "peach", 27, 0.95).line([[left, 577], [-200, 517], [4, 473]], "black", 6).line([[left, 604], [-200, 544], [6, 499]], "black", 6);
      person(sheet, -110, 452, 170, { top: "purple", mood: "oh", hair: "yellow", arms: WAVES });
      person(sheet, -270, 452, 150, { top: "orange", mood: "worried", hair: "black", arms: [[-0.2, -0.36], [0.26, 0.1]] });
      person(sheet, 760, 470, 176, { top: "green", mood: "worried", arms: WAVES });
      cat(sheet, 890, 396, 72, "tan", { stripes: true, mood: "oh", tail: 1 });
      person(sheet, 1010, 470, 150, { top: "red", mood: "oh", hair: "black", arms: WAVES });
    },
  },
  // It has been here as well.
  rubber: {
    behind: (sheet, left, right) => {
      earth(sheet, 444, left, right, "green");
      for (const [from, to] of [[left, 0], [690, right]] as const) grass(sheet, 444, from, to);
    },
    before: (sheet) => {
      cat(sheet, -90, 366, 84, "purple", { mood: "oh", tail: -1 });
      person(sheet, -240, 452, 176, { top: "blue", mood: "worried", arms: [[-0.2, 0.1], [0.3, -0.24]] });
      sheet.rub([[-330, 260], [-250, 250], [-246, 470], [-330, 474]], { hard: 0.86 });
      house(sheet, 800, 446, 130, { wall: "lime", roof: "purple" });
      sheet.rub([[800, 270], [900, 270], [900, 470], [812, 470]], { hard: 0.86 });
      person(sheet, 960, 452, 170, { top: "orange", hair: "yellow", mood: "oh", arms: [[-0.12, -0.2], [0.12, -0.2]] });
    },
  },
  // A queue on both sides, and it doesn't end.
  cats: {
    behind: (sheet, left, right) => earth(sheet, 478, left, right, "green"),
    before: (sheet) => {
      const queue: readonly [number, number, number, Color, 1 | -1, "pleased" | "asleep" | "smug" | "oh"][] = [
        [-62, 372, 108, "purple", -1, "pleased"], [-176, 372, 104, "orange", -1, "oh"], [-286, 380, 96, "sky", -1, "pleased"], [-392, 380, 96, "pink", -1, "smug"],
        [752, 380, 104, "grey", 1, "smug"], [862, 372, 108, "pink", 1, "pleased"], [970, 380, 96, "lime", 1, "asleep"], [1076, 380, 96, "orange", 1, "pleased"],
      ];
      for (const [x, y, size, color, tail, mood] of queue) cat(sheet, x, y, size, color, { tail, mood, stripes: color === "orange" });
    },
  },
  // So many that it goes on past the edge, and somebody still wants to pay with them.
  yams: {
    behind: (sheet) => {
      const colors: readonly Color[] = ["purple", "orange", "lilac", "brown", "orange", "purple"];
      for (let row = 0; row < 3; row++) {
        for (let k = 0; k < 7; k++) for (const side of [-1, 1]) yam(sheet, 340 + side * (396 + k * 62 - row * 22), 392 + row * 46 + k * 5, 40 + sheet.random.next() * 8, colors[(k * 5 + row * 3) % 6]!, (sheet.random.next() - 0.5) * 1.1);
      }
    },
    before: (sheet) => {
      person(sheet, -130, 384, 168, { top: "blue", hair: "yellow", mood: "worried", arms: [[-0.3, -0.3], [0.3, -0.3]] });
      for (const [x, y, color] of [[-184, 222, "orange"], [-130, 196, "purple"], [-76, 224, "lilac"]] as const) yam(sheet, x, y, 34, color, 0.2);
      person(sheet, 830, 384, 168, { top: "orange", hair: "black", mood: "oh", arms: [[-0.3, -0.3], [0.3, -0.3]] });
      for (const [x, y, color] of [[776, 222, "purple"], [830, 194, "orange"], [884, 224, "brown"]] as const) yam(sheet, x, y, 34, color, -0.2);
    },
  },
  // The odd one is right in the middle of them.
  twins: {
    behind: (sheet, left, right) => earth(sheet, 470, left, right, "tan"),
    before: (sheet, left, right) => {
      for (const y of [104, 232, 360]) {
        for (const [from, to] of [[left, 6], [700, right]] as const) sheet.sides([[from, y + 62], [to, y + 58], [to, y + 76], [from, y + 80]], "brown", { press: 0.8, width: 6 });
        for (const x of [-354, -206, -58, 758, 906, 1054]) {
          hamster(sheet, x, y + 12, 50, "tan");
          bobbleHat(sheet, x, y - 24, 34, "red", "yellow");
          sheet.box(x + 24, y - 70, 74, 36, "white", { press: 1, width: 5 }, 0.05).write("FISH", x + 61, y - 42, 29, "blue", { align: "center" });
        }
      }
    },
  },
  // It really is only the front.
  doorman: {
    behind: (sheet, left, right) => {
      earth(sheet, 458, left, right, "green");
      for (const [from, to] of [[left, 0], [690, right]] as const) grass(sheet, 458, from, to);
      sheet.line([[690, 206], [860, 176], [right, 190]], "tan", 20, 0.5).line([[left, 250], [-160, 214], [44, 214]], "tan", 20, 0.5);
    },
    before: (sheet) => {
      person(sheet, 760, 188, 84, { top: "red", mood: "pleased" });
      cat(sheet, 840, 132, 46, "lime", { mood: "pleased" });
      house(sheet, 926, 184, 66, { roof: "purple" });
      duck(sheet, 1010, 158, 30, { mood: "asleep" });
      person(sheet, -120, 214, 84, { top: "purple", hair: "black" });
      duck(sheet, -200, 200, 30, { way: -1 });
      person(sheet, -290, 226, 80, { top: "green", hair: "yellow" });
      person(sheet, -80, 470, 162, { top: "lime", hair: "black", mood: "worried" });
      hamster(sheet, -200, 420, 50, "tan");
      person(sheet, -310, 470, 156, { top: "blue", mood: "oh", arms: [[-0.24, 0.1], [0.24, -0.34]] });
      cat(sheet, 780, 402, 76, "purple", { mood: "asleep", tail: 1 });
      person(sheet, 900, 470, 150, { top: "red", hair: "yellow", mood: "worried" });
      duck(sheet, 1010, 440, 44);
    },
  },
  // More that was here, and whoever is just leaving.
  robot: {
    behind: (sheet, left, right) => {
      sheet.line([[left, 424], [-200, 418], [2, 421]], "brown", 13, 0.95, 3).line([[678, 421], [880, 426], [right, 418]], "brown", 13, 0.95, 3);
      burglar(sheet, 744, 424, 236, { hasMask: false, arms: [[-0.26, -0.1], [0.26, 0.1]], legs: 0.08 });
    },
    before: (sheet) => {
      const gone: readonly [name: string, x: number, color: Color, outline: readonly Point[]][] = [
        ["house", -110, "green", [[-190, 416], [-190, 300], [-210, 300], [-110, 210], [-10, 300], [-30, 300], [-30, 416], [-190, 416]]],
        ["tree", -290, "purple", [[-306, 416], [-304, 330], [-350, 310], [-350, 250], [-290, 214], [-232, 250], [-234, 310], [-276, 330], [-274, 416], [-306, 416]]],
      ];
      for (const [name, x, color, outline] of gone) {
        dashes(sheet, outline, color);
        sheet.write(name, x, 468, 42, color, { align: "center", tilt: -0.02 }).write("was here", x, 497, 29, color, { align: "center", tilt: 0.02 });
      }
    },
  },
  // Its arms are longer than anybody thought.
  words: {
    behind: (sheet, left, right) => earth(sheet, 452, left, right, "tan"),
    before: (sheet) => {
      const arm = (points: readonly Point[]) => sheet.line(points, "black", 25, 0.95, 3).line(points, "sky", 15, 1, 1);
      arm([[578, 236], [740, 262], [842, 214], [856, 150]]);
      arm([[578, 268], [760, 330], [866, 356], [900, 402]]);
      cat(sheet, 862, 74, 66, "purple", { mood: "oh", tail: 1 });
      house(sheet, 916, 470, 86, { wall: "pink", roof: "green" });
      person(sheet, 1010, 486, 150, { top: "green", hair: "black", mood: "worried", arms: WAVES });
      person(sheet, -110, 486, 164, { top: "orange", hair: "black", mood: "oh", arms: [[-0.2, 0.2], [0.36, -0.04]] });
      person(sheet, -250, 486, 150, { top: "blue", mood: "worried", arms: [[-0.24, 0.2], [0.36, 0]] });
      duck(sheet, -180, 330, 34, { way: -1, mood: "worried" });
      hamster(sheet, -360, 440, 46, "tan", { mood: "worried" });
    },
  },
  // There are more doors, and a longer queue.
  snooze: {
    behind: (sheet, left, right) => {
      sheet.line([[left, 210], [-160, 214], [6, 210]], "green", 11, 0.95, 3).line([[676, 300], [880, 304], [right, 298]], "green", 11, 0.95, 3);
      for (const [x, color] of [[-80, "green"], [-226, "orange"], [-372, "red"]] as const) {
        sheet.sides([[x - 30, 40], [x + 30, 38], [x + 31, 208], [x - 31, 208]], "black", { press: 0.85, width: 6, lean: 1.2 });
        sheet.sides([[x - 31, 40], [x - 64, 52], [x - 66, 200], [x - 32, 206]], color, { edge: "brown", press: 0.85, width: 8 }).sides([[x + 31, 40], [x + 64, 50], [x + 66, 202], [x + 32, 206]], color, { edge: "brown", press: 0.85, width: 8 });
      }
    },
    before: (sheet) => {
      for (const [i, x] of [744, 836, 928, 1020].entries()) {
        burglar(sheet, x, 300, 150, { hat: (["blue", "green", "purple", "blue"] as const)[i]!, arms: i === 2 ? [[-0.24, 0.02], [0.02, -0.2]] : [[-0.22, -0.32], [0.24, -0.34]], legs: 0.05 });
      }
      cat(sheet, 744, 112, 48, "orange", { stripes: true, mood: "oh" });
      yam(sheet, 836, 132, 32, "purple", 0.1);
      cat(sheet, 1010, 118, 44, "grey", { mood: "asleep" });
      cat(sheet, -100, 410, 80, "purple", { mood: "asleep", tail: -1 });
      cat(sheet, -240, 420, 70, "tan", { mood: "asleep", stripes: true, tail: -1 });
      sheet.write("z", -60, 350, 46, "blue").write("z", -200, 366, 40, "blue");
      sheet.write("bye", 740, 400, 62, "blue", { tilt: -0.08 });
    },
  },
  // The railway goes on as far as anybody can see, and nothing holds that up either.
  "stayed-up": {
    behind: (sheet, left, right) => {
      const y = (x: number) => 150 + Math.sin(x * 0.017) * 22 - x * 0.03;
      for (const [from, to] of [[left - 10, 12], [512, right + 10]] as const) {
        const rail = (up: number): Point[] => Array.from({ length: 9 }, (_, i) => from + ((to - from) * i) / 8).map((x) => [x, y(x) + up]);
        for (let x = from + 20; x < to; x += 34) sheet.line([[x, y(x) - 7], [x + 3, y(x) + 27]], "brown", 8, 0.9);
        sheet.line(rail(0), "pencil", 7, 0.95, 3).line(rail(19), "pencil", 7, 0.95, 3);
      }
      cat(sheet, -90, y(-90) - 74, 64, "purple", { tail: -1 });
      person(sheet, -190, y(-190) - 2, 84, { top: "blue", hair: "black", arms: WAVES });
      person(sheet, 760, y(760) - 2, 78, { top: "pink", hair: "brown", arms: WAVES });
      duck(sheet, 880, y(880) - 28, 40, { way: -1 });
    },
  },
};
/** Where PRETEND goes when the bottom of the picture may be covered by somebody else's words. */
const STAMPED_HIGHER: Partial<Record<CardId, [x: number, y: number, size: number]>> = { rubber: [28, 330, 32], cats: [-46, 206, 40] };

export interface SharedLayout {
  title: { lines: readonly string[]; letters: number };
  punchline: { lines: readonly string[]; letters: number };
  /** Where the drawing starts, and how big it is. */
  drawing: { x: number; y: number; size: number };
}
/** The words as big as they go in the middle, and the drawing in what is left. */
export function sharedLayout(id: CardId, widthOf: WidthOf): SharedLayout {
  const { joke, rest } = cardOf(id);
  const fitted = (text: string, most: number, height: number, line: number) => biggest(brokenUp(text, widthOf), { width: MIDDLE, height, most, line, widthOf });
  const title = fitted(joke, 96, 156, LINE.title);
  // Of the good one nobody is told more than that it is there.
  const punchline = id === "stayed-up" ? { lines: [], letters: 0 } : fitted(rest, 44, 76, LINE.punchline);
  const y = 10 + TAIL + title.lines.length * title.letters * LINE.title + punchline.lines.length * punchline.letters * LINE.punchline + 10;
  const size = Math.min(0.96, (SHARED.height - y - 4) / PICTURE.height);
  return { title, punchline, drawing: { x: (SHARED.width - PICTURE.width * size) / 2, y, size } };
}

/** One drawing from edge to edge, that can be understood when it is small. `address` is in a corner that may be cut off: the link says it as well. */
export function drawShared(id: CardId, { address, scale = 1 }: { address: string | null; scale?: number }): Canvas {
  const card = cardOf(id);
  const { width } = SHARED;
  const sheet = new Sheet({ ...SHARED, scale, seed: id });
  const { title, punchline, drawing: { x, y, size } } = sharedLayout(id, (text) => sheet.widthOf(text, 100) / 100);
  const [left, right] = [-x / size - 6, (width - x) / size + 6];
  sheet.within(x, y, size, () => {
    BESIDE[id].behind(sheet, left, right);
    drawPicture(sheet, id, { left: -x / size, top: -y / size, right: (width - x) / size });
    BESIDE[id].before?.(sheet, left, right);
    if (card.isPretend) stampPicture(sheet, id, STAMPED_HIGHER[id]);
  });
  let at = 8;
  const write = ({ lines, letters }: SharedLayout["title"], line: number, color: Color) => {
    for (const text of lines) {
      for (const press of [1, 0.8]) sheet.write(text, width / 2 + (1 - press) * 6, at + letters * 0.84, letters, color, { align: "center", tilt: -0.006, press, loose: press === 1 ? 1 : 0 });
      at += letters * line;
    }
  };
  write(title, LINE.title, "red");
  at += TAIL;
  write(punchline, LINE.punchline, "black");
  const canvas = sheet.picture();
  const context = contextOf(canvas);
  context.scale(scale, scale);
  // It has been folded, and still says so.
  for (const cut of foldsOf(id).slice(1, -1)) {
    const fold = Math.round(y + cut * size);
    const crease = context.createLinearGradient(0, fold - 5, 0, fold + 5);
    for (const [stop, color] of [[0, "#a8895f00"], [0.45, "#a8895f55"], [0.55, "#ffffffaa"], [1, "#ffffff00"]] as const) crease.addColorStop(stop, color);
    context.fillStyle = crease;
    context.fillRect(0, fold - 5, width, 10);
  }
  if (address) signAddress(canvas, address);
  return canvas;
}
/** In the corner at the bottom right of a whole picture, in its own units. */
export function signAddress(canvas: Canvas, address: string): void {
  const context = contextOf(canvas);
  const { width, height } = SHARED;
  context.font = `700 20px ${FONTS.typed}`;
  const wide = context.measureText(address).width;
  context.fillStyle = PAPER;
  context.fillRect(width - wide - 34, height - 44, wide + 34, 44);
  context.fillStyle = INK;
  context.fillText(address, width - wide - 18, height - 15);
}
