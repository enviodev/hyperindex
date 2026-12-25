import { FONTS } from "../engine/text.ts";
import type { PageId } from "../story/pages.ts";

type Point = readonly [number, number];
/** What a small box of crayons has in it. */
const WAX = { red: "#d8432f", orange: "#ee8a2c", yellow: "#f3c32f", green: "#3f9a55", blue: "#2f6fbf", sky: "#7fb8dd", pink: "#ec8fa6", brown: "#8a5a34", tan: "#d3a066", grey: "#8d8a86", black: "#38312d", purple: "#7d58a8", white: "#fffaf0" };
type Color = keyof typeof WAX;

/** Somebody small, with a box of crayons, taking care. Pictures are 600 wide and 760 high. */
export class Crayon {
  private seed: number;
  private readonly context: CanvasRenderingContext2D;
  constructor(context: CanvasRenderingContext2D, seed: number) {
    this.context = context;
    this.seed = seed;
    context.lineCap = context.lineJoin = "round";
  }
  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }
  private off(amount: number): number {
    return (this.random() - 0.5) * 2 * amount;
  }
  /** Over the same line more than once, and never quite the same line. */
  line(points: readonly Point[], color: Color = "black", width = 9): this {
    const { context } = this;
    context.strokeStyle = WAX[color];
    for (let again = 0; again < 3; again++) {
      context.globalAlpha = 0.42;
      context.lineWidth = width * (0.75 + this.random() * 0.4);
      context.beginPath();
      for (const [i, [x, y]] of points.entries()) {
        const at: Point = [x + this.off(2.6), y + this.off(2.6)];
        const before = points[i - 1];
        if (!before) context.moveTo(...at);
        else context.quadraticCurveTo((before[0] + x) / 2 + this.off(3.5), (before[1] + y) / 2 + this.off(3.5), ...at);
      }
      context.stroke();
    }
    context.globalAlpha = 1;
    return this;
  }
  /** Coloured in, back and forth, and a bit over the edge. */
  fill(points: readonly Point[], color: Color, slant = -0.55): this {
    const { context } = this;
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    context.save();
    context.beginPath();
    const [middleX, middleY] = [(left + right) / 2, (top + bottom) / 2];
    for (const [i, [x, y]] of points.entries()) context[i ? "lineTo" : "moveTo"](x + Math.sign(x - middleX) * 3, y + Math.sign(y - middleY) * 3);
    context.closePath();
    context.clip();
    context.fillStyle = context.strokeStyle = WAX[color];
    context.globalAlpha = 0.34;
    context.fill();
    const lean = (bottom - top) * slant;
    for (let x = left - Math.abs(lean); x < right + Math.abs(lean); x += 7 + this.random() * 5) {
      context.globalAlpha = 0.3 + this.random() * 0.4;
      context.lineWidth = 6 + this.random() * 5;
      context.beginPath();
      context.moveTo(x + this.off(5) - lean / 2, top - 6);
      context.quadraticCurveTo(x + this.off(9), middleY, x + this.off(5) + lean / 2, bottom + 6);
      context.stroke();
    }
    context.restore();
    return this;
  }
  /** Coloured in, and gone round afterwards. */
  shape(points: readonly Point[], color: Color, edge: Color = "black", width = 8): this {
    return this.fill(points, color).line([...points, points[0]!], edge, width);
  }
  box(x: number, y: number, width: number, height: number, color: Color, edge: Color = "black"): this {
    const t = (amount: number) => this.off(amount);
    return this.shape([[x + t(5), y + t(5)], [x + width + t(5), y + t(5)], [x + width + t(5), y + height + t(5)], [x + t(5), y + height + t(5)]], color, edge);
  }
  ring(x: number, y: number, radius: number, tall = 1): Point[] {
    return Array.from({ length: 18 }, (_, i) => [x + Math.cos((i / 18) * Math.PI * 2) * radius * (1 + this.off(0.025)), y + Math.sin((i / 18) * Math.PI * 2) * radius * tall] as const);
  }
  ball(x: number, y: number, radius: number, color: Color, tall = 1, edge: Color = "black"): this {
    return this.shape(this.ring(x, y, radius, tall), color, edge, Math.min(8, 3 + radius / 8));
  }
  dot(x: number, y: number, radius = 6, color: Color = "black"): this {
    return this.fill(this.ring(x, y, radius), color).line([[x - 1, y], [x + 1, y]], color, radius * 1.5);
  }
  /** Two dots and a mouth. `mood` is 1 for pleased and -1 for the other thing. */
  face(x: number, y: number, size: number, mood: number): this {
    this.dot(x - size * 0.36, y - size * 0.14, size * 0.08).dot(x + size * 0.36, y - size * 0.14, size * 0.08);
    return this.line([[x - size * 0.3, y + size * (0.26 - 0.08 * mood)], [x, y + size * (0.26 + 0.14 * mood)], [x + size * 0.3, y + size * (0.26 - 0.08 * mood)]], "black", Math.max(3, size * 0.07));
  }
  frown(x: number, y: number, size: number): this {
    return this.line([[x - size * 0.52, y - size * 0.36], [x - size * 0.2, y - size * 0.22]], "black", size * 0.07).line([[x + size * 0.52, y - size * 0.36], [x + size * 0.2, y - size * 0.22]], "black", size * 0.07);
  }
  write(text: string, x: number, y: number, size: number, color: Color = "black", turn = 0): this {
    const { context } = this;
    context.save();
    context.translate(x, y);
    context.rotate(turn);
    context.textAlign = "center";
    context.font = `400 ${size}px ${FONTS.hand}`;
    context.fillStyle = WAX[color];
    for (let again = 0; again < 4; again++) {
      context.globalAlpha = 0.6;
      context.fillText(text, this.off(1.8), this.off(1.8));
    }
    context.restore();
    return this;
  }
  /** Wax only takes on the high parts of the paper. */
  grain(width: number, height: number, specks = 26000): void {
    const { context } = this;
    context.save();
    context.globalCompositeOperation = "destination-out";
    for (let i = 0; i < specks; i++) {
      context.globalAlpha = 0.2 + this.random() * 0.6;
      context.fillRect(this.random() * width, this.random() * height, 1 + this.random() * 2.4, 1 + this.random() * 1.6);
    }
    context.restore();
  }

  // ---- People and things that turn up more than once ----

  ground(y: number, color: Color = "green"): this {
    return this.fill([[10, y], [300, y - 8], [590, y + 4], [590, y + 70], [10, y + 74]], color, 1.4);
  }
  sun(x: number, y: number, size: number): this {
    for (let i = 0; i < 11; i++) {
      const [c, s] = [Math.cos(i * 0.571), Math.sin(i * 0.571)];
      this.line([[x + c * size * 1.3, y + s * size * 1.3], [x + c * size * (1.75 + (i % 2) * 0.25), y + s * size * (1.75 + (i % 2) * 0.25)]], "orange", 9);
    }
    return this.ball(x, y, size, "yellow", 1, "orange").face(x, y, size * 0.9, 1);
  }
  rat(x: number, y: number, size: number): this {
    this.line([[x + size * 0.8, y + size * 0.3], [x + size * 1.5, y + size * 0.5], [x + size * 1.7, y - size * 0.1]], "pink", 7);
    this.ball(x + size * 0.25, y, size * 0.8, "grey", 0.62);
    this.ball(x - size * 0.42, y - size * 0.62, size * 0.24, "pink").ball(x - size * 0.02, y - size * 0.68, size * 0.24, "pink");
    this.shape([[x - size * 1.15, y - size * 0.02], [x - size * 0.5, y - size * 0.5], [x - size * 0.05, y - size * 0.1], [x - size * 0.4, y + size * 0.3]], "grey");
    return this.dot(x - size * 0.52, y - size * 0.14, 6).dot(x - size * 1.15, y - size * 0.02, 9, "pink");
  }
  cat(x: number, y: number, size: number, color: Color): this {
    this.shape([[x - size, y - size * 0.4], [x - size * 0.86, y - size * 1.35], [x - size * 0.3, y - size * 0.86], [x + size * 0.3, y - size * 0.86], [x + size * 0.86, y - size * 1.35], [x + size, y - size * 0.4], [x + size * 0.7, y + size * 0.6], [x - size * 0.7, y + size * 0.6]], color);
    this.face(x, y - size * 0.1, size, 1);
    for (const side of [-1, 1]) for (const tilt of [-0.1, 0.14]) this.line([[x + side * size * 0.55, y + size * 0.05], [x + side * size * 1.25, y + size * tilt]], "black", 3);
    return this;
  }
  duck(x: number, y: number, size: number): this {
    this.ball(x, y, size, "yellow", 0.62, "orange").ball(x - size * 0.5, y - size * 0.86, size * 0.52, "yellow", 1, "orange");
    return this.shape([[x - size * 1.4, y - size * 0.86], [x - size * 0.98, y - size * 1.05], [x - size * 0.98, y - size * 0.64]], "orange", "red", 5).dot(x - size * 0.6, y - size * 1, 6);
  }
  hamster(x: number, y: number, size: number, color: Color = "tan"): this {
    this.ball(x - size * 0.5, y - size * 0.62, size * 0.24, "pink").ball(x + size * 0.5, y - size * 0.62, size * 0.24, "pink").ball(x, y, size, color, 0.78);
    this.line([[x - size * 0.5, y - size * 0.1], [x - size * 0.34, y], [x - size * 0.18, y - size * 0.1]], "black", 5).line([[x + size * 0.18, y - size * 0.1], [x + size * 0.34, y], [x + size * 0.5, y - size * 0.1]], "black", 5);
    return this.dot(x, y + size * 0.12, 6, "pink");
  }
  hands(from: Point, to: Point): this {
    return this.line([from, [(from[0] + to[0]) / 2, Math.max(from[1], to[1]) + 16], to], "black", 7);
  }
  bow(x: number, y: number, color: Color): this {
    return this.shape([[x, y], [x - 26, y - 16], [x - 26, y + 16]], color, color, 4).shape([[x, y], [x + 26, y - 16], [x + 26, y + 16]], color, color, 4);
  }
}

const DRAWINGS: Partial<Record<PageId, (draw: Crayon) => void>> = {
  genesis: (draw) => {
    draw.ground(560);
    for (const [i, color] of (["red", "yellow", "sky", "green"] as const).entries()) {
      const x = 40 + i * 136;
      if (i) draw.hands([x - 34, 470], [x + 2, 470]);
      draw.box(x, 400 - (i % 2) * 12, 102, 150, color).face(x + 51, 470 - (i % 2) * 12, 62, -1).frown(x + 51, 462 - (i % 2) * 12, 62);
      draw.line([[x + 28, 552], [x + 26, 584], [x + 12, 588]]).line([[x + 76, 552], [x + 78, 584], [x + 92, 588]]);
    }
    draw.rat(450, 280, 74).write("no.", 130, 340, 62, "red", -0.12).write("no.", 285, 330, 62, "red", 0.06);
  },
  dao: (draw) => {
    draw.ground(610, "sky");
    draw.line([[300, 130], [300, 84]]).ball(300, 74, 15, "red").box(214, 130, 172, 122, "grey").face(300, 190, 110, 1);
    draw.box(190, 262, 220, 210, "sky").box(228, 472, 46, 130, "grey").box(326, 472, 46, 130, "grey").ball(300, 330, 18, "red").write("GOOD BOY", 300, 420, 44, "white", -0.05);
    draw.line([[190, 300], [120, 330], [92, 270]], "black", 16).box(24, 128, 124, 150, "yellow").write("RULES", 86, 206, 36, "black", Math.PI).line([[52, 244], [120, 244]], "black", 5).line([[52, 224], [104, 224]], "black", 5);
    draw.line([[410, 300], [482, 330], [486, 400]], "black", 16);
    for (const [i, color] of (["red", "blue", "green", "orange", "purple", "pink", "yellow", "sky", "red"] as const).entries()) draw.ball(462 + (i % 3) * 44 + Math.floor(i / 3) * 7, 450 + Math.floor(i / 3) * 52, 19, color);
  },
  kitties: (draw) => {
    draw.ground(600);
    const cats = ["orange", "grey", "pink", "tan", "purple"] as const;
    for (const [i, color] of cats.entries()) draw.cat(110 + (i % 3) * 178 + (i > 2 ? 86 : 0), i > 2 ? 380 : 270, 74, color);
    draw.box(420, 356, 120, 92, "brown").line([[420, 356], [480, 410], [540, 356]], "black", 6).face(480, 420, 50, 1);
    draw.box(30, 440, 540, 150, "red").write("6 PLACES", 300, 532, 68, "white");
    draw.write("full!!", 470, 140, 64, "red", 0.14);
  },
  defi: (draw) => {
    draw.ground(620, "tan");
    for (const [x, color, count, name] of [[50, "purple", 5, "yams"], [440, "yellow", 1, "lemons"]] as const) {
      for (let i = 0; i < count; i++) draw.ball(x + 58 + (i % 2) * 6, 545 - i * 66, 36, color, 0.82);
      draw.line([[x, 210], [x, 600], [x + 116, 600], [x + 116, 210]], "blue", 10).write(name, x + 58, 178, 44, "blue");
    }
    draw.line([[250, 380], [250, 610]], "brown", 14).line([[250, 510], [350, 510], [350, 610]], "brown", 14).fill([[244, 492], [356, 492], [356, 516], [244, 516]], "brown");
    draw.write("nobody", 300, 350, 46, "red", -0.05).line([[300, 366], [296, 420], [282, 404]], "red", 6).line([[296, 420], [310, 402]], "red", 6);
    draw.ball(300, 684, 40, "yellow", 0.74).fill([[226, 706], [374, 706], [392, 742], [208, 742]], "pink").write("£££", 440, 730, 48, "red", -0.1);
  },
  jpegs: (draw) => {
    for (const [i, [x, y]] of ([[48, 80], [330, 80], [48, 360], [330, 360]] as const).entries()) {
      draw.box(x, y, 220, 220, "sky", i === 3 ? "orange" : "brown");
      draw.cat(x + 110, y + 146, 62, "orange").ball(x + 110, y + 36, 0.1, "red");
      draw.shape([[x + 74, y + 72], [x + 146, y + 72], [x + 110, y + 14]], "red");
    }
    draw.box(356, 610, 168, 66, "yellow", "orange").write("MINE", 440, 660, 54, "black").line([[240, 700], [300, 664], [342, 648]], "red", 9).line([[342, 648], [312, 642]], "red", 9).line([[342, 648], [322, 674]], "red", 9);
    draw.write("this one", 130, 712, 46, "red", -0.06);
  },
  peg: (draw) => {
    draw.ground(640, "brown");
    draw.box(120, 190, 270, 440, "tan").fill([[146, 218], [364, 218], [364, 604], [146, 604]], "black");
    draw.line([[146, 410], [364, 410]], "tan", 14);
    draw.shape([[390, 190], [520, 236], [520, 676], [390, 630]], "tan").ball(498, 448, 14, "red");
    draw.ball(254, 520, 66, "sky").write("$1", 254, 540, 62, "white").write("only paper", 254, 580, 34, "white", -0.06);
    for (const [x, y] of [[180, 390], [214, 392], [196, 366]] as const) draw.ball(x, y, 15, "yellow");
    draw.ball(66, 560, 32, "yellow", 1.2, "orange").box(48, 598, 36, 30, "grey").line([[66, 500], [66, 476]], "orange", 7).line([[24, 526], [6, 510]], "orange", 7).line([[106, 526], [116, 512]], "orange", 7);
  },
  merge: (draw) => {
    draw.ground(620);
    const heap: readonly (readonly [number, number, Color])[] = [[70, 582, "tan"], [170, 590, "orange"], [276, 584, "tan"], [120, 520, "brown"], [222, 522, "tan"], [170, 458, "tan"]];
    for (const [x, y, color] of heap) draw.hamster(x, y, 56, color);
    draw.write("z", 214, 390, 50, "blue").write("Z", 256, 346, 66, "blue", 0.1).write("Z", 312, 290, 84, "blue", 0.16);
    draw.box(366, 480, 200, 84, "red").ball(410, 590, 28, "grey").ball(522, 590, 28, "grey").box(500, 396, 34, 80, "grey");
    draw.ball(430, 424, 60, "pink", 0.82).ball(376, 430, 16, "pink").dot(372, 430, 4).dot(408, 404, 6).line([[424, 372], [446, 372]], "black", 7).ball(434, 340, 17, "yellow").shape([[452, 382], [482, 360], [476, 396]], "pink");
  },
  halt: (draw) => {
    draw.ground(610, "sky");
    draw.ball(240, 400, 150, "grey", 0.86).box(140, 500, 60, 104, "grey").box(276, 500, 60, 104, "grey");
    draw.ball(384, 330, 92, "grey").shape(draw.ring(312, 326, 56, 1.24), "pink").dot(404, 304, 9);
    draw.line([[456, 350], [506, 420], [488, 500], [520, 512]], "grey", 40).line([[424, 372], [452, 388]], "black", 6).line([[92, 380], [52, 430]], "grey", 12);
    draw.ball(404, 330, 0.1, "sky").fill([[400, 326], [408, 326], [410, 356], [398, 356]], "sky");
    draw.box(448, 516, 132, 66, "pink").write("8,888", 514, 564, 42, "black", 0.05);
    draw.duck(96, 590, 46).write("not his", 104, 700, 44, "blue", -0.04).line([[104, 662], [102, 636]], "blue", 6);
  },
  weekend: (draw) => {
    for (const [i, day] of ["Sat", "Sun", "Mon"].entries()) {
      const x = 34 + i * 186;
      draw.box(x, 220, 158, 240, i === 2 ? "yellow" : "black", "brown").write(day, x + 79, 190, 60, i === 2 ? "red" : "blue");
      draw.line([[x - 8, 474], [x + 166, 474]], "brown", 16);
    }
    draw.line([[290, 450], [318, 262]], "tan", 12).line([[318, 262], [296, 228]], "sky", 9).line([[318, 262], [318, 226]], "sky", 9).line([[318, 262], [342, 232]], "sky", 9);
    draw.box(442, 390, 62, 62, "red").line([[504, 404], [526, 408], [522, 434], [504, 438]], "red", 8).line([[458, 374], [466, 350], [456, 330]], "grey", 6).line([[486, 374], [494, 350], [484, 330]], "grey", 6);
    draw.ball(300, 610, 76, "yellow", 1, "orange").write("$1", 300, 634, 72, "green").write("phew", 456, 640, 50, "blue", 0.08);
  },
  letters: (draw) => {
    draw.ground(560);
    for (const [i, color] of (["green", "green", "green", "green", "green"] as const).entries()) {
      const x = 22 + i * 114;
      draw.shape([[x, 552], [x, 380], [x + 48, 330], [x + 96, 380], [x + 96, 552]], color).dot(x + 78, 470, 8, "yellow").line([[x + 24, 500], [x + 72, 500]], "black", 7);
      if (i === 3) draw.face(x + 48, 420, 62, 1);
    }
    draw.box(180, 130, 168, 108, "yellow").line([[180, 130], [264, 196], [348, 130]], "black", 6).write("?", 264, 290, 0.1);
    draw.line([[356, 210], [410, 246], [412, 304]], "red", 8).line([[412, 304], [396, 284]], "red", 8).line([[412, 304], [430, 286]], "red", 8);
    for (const y of [150, 184, 216]) draw.line([[90, y], [158, y]], "sky", 7);
    draw.write("shh", 412, 690, 60, "blue", -0.08);
  },
  head: (draw) => {
    draw.box(196, 200, 210, 190, "tan").face(300, 280, 130, 0.25).fill([[196, 196], [406, 196], [396, 164], [210, 164]], "blue").line([[180, 200], [430, 200]], "blue", 14);
    draw.box(30, 392, 540, 210, "brown").write("NEXT", 170, 520, 74, "white");
    draw.box(330, 440, 200, 140, "yellow").write("ANSWERS", 430, 524, 44, "red");
    for (const [x, turn] of [[354, -0.2], [420, 0.06], [488, 0.22]] as const) draw.box(x - 26, 392, 52, 60, "sky").write("yes", x, 432, 26, "black", turn);
    draw.ball(520, 350, 30, "yellow", 0.7, "orange").ball(520, 318, 7, "red");
  },
  locks: (draw) => {
    draw.fill([[10, 90], [590, 90], [590, 640], [10, 640]], "blue", 0.4);
    draw.box(200, 440, 220, 100, "red").ball(250, 560, 36, "grey").ball(376, 560, 38, "tan").line([[350, 548], [362, 536]], "brown", 6).line([[376, 540], [388, 530]], "brown", 6).line([[384, 566], [398, 554]], "brown", 6);
    draw.face(310, 480, 74, 1).write("TOOT", 310, 410, 92, "white", -0.05);
    const lamps = Array.from({ length: 21 }, (_, i) => [44 + ((i * 97) % 520), 124 + ((i * 53) % 130) + (i % 3) * 14] as const);
    for (const [x, y] of lamps) draw.ball(x, y, 15, "yellow", 1.1, "orange").line([[x, y + 18], [x, y + 46]], "yellow", 5);
    for (const x of [70, 130, 490, 548]) draw.ball(x, 500, 18, "yellow", 1.1, "orange").line([[x, 520], [x, 600]], "yellow", 6);
  },
  morning: (draw) => {
    draw.ground(620).sun(430, 190, 84);
    draw.line([[160, 380], [440, 380], [440, 610], [160, 610], [160, 380]], "red", 12).line([[160, 380], [96, 320]], "red", 12).line([[440, 380], [506, 322]], "red", 12);
    draw.write("(empty)", 300, 512, 58, "blue", -0.04);
    for (const [x, color] of [[60, "pink"], [120, "yellow"], [500, "purple"], [554, "red"]] as const) draw.line([[x, 690], [x, 640]], "green", 6).ball(x, 630, 14, color);
    draw.duck(96, 226, 40);
  },
};

/** Draws a chapter's picture on a page 680 wide, and wears it in. */
export function drawPicture(id: PageId, context: CanvasRenderingContext2D): void {
  const picture = document.createElement("canvas");
  [picture.width, picture.height] = [680, 980];
  const mine = picture.getContext("2d")!;
  mine.translate(44, 96);
  const crayon = new Crayon(mine, 7 + id.length * 31 + id.charCodeAt(0));
  DRAWINGS[id]?.(crayon);
  mine.setTransform(1, 0, 0, 1, 0, 0);
  crayon.grain(680, 980);
  // Smaller than it was drawn, for there is something else at the foot of the page.
  context.drawImage(picture, 54, -24, 571, 823);
}

/** The end of the line, with a line on it that goes on. 1000 by 850, and see-through where nobody has drawn. */
export function drawnTunnel(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [1000, 850];
  const crayon = new Crayon(canvas.getContext("2d")!, 77);
  const arch = (half: number, top: number, bottom: number): Point[] => [[500 - half, bottom], ...Array.from({ length: 15 }, (_, i) => [500 - Math.cos((i / 14) * Math.PI) * half, top + half - Math.sin((i / 14) * Math.PI) * half] as const), [500 + half, bottom]];
  crayon.shape(arch(330, 150, 800), "blue", "black", 13).fill(arch(210, 290, 620), "purple", 0.6).fill(arch(110, 400, 540), "yellow", 0.9);
  crayon.shape([[455, 540], [545, 540], [700, 800], [300, 800]], "brown", "black", 9);
  for (const [y, half] of [[770, 215], [715, 185], [665, 155], [622, 126], [585, 100], [556, 78]] as const) crayon.line([[500 - half, y], [500 + half, y]], "tan", 13);
  crayon.line([[470, 545], [365, 800]], "grey", 12).line([[530, 545], [635, 800]], "grey", 12);
  // The bricks round it, as far as whoever drew it felt like.
  for (let i = 0; i < 11; i++) {
    const angle = (i / 11) * Math.PI;
    crayon.line([[500 - Math.cos(angle) * 338, 480 - Math.sin(angle) * 338], [500 - Math.cos(angle) * 395, 480 - Math.sin(angle) * 395]], "red", 11);
  }
  crayon.line(arch(400, 82, 800), "red", 12).write("not a real tunnel", 210, 60, 52, "black", -0.05).line([[250, 78], [330, 130], [345, 175]], "black", 6).line([[318, 160], [346, 178], [360, 148]], "black", 6);
  crayon.grain(1000, 850);
  return canvas;
}
