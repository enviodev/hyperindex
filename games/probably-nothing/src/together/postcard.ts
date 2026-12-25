import { Crayon } from "./crayon.ts";
import type { Lamp } from "./lamp-code.ts";
import type { Keepsake } from "./lamp-list.ts";
import { colorOf, nameOf } from "./lamps.ts";
import { dateOf, type PostcardWords } from "./postcard-words.ts";

/** The size pages ask for when a link is unfurled, so one picture does for both. */
export const POSTCARD_SIZE = { width: 1200, height: 630 };
/** For the front door on a phone that is held upright. */
const TALL_SIZE = { width: 658, height: 1096 };

const HAND = `"Patrick Hand", "Chalkboard SE", "Comic Sans MS", cursive`;
const TYPED = `"Courier Prime", "Courier New", monospace`;
const SIGN = `"Barlow Condensed", "Arial Narrow", sans-serif`;
const INK = "#2b2320";
const PICTURE = { x: 34, y: 34, width: 590, height: 562 };

/** Waits for the lettering, which is drawn once. If it can't be had, other lettering does. */
export async function lettering(): Promise<void> {
  await Promise.all([`400 40px ${HAND}`, `400 40px ${TYPED}`, `600 40px ${SIGN}`].map((font) => document.fonts.load(font))).catch(() => {});
}

function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && context.measureText(longer).width <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** Each about 150 wide, with its foot on y = 0. */
const DRAWINGS: Record<Exclude<Keepsake, "nothing">, (crayon: Crayon, x: number, y: number) => void> = {
  "a wooden block": (crayon, x, y) => {
    crayon.shape([[x - 62, y - 100], [x - 30, y - 132], [x + 84, y - 132], [x + 56, y - 100]], "#f0c987");
    crayon.shape([[x + 56, y - 100], [x + 84, y - 132], [x + 84, y - 26], [x + 56, y]], "#b9793f");
    crayon.box(x - 3, y - 50, 118, 100, "#e0a45c");
    crayon.line([[x - 30, y - 24], [x - 3, y - 80], [x + 24, y - 24]], "#c0392b", 11);
    crayon.line([[x - 18, y - 44], [x + 12, y - 44]], "#c0392b", 10);
  },
  "a marble": (crayon, x, y) => {
    crayon.round(x, y - 62, 62, "#4b9fd8");
    crayon.line([[x - 34, y - 40], [x - 6, y - 74], [x + 12, y - 50], [x + 36, y - 88]], "#f5d24a", 15);
    crayon.line([[x - 30, y - 90], [x - 18, y - 102]], "#ffffff", 11);
  },
  "a spare button": (crayon, x, y) => {
    crayon.round(x, y - 64, 64, "#d9483b");
    crayon.round(x, y - 64, 45, "#e77463", "#8d1f16");
    for (const [dx, dy] of [[-15, -15], [15, -15], [-15, 15], [15, 15]] as const) crayon.round(x + dx, y - 64 + dy, 7, "#2b2320", null);
    crayon.line([[x - 15, y - 79], [x + 15, y - 49]], "#fff3dc", 5);
    crayon.line([[x + 15, y - 79], [x - 15, y - 49]], "#fff3dc", 5);
  },
  "a lemon": (crayon, x, y) => {
    crayon.shape([[x - 92, y - 46], [x - 68, y - 62], [x - 40, y - 96], [x + 10, y - 104], [x + 52, y - 84], [x + 70, y - 58], [x + 92, y - 48], [x + 70, y - 32], [x + 40, y - 6], [x - 14, y], [x - 54, y - 18], [x - 70, y - 36]], "#f7d53c");
    crayon.shape([[x + 14, y - 104], [x + 34, y - 140], [x + 78, y - 140], [x + 50, y - 110]], "#6aa84f");
    crayon.line([[x - 38, y - 66], [x - 14, y - 80]], "#fffbe0", 10);
  },
  "a square of carpet": (crayon, x, y) => {
    crayon.shape([[x - 96, y - 16], [x - 56, y - 92], [x + 98, y - 92], [x + 66, y - 16]], "#8e4bb0");
    crayon.line([[x - 64, y - 30], [x - 40, y - 78], [x + 74, y - 78], [x + 50, y - 30], [x - 64, y - 30]], "#f5c04a", 7);
    for (let i = 0; i < 9; i++) crayon.line([[x - 92 + i * 19.5, y - 14], [x - 94 + i * 19.5, y + 4]], "#f5c04a", 5);
  },
  "a hamster": (crayon, x, y) => {
    crayon.round(x - 34, y - 112, 15, "#e8a27c");
    crayon.round(x + 34, y - 112, 15, "#e8a27c");
    crayon.round(x, y - 60, 62, "#dca15a");
    crayon.round(x, y - 38, 34, "#fff0d8", null);
    for (const side of [-1, 1]) {
      crayon.round(x + side * 22, y - 76, 5, "#2b2320", null);
      crayon.line([[x + side * 12, y - 56], [x + side * 44, y - 60]], "#2b2320", 3);
      crayon.line([[x + side * 12, y - 50], [x + side * 42, y - 46]], "#2b2320", 3);
      crayon.round(x + side * 26, y - 4, 12, "#e8a27c");
    }
    crayon.round(x, y - 58, 7, "#d9483b", null);
  },
  "a duck ticket": (crayon, x, y) => {
    crayon.box(x, y - 54, 186, 92, "#f6e3a8", INK, -0.09);
    crayon.line([[x + 48, y - 104], [x + 56, y - 12]], INK, 4);
    crayon.round(x - 34, y - 46, 24, "#f7d53c", INK, { squash: 0.8, width: 4 });
    crayon.round(x - 14, y - 72, 14, "#f7d53c", INK, { width: 4 });
    crayon.line([[x, y - 72], [x + 14, y - 69]], "#e8762c", 8);
    crayon.round(x - 11, y - 76, 3, INK, null);
  },
  "a lunch tin": (crayon, x, y) => {
    crayon.line([[x - 30, y - 92], [x - 30, y - 122], [x + 30, y - 122], [x + 30, y - 92]], INK, 9);
    crayon.box(x, y - 46, 164, 92, "#4f8f6b");
    crayon.line([[x - 80, y - 60], [x + 80, y - 60]], "#234a36", 6);
    crayon.box(x, y - 58, 24, 22, "#f5c04a");
  },
  "a stamp": (crayon, x, y) => {
    crayon.box(x, y - 74, 116, 142, "#fdf6e3", INK, 0.06);
    crayon.box(x, y - 74, 86, 110, "#f5d24a", "#b7791f", 0.06);
    crayon.round(x, y - 88, 15, "#d9483b", null);
    crayon.shape([[x - 24, y - 34], [x - 16, y - 72], [x + 18, y - 72], [x + 24, y - 34]], "#d9483b", "#8d1f16", 4);
  },
  "an order card": (crayon, x, y) => {
    crayon.box(x, y - 76, 118, 150, "#fdf6e3", INK, 0.05);
    for (let i = 0; i < 5; i++) {
      crayon.line([[x - 34, y - 122 + i * 24], [x - 26, y - 114 + i * 24], [x - 14, y - 132 + i * 24]], "#4f8f6b", 6);
      crayon.line([[x - 2, y - 121 + i * 24], [x + 38, y - 119 + i * 24]], INK, 5);
    }
  },
  "a door key": (crayon, x, y) => {
    crayon.round(x - 52, y - 60, 40, "#f5c04a");
    crayon.round(x - 52, y - 60, 17, "#22304d", INK);
    crayon.box(x + 34, y - 60, 106, 18, "#f5c04a");
    crayon.box(x + 56, y - 40, 14, 28, "#f5c04a");
    crayon.box(x + 80, y - 42, 14, 24, "#f5c04a");
  },
};

/** A tunnel with a lamp shining into it, and whatever was found. */
function drawTunnel({ canvas, seed, glow, keepsake, others }: { canvas: HTMLCanvasElement; seed: number; glow: string; keepsake: Keepsake; others: readonly string[] }): void {
  const { width, height } = PICTURE;
  const crayon = new Crayon(width, height, seed);
  const floor = height - 118;
  const arch = (inset: number): [number, number][] => {
    const [left, right, top] = [inset, width - inset, inset * 0.7 + 18];
    const reach = (right - left) / 2;
    return [[left, floor], ...Array.from({ length: 19 }, (_, i): [number, number] => [left + reach - Math.cos((i / 18) * Math.PI) * reach, top + reach * 0.86 - Math.sin((i / 18) * Math.PI) * reach * 0.86]), [right, floor]];
  };
  crayon.fill([[0, 0], [width, 0], [width, height], [0, height]], "#2d4a7a", { width: 15, slant: 0.4 });
  crayon.fill([[0, floor], [width, floor], [width, height], [0, height]], "#8a5a34", { width: 13, slant: 0.1 });
  crayon.fill(arch(58), "#22304d", { width: 13, alpha: 0.95 });
  crayon.fill(arch(130), "#141c30", { width: 13, alpha: 1 });
  for (const inset of [58, 130]) crayon.line(arch(inset), "#f0c987", 6);
  for (const [i, color] of others.entries()) {
    const x = width * (0.33 + ((i * 0.618) % 1) * 0.35);
    const y = 178 + ((i * 47) % 90);
    crayon.round(x, y, 15, color, null);
    crayon.round(x, y, 5, "#fffbe8", null);
  }

  // The light, out of the wagon and onto the shelf.
  crayon.fill([[126, height - 172], [width - 92, 150], [width - 60, height - 128]], glow, { alpha: 0.6, width: 12, slant: 0.9 });
  const shelf = height - 196;
  crayon.box(width - 192, shelf + 9, 246, 20, "#a8703a");
  crayon.line([[width - 290, shelf + 20], [width - 268, shelf + 56]], INK, 6);
  crayon.line([[width - 94, shelf + 20], [width - 116, shelf + 56]], INK, 6);
  if (keepsake !== "nothing") DRAWINGS[keepsake](crayon, width - 192, shelf - 4);

  for (const y of [height - 62, height - 34]) crayon.line([[-10, y], [width + 10, y]], "#4a4a52", 8);
  for (let x = 20; x < width; x += 58) crayon.line([[x, height - 74], [x - 10, height - 20]], "#5b3a22", 12);
  crayon.shape([[28, height - 168], [192, height - 168], [172, height - 84], [48, height - 84]], "#c0392b");
  crayon.line([[40, height - 134], [180, height - 134]], "#f5d24a", 9);
  for (const x of [68, 152]) {
    crayon.round(x, height - 68, 25, "#f0c987");
    crayon.round(x, height - 68, 6, INK, null);
  }
  // The duck comes along.
  crayon.round(76, height - 188, 23, "#f7d53c", INK, { squash: 0.8, width: 4 });
  crayon.round(96, height - 214, 14, "#f7d53c", INK, { width: 4 });
  crayon.line([[110, height - 214], [124, height - 210]], "#e8762c", 8);
  crayon.round(100, height - 217, 3, INK, null);
  crayon.line([[158, height - 168], [158, height - 196]], INK, 7);
  crayon.round(160, height - 208, 15, "#fffbe8", "#f5a623");
  crayon.onto(canvas.getContext("2d")!, PICTURE.x, PICTURE.y);
}

function drawPaper(context: CanvasRenderingContext2D, seed: number, { width, height } = POSTCARD_SIZE): void {
  context.fillStyle = "#f6ecd6";
  context.fillRect(0, 0, width, height);
  let state = seed + 7;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 2600; i++) {
    context.fillStyle = random() < 0.5 ? "rgba(140,104,60,.09)" : "rgba(255,255,255,.35)";
    context.fillRect(random() * width, random() * height, 1 + random() * 9, 1);
  }
}

function drawStamp(context: CanvasRenderingContext2D, block: number, x: number, y: number): void {
  const [width, height] = [112, 134];
  context.save();
  context.translate(x, y);
  context.rotate(0.05);
  context.fillStyle = "#fffaf0";
  context.shadowColor = "rgba(60,38,20,.35)";
  context.shadowBlur = 7;
  context.shadowOffsetY = 2;
  context.fillRect(0, 0, width, height);
  context.shadowColor = "transparent";
  context.fillStyle = "#f6ecd6";
  for (let i = 0; i <= 8; i++) for (const edge of [0, height]) dot(context, (i / 8) * width, edge, 5);
  for (let i = 0; i <= 10; i++) for (const edge of [0, width]) dot(context, edge, (i / 10) * height, 5);
  const crayon = new Crayon(width, height, block);
  crayon.fill([[14, 14], [98, 14], [98, 98], [14, 98]], "#9fd6ff", { width: 7 });
  crayon.round(52, 70, 24, "#f7d53c", INK, { squash: 0.8, width: 3 });
  crayon.round(69, 44, 14, "#f7d53c", INK, { width: 3 });
  crayon.line([[82, 44], [93, 48]], "#e8762c", 7);
  crayon.round(72, 41, 2.5, INK, null);
  crayon.onto(context, 0, 0);
  context.fillStyle = INK;
  context.textAlign = "center";
  context.font = `600 17px ${SIGN}`;
  context.fillText("ONE DUCK", width / 2, 118);
  context.restore();
  // Franked with the number of the block, by somebody in a hurry.
  context.save();
  context.translate(x - 4, y + 88);
  context.rotate(-0.16);
  context.strokeStyle = context.fillStyle = "rgba(43,35,32,.62)";
  context.lineWidth = 3;
  context.beginPath();
  context.arc(0, 0, 47, 0, 7);
  context.arc(0, 0, 38, 0, 7);
  context.stroke();
  for (let i = 0; i < 4; i++) {
    context.beginPath();
    context.moveTo(50, -24 + i * 15);
    for (let along = 0; along <= 72; along += 6) context.lineTo(50 + along, -24 + i * 15 + Math.sin(along / 9) * 3.5);
    context.stroke();
  }
  context.textAlign = "center";
  context.font = `600 15px ${SIGN}`;
  context.fillText("BLOCK", 0, -8);
  context.fillText(block.toLocaleString("en-US"), 0, 11);
  context.restore();
}
function dot(context: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  context.beginPath();
  context.arc(x, y, radius, 0, 7);
  context.fill();
}

/** The whole card. `address` is written on it, for whoever only gets the picture. */
export async function drawPostcard({ words, lamp, others = [], address }: { words: PostcardWords; lamp: Lamp; others?: readonly Lamp[]; address: string }): Promise<HTMLCanvasElement> {
  await lettering();
  const canvas = document.createElement("canvas");
  Object.assign(canvas, POSTCARD_SIZE);
  const context = canvas.getContext("2d")!;
  drawPaper(context, words.block);
  drawTunnel({ canvas, seed: words.block, glow: colorOf(lamp), keepsake: words.keepsake, others: others.map(colorOf) });
  drawStamp(context, words.block, 1050, 36);

  const left = 664;
  const width = POSTCARD_SIZE.width - left - 40;
  context.textBaseline = "alphabetic";
  context.fillStyle = "#7a5b3a";
  context.font = `400 21px ${TYPED}`;
  context.fillText(dateOf(words.time), left, 62);
  context.fillText(`Page ${words.block.toLocaleString("en-US")}`, left, 90);
  let y = 214;
  context.fillStyle = INK;
  context.font = `400 31px ${HAND}`;
  for (const line of wrap(context, words.question, width)) {
    context.fillText(line, left, y);
    y += 36;
  }
  let size = 78;
  do context.font = `400 ${size}px ${HAND}`;
  while (context.measureText(words.answer).width > width - 10 && (size -= 2) > 20);
  y += size * 0.8 + 4;
  context.fillStyle = "#c0392b";
  context.fillText(words.answer, left, y);
  const underline = new Crayon(width + 10, 24, words.block);
  underline.line([[6, 13], [Math.min(width, context.measureText(words.answer).width + 6), 9]], "#f5a623", 7);
  underline.onto(context, left - 6, y + 8);
  y += 64;
  context.fillStyle = INK;
  context.font = `400 29px ${HAND}`;
  for (const line of wrap(context, words.remark, width)) {
    context.fillText(line, left, y);
    y += 34;
  }
  const found = words.keepsake === "nothing" ? "" : ` P.S. I brought back ${words.keepsake}.`;
  context.fillStyle = "#7a5b3a";
  context.font = `400 23px ${HAND}`;
  context.fillText(`${nameOf(lamp)}'s lamp.${found}`, left, 546);
  context.font = `400 18px ${TYPED}`;
  let shown = `Probably Nothing, ${address.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  while (context.measureText(shown).width > width) shown = `${shown.slice(0, -2)}…`;
  context.fillText(shown, left, 584);
  return canvas;
}

/** Where the words of a cover go, and how big what isn't its title is. */
const COVERS = {
  wide: { size: POSTCARD_SIZE, left: 664, title: 250, about: { y: 434, size: 32, lines: ["A toy railway through things that people", "really did. Bring a lamp. You don't need", "to know anything."] }, small: { y: 584, size: 21 }, stamp: { x: 1050, y: 36 } },
  tall: { size: TALL_SIZE, left: 40, title: 716, about: { y: 898, size: 43, lines: ["A toy railway through things that", "people really did. Bring a lamp.", "You don't need to know anything."] }, small: { y: 1060, size: 29 }, stamp: { x: 500, y: 622 } },
} as const;

/** The picture for the page itself: for links to the game, and behind its front door. */
export async function drawCover(shape: keyof typeof COVERS): Promise<HTMLCanvasElement> {
  await lettering();
  const { size, left, title, about, small, stamp } = COVERS[shape];
  const canvas = document.createElement("canvas");
  Object.assign(canvas, size);
  const context = canvas.getContext("2d")!;
  drawPaper(context, 2140, size);
  drawTunnel({ canvas, seed: 2140, glow: "#ffd08a", keepsake: "a wooden block", others: ["#f7a8b8", "#9fd6ff", "#b7e3a1", "#ffcf4d", "#d9b8ff"] });
  drawStamp(context, 2140, stamp.x, stamp.y);
  context.fillStyle = "#c0392b";
  context.font = `400 98px ${HAND}`;
  context.fillText("Probably", left, title);
  context.fillText("Nothing", left, title + 90);
  const underline = new Crayon(400, 24, 21);
  underline.line([[6, 14], [310, 9]], "#f5a623", 8);
  underline.onto(context, left - 6, title + 106);
  context.fillStyle = INK;
  context.font = `400 ${about.size}px ${HAND}`;
  for (const [i, line] of about.lines.entries()) context.fillText(line, left, about.y + i * (about.size + 6));
  context.fillStyle = "#7a5b3a";
  context.font = `400 ${small.size}px ${TYPED}`;
  context.fillText("No coins. No sign-in. One duck.", left, small.y);
  return canvas;
}
