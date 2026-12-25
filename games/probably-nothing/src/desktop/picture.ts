import { DESKTOP, type Entrance, PAPERS, type PaperId } from "../story/desktop-words.ts";
import { grain, Hand, INK, type Point } from "./hand.ts";
import { type Layout, makerSpot, seatOf } from "./layout.ts";
import { drawObject, engine, ICONS, letterBlock, moon, smallCard, wagon } from "./things.ts";

export const CARGO = [["E", INK.blue], ["N", INK.green], ["V", INK.purple], ["I", INK.orange], ["O", INK.teal]] as const;

/** What there is to see beside the usual. */
export interface OnShow {
  about: string;
  /** Under the button. */
  promise: string;
  entrance: Entrance | null;
  day: { number: string; rest: string };
  /** Cards that somebody has found, on the strip of tape. */
  cards: number;
}

/** The desktop as a picture of 4 to 3, drawn once for the window. `isLast` is the one that goes onto the glass of the television: everything is on the train. */
export function paint(canvas: HTMLCanvasElement, layout: Layout, onShow: OnShow, isLast: boolean): void {
  const { width, height, picture, titleSize, small } = layout;
  const dots = dotsPerPixel();
  const beyond = { x: (picture.width - width) / 2, y: (picture.height - height) / 2 };
  Object.assign(canvas, { width: Math.round(picture.width * dots), height: Math.round(picture.height * dots) });
  Object.assign(canvas.style, { left: `${-beyond.x}px`, top: `${-beyond.y}px`, width: `${picture.width}px`, height: `${picture.height}px` });
  const context = canvas.getContext("2d")!;
  context.scale(dots, dots);
  context.translate(beyond.x, beyond.y);
  const hand = new Hand(context, 2140);
  const edges = { left: -beyond.x, right: width + beyond.x, top: -beyond.y, bottom: height + beyond.y };

  drawScenery(hand, layout, edges);
  const { train, pitch } = layout;
  for (const i of CARGO.keys()) hand.at(train.x + i * pitch, train.y, pitch, wagon);
  hand.at(train.x + 5.12 * pitch, train.y, pitch, engine);
  if (isLast) for (const [i, [letter, color]] of CARGO.entries()) {
    const { x, y, size } = seatOf(layout, i);
    hand.at(x, y, size, letterBlock(letter, color));
  }
  for (const { id, x, y, width: cell } of layout.icons) hand.at(x + (cell - layout.icon) / 2, y, layout.icon, ICONS[id], hand.off(0.05));
  drawBeyond(hand, layout, edges);
  if (layout.object && onShow.entrance) hand.at(layout.object.x, layout.object.y, layout.object.size, () => drawObject(hand, onShow.entrance!, onShow.day), -0.08);
  drawTape(hand, layout, edges);
  grain(context, dots);

  // Letters go on last, without the grain, so that they stay sharp.
  const bigLetters = (text: string, y: number, turn: number) =>
    hand.words(text, width / 2 + titleSize * 0.03, y + titleSize * 0.045, titleSize, "#101a33", { bold: 0.045, turn }).words(text, width / 2, y, titleSize, INK.cream, { bold: 0.03, turn });
  if (layout.isTall) {
    bigLetters(DESKTOP.title[0], layout.title + titleSize * 0.76, -0.02);
    bigLetters(DESKTOP.title[1], layout.title + titleSize * 1.56, 0.012);
  } else bigLetters(DESKTOP.title.join(" "), layout.title + titleSize * 0.72, -0.01);
  const fitting = (text: string, size: number, room: number) => Math.min(size, (size * room) / hand.width(text, size));
  hand.words(onShow.about, width / 2, layout.about + small, fitting(onShow.about, small * 1.12, width - 20), INK.cream);
  const nameOf = (id: PaperId, x: number, y: number) => hand.words(PAPERS[id].name, x, y, Math.max(17, Math.min(23, height * 0.026)), INK.cream, { rim: INK.rim });
  for (const { id, x, y, width: cell } of layout.icons) nameOf(id, x + cell / 2, y + layout.icon + 19);
  drawTapeWords(hand, layout, onShow.cards);
  const maker = makerSpot(layout);
  const size = fitting(DESKTOP.maker, Math.max(17, Math.min(21, height * 0.026)), width - 16);
  const line = maker.y + 28;
  hand.words(DESKTOP.maker, width / 2, line, size, INK.cream);
  const long = hand.width(DESKTOP.maker, size);
  context.fillStyle = INK.cream;
  context.fillRect(width / 2 - long / 2, line + 4, long, 1);
  if (isLast) for (const [i, words] of DESKTOP.stepBack.entries()) hand.words(words, width / 2, layout.start.y + layout.block * 0.45 + i * small * 1.7, small * 1.45, INK.yellow);
}
export const dotsPerPixel = () => Math.min(2, devicePixelRatio);

interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function drawScenery(hand: Hand, layout: Layout, { left, right, top, bottom }: Edges): void {
  const { width, height, rail, pitch, isTall, title, status, small, icons } = layout;
  const { context } = hand;
  const unit = Math.min(width, height) / 100;
  const strip = (from: number, to: number): Point[] => [[left, from], [right, from], [right, to], [left, to]];
  hand.fill(strip(top, bottom), "#26437c", { step: unit * 2.6, streak: "#7fa3d8", strength: 0.17 });
  // Behind the title it is a bit darker, so the letters come forward.
  const night = context.createRadialGradient(width / 2, height * 0.42, 0, width / 2, height * 0.42, Math.max(width, height) * 0.62);
  night.addColorStop(0, "#14234acc");
  night.addColorStop(1, "#14234a00");
  context.fillStyle = night;
  context.fillRect(left, top, right - left, bottom - top);
  const isOnWords = (x: number, y: number) =>
    (Math.abs(x - width / 2) < width * (isTall ? 0.5 : 0.31) && y > title && y < status + small * 3) || icons.some((icon) => x > icon.x - 6 && x < icon.x + icon.width + 6 && y > icon.y - 6 && y < icon.y + icon.height + 6);
  for (let i = 0; i < 70; i++) {
    const [x, y, size] = [left + hand.random() * (right - left), top + hand.random() * (rail - top) * 0.66, unit * (0.5 + hand.random() * 0.7)];
    if (!isOnWords(x, y)) hand.line([[x - size, y], [x + size, y]], "#cfdcf2", size * 0.4).line([[x, y - size], [x, y + size]], "#cfdcf2", size * 0.4);
  }
  // The moon has been sewn on. It is only seen once the view goes back.
  const shining = isTall ? { x: right - (right - width) * 0.42, y: height * 0.2, size: unit * 26 } : { x: width * 0.2, y: top * 0.5, size: Math.min(unit * 17, -top * 0.8) };
  hand.at(shining.x - shining.size / 2, shining.y - shining.size / 2, shining.size, moon);

  // Hills, in patches.
  const hill = (from: number, to: number, rise: number, color: string, seams: readonly number[]) => {
    const points = Array.from({ length: 25 }, (_, i): Point => [from + ((to - from) * i) / 24, rail - Math.sin((i / 24) * Math.PI) * rise]);
    hand.fill([...points, [to, rail + 9], [from, rail + 9]], color, { step: unit * 1.8, streak: "#dff0c0", strength: 0.13 });
    context.setLineDash([unit * 1.6, unit * 1.3]);
    hand.line(points.map(([x, y]): Point => [x, y + unit * 2]), "#e6dcae", unit * 0.4);
    for (const share of seams) hand.line([[from + (to - from) * share, rail], [from + (to - from) * (share + 0.03), rail - Math.sin((share + 0.03) * Math.PI) * rise + unit * 2]], "#e6dcae", unit * 0.4);
    context.setLineDash([]);
  };
  const span = right - left;
  hill(left - span * 0.1, left + span * 0.5, height * (isTall ? 0.15 : 0.2), "#2b5a6b", [0.3, 0.55, 0.8]);
  hill(left + span * 0.45, right + span * 0.12, height * (isTall ? 0.17 : 0.23), "#2f5f78", [0.25, 0.5, 0.72]);
  hill(left + span * 0.2, left + span * 0.82, height * (isTall ? 0.1 : 0.12), "#2f6b56", [0.2, 0.45, 0.7]);
  // The tunnel at the end of the line.
  const mouth = isTall ? { x: width + (right - width) * 0.5, size: pitch * 1.7 } : { x: width * 0.84, size: pitch * 1.75 };
  const arch = (radius: number): Point[] => [[mouth.x - radius, rail + 4], ...Array.from({ length: 13 }, (_, i): Point => [mouth.x - Math.cos((i / 12) * Math.PI) * radius, rail - mouth.size * 0.5 - Math.sin((i / 12) * Math.PI) * radius]), [mouth.x + radius, rail + 4]];
  hand.shape(arch(mouth.size * 0.62), "#5d5f7d", "#e9c48a", unit * 0.7).shape(arch(mouth.size * 0.42), "#0d1322", "#e9c48a", unit * 0.6);
  // Floor and rails.
  hand.fill(strip(rail, bottom), "#5a3f30", { step: unit * 2.4, streak: "#c99a68", strength: 0.12 });
  for (let x = left; x < right; x += pitch * 0.36) hand.line([[x, rail + 1], [x - 3, rail + pitch * 0.13]], "#2f2018", pitch * 0.075);
  hand.line([[left, rail + 1], [right, rail + 1]], "#b9c0c6", 4);
}

/** Only seen once the view goes back: what didn't fit on a phone, and what the rails lie on. */
function drawBeyond(hand: Hand, { width, height, isTall, icon, pitch, rail }: Layout, { left, right, top, bottom }: Edges): void {
  if (isTall) {
    const size = Math.min(-left * 0.42, icon * 1.7);
    for (const [i, id] of (["socks", "solitaire"] as const).entries()) {
      const y = height * (0.24 + i * 0.27);
      hand.at(left * 0.55 - size / 2, y, size, ICONS[id], 0.04 - i * 0.1);
      hand.words(PAPERS[id].name, left * 0.55, y + size + 24, 22, INK.cream, { rim: INK.rim });
    }
    // Whoever was measured here is growing.
    const [x, wide, from, tall] = [right - width * 0.13, width * 0.09, height * 0.3, rail - height * 0.3];
    hand.box(x, from, wide, tall, INK.yellow, INK.ink, 2.5);
    for (let i = 1; i < 12; i++) hand.line([[x, from + (tall * i) / 12], [x + wide * (i % 3 ? 0.35 : 0.7), from + (tall * i) / 12]], INK.ink, 2);
    for (const share of [0.42, 0.55, 0.68]) hand.words("me", x - width * 0.05, from + tall * share, width * 0.07, INK.cream);
    return;
  }
  // The oldest blocks are at the bottom, one behind the other.
  const size = Math.min((bottom - height) * 0.62, pitch * 1.1);
  const y = height + (bottom - height - size) * 0.45;
  hand.line([[left - 9, y + size / 2], [right + 9, y + size / 2]], INK.cream, 3);
  for (let i = 0, x = left + size * 0.4; x < right; i++, x += size * 1.55) hand.at(x, y, size, letterBlock(String(i), CARGO[i % CARGO.length]![1]), hand.off(0.07));
  if (-top > 60) hand.words("me", width * 0.5, top * 0.35, -top * 0.3, INK.cream, { turn: -0.06 });
}

/** Two goes with the roll, because the first one came out crooked. */
function drawTape(hand: Hand, { width, tape }: Layout, { left, right }: Edges): void {
  const { context } = hand;
  const tall = tape - 9;
  const torn = (x: number, way: number): Point[] => Array.from({ length: 11 }, (_, i): Point => [x + (i % 2 ? way * 6 : 0) + hand.off(2), (tall * i) / 10]);
  const strip = (from: number, to: number, y: number, turn: number, points: readonly Point[]) => {
    context.save();
    context.translate(0, y);
    context.rotate(turn);
    context.beginPath();
    for (const [i, [x, py]] of points.entries()) context[i ? "lineTo" : "moveTo"](x, py);
    context.closePath();
    context.save();
    Object.assign(context, { shadowColor: "#0b132899", shadowBlur: 5, shadowOffsetY: 3, globalAlpha: 0.95, fillStyle: INK.tape });
    context.fill();
    context.restore();
    context.clip();
    // Crinkles run across it.
    for (let x = from; x < to; x += 3 + hand.random() * 16) {
      context.globalAlpha = 0.1 + hand.random() * 0.16;
      context.strokeStyle = hand.random() < 0.5 ? "#fffdf0" : "#a98c52";
      context.lineWidth = 1 + hand.random() * 2;
      context.beginPath();
      context.moveTo(x + hand.off(3), 0);
      context.lineTo(x + hand.off(4), tall);
      context.stroke();
    }
    context.restore();
  };
  strip(width * 0.4, right + 9, 6, -0.0035, [...torn(width * 0.4, -1), [right + 9, tall], [right + 9, 0]]);
  strip(left - 9, width * 0.56, 2, 0.004, [[left - 9, 0], [left - 9, tall], ...torn(width * 0.56, 1).reverse()]);
}

function drawTapeWords(hand: Hand, { width, tape, isTall }: Layout, cards: number): void {
  const large = Math.max(21, Math.min(27, tape * 0.46));
  hand.words(DESKTOP.system, 14, tape * 0.64, large, INK.ink, { align: "left", bold: 0.03 });
  hand.words(DESKTOP.clock, width - 14, tape * 0.64, large * 0.92, INK.ink, { align: "right" });
  if (cards === 0) {
    if (!isTall) hand.words(DESKTOP.motto, width / 2, tape * 0.62, large * 0.92, INK.ink);
    return;
  }
  // Between the two words, closer together the more there are.
  const room = width - 2 * (28 + hand.width(DESKTOP.clock, large * 0.92));
  const stamp = tape * 0.72;
  const step = Math.min(stamp * 0.78, (room - stamp) / Math.max(1, cards - 1));
  for (let i = 0; i < cards; i++) hand.at(width / 2 - stamp / 2 + (i - (cards - 1) / 2) * step, tape * 0.05, stamp, smallCard(CARGO[i % CARGO.length]![1]), hand.off(0.09));
}
