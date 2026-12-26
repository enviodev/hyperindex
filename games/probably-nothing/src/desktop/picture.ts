import { DESKTOP, type Entrance, ENTRANCES } from "../story/desktop-words.ts";
import { grain, Hand, INK, type Point } from "./hand.ts";
import { type Layout, makerSpot, seatOf, type Spot, tapeOf } from "./layout.ts";
import type { Page } from "./pages.ts";
import { drawObject, engine, letterBlock, loudspeaker, moon, wagon } from "./things.ts";

/** What is chosen, and the edge of what isn't, to be told from the paper and the lettering by weak eyes as well. */
const CHOSEN = "#256b67";
const EDGE = "#8f7b50";
export const CARGO = [["E", INK.blue], ["N", INK.green], ["V", INK.purple], ["I", INK.orange], ["O", INK.teal]] as const;

/** What there is to see beside the usual. */
export interface OnShow {
  about: string;
  /** Under the button. */
  promise: string;
  entrance: Entrance | null;
  day: { number: string; rest: string };
  /** Somebody who has been here goes on from where they were. */
  isBack: boolean;
  /** The sound is off. */
  isSilent: boolean;
}
/** The five letters of the button. */
export const lettersOf = ({ entrance, isBack }: Pick<OnShow, "entrance" | "isBack">): string => (entrance ? ENTRANCES[entrance].start : isBack && DESKTOP.goOn) || DESKTOP.start;

/** The desktop, drawn once for the window. `isLast` is the one that goes onto the glass of the television, and has its size: everything is on the train. */
export function paint(canvas: HTMLCanvasElement, layout: Layout, onShow: OnShow, isLast: boolean): void {
  const { width, height, tube } = layout;
  // On a wide window the television's own glass is narrower. What is on it is drawn the same, stroke for stroke.
  const whole = { width: Math.max(width, tube.width), height: tube.height };
  const picture = isLast ? tube : whole;
  const dots = dotsPerPixel();
  const beyond = { x: (picture.width - width) / 2, y: (picture.height - height) / 2 };
  Object.assign(canvas, { width: Math.round(picture.width * dots), height: Math.round(picture.height * dots) });
  Object.assign(canvas.style, { left: `${-beyond.x}px`, top: `${-beyond.y}px`, width: `${picture.width}px`, height: `${picture.height}px` });
  const context = canvas.getContext("2d")!;
  context.scale(dots, dots);
  context.translate(beyond.x, beyond.y);
  drawDesktop(context, layout, onShow, dots, { left: (width - whole.width) / 2, right: (width + whole.width) / 2, top: -beyond.y, bottom: height + beyond.y }, isLast);
}
/** The same with the button on it, for a glass that `layout` fills. */
export function paintOnGlass(context: CanvasRenderingContext2D, layout: Layout, onShow: OnShow, dots: number): void {
  drawDesktop(context, layout, onShow, dots, { left: 0, right: layout.width, top: 0, bottom: layout.height }, false);
  const { start: { x, y }, block } = layout;
  const hand = new Hand(context, 7);
  for (const [i, letter] of [...lettersOf(onShow)].entries()) hand.at(x + i * block, y, block, letterBlock(letter, INK.red));
}
function drawDesktop(context: CanvasRenderingContext2D, layout: Layout, onShow: OnShow, dots: number, edges: Edges, isLast: boolean): void {
  const { width, height, titleSize, small } = layout;
  const hand = new Hand(context, 2140);
  drawScenery(hand, layout, edges);
  const { train, pitch } = layout;
  for (const i of CARGO.keys()) hand.at(train.x + i * pitch, train.y, pitch, wagon);
  hand.at(train.x + 5.12 * pitch, train.y, pitch, engine);
  if (isLast) for (const [i, [letter, color]] of CARGO.entries()) {
    const { x, y, size } = seatOf(layout, i);
    hand.at(x, y, size, letterBlock(letter, color));
  }
  if (layout.isTall) drawBeyond(hand, layout, edges);
  if (layout.object && onShow.entrance) hand.at(layout.object.x, layout.object.y, layout.object.size, () => drawObject(hand, onShow.entrance!, onShow.day), -0.08);
  drawTape(hand, layout.tape);
  grain(context, dots);

  // Letters go on last, without the grain, so that they stay sharp.
  const bigLetters = (text: string, y: number, turn: number) =>
    hand.words(text, width / 2 + titleSize * 0.03, y + titleSize * 0.045, titleSize, "#101a33", { bold: 0.045, turn }).words(text, width / 2, y, titleSize, INK.cream, { bold: 0.03, turn });
  if (layout.isTall) {
    bigLetters(DESKTOP.title[0], layout.title + titleSize * 0.76, -0.02);
    bigLetters(DESKTOP.title[1], layout.title + titleSize * 1.56, 0.012);
  } else bigLetters(DESKTOP.title.join(" "), layout.title + titleSize * 0.72, -0.01);
  hand.words(onShow.about, width / 2, layout.about + small, fitting(hand, onShow.about, small * 1.12, Math.min(width, tubeWidth(layout)) - 24), INK.cream);
  drawTapeOfDesktop(hand, layout, onShow.isSilent);
  if (layout.again && !isLast) underlined(hand, DESKTOP.fromTheStart, layout.again, small);
  underlined(hand, DESKTOP.maker, makerSpot(layout), Math.max(18, Math.min(23, height * 0.028)));
  if (isLast) hand.words(DESKTOP.ready, width / 2, layout.start.y + layout.block * 0.6, small * 1.8, INK.yellow);
}
const tubeWidth = ({ tube }: Layout) => tube.width * 0.97;
const underlined = (hand: Hand, words: string, { x, y, width, height }: Spot, size: number) => {
  const long = hand.width(words, size);
  hand.words(words, x + width / 2, y + height * 0.62, size, INK.cream);
  hand.context.fillStyle = INK.cream;
  hand.context.fillRect(x + (width - long) / 2, y + height * 0.62 + 4, long, 1);
};

/** A page of Envio OS. */
export const paintPage = (context: CanvasRenderingContext2D, size: { width: number; height: number }, page: Page, dots: number, inset?: number): void => paintSheet(context, size, page, dots, DESKTOP.system, inset);
/** A sheet of paper under a strip of tape, which says whose it is on the left, and on the right what is on it, both so far from the edge. */
export function paintSheet(context: CanvasRenderingContext2D, { width, height }: { width: number; height: number }, { title, words, presses }: Page, dots: number, whose: string, inset?: number): void {
  const hand = new Hand(context, 55);
  hand.fill([[0, 0], [width, 0], [width, height], [0, height]], INK.paper, { step: 11, streak: "#e9d3a6", strength: 0.04 });
  drawTape(hand, { x: -9, y: 0, width: width + 18, height: tapeOf(height) });
  for (const { look, isOn, x, y, width: wide, height: tall } of presses) {
    if (look === "bar") {
      const share = (x - presses.find((other) => other.y === y)!.x) / wide / 5;
      const high = tall * (0.28 + 0.6 * share);
      hand.box(x + wide * 0.16, y + tall * 0.94 - high, wide * 0.68, high, isOn ? CHOSEN : "#efe0bd", isOn ? INK.ink : EDGE, 2.5);
    } else if (look === "button") hand.box(x + 2, y + 2, wide - 4, tall - 4, INK.yellow, INK.ink, 3);
    else if (isOn) hand.box(x + 2, y + 3, wide - 4, tall - 6, CHOSEN, INK.ink, 3);
    else hand.line([[x + 2, y + 3], [x + wide - 2, y + 3], [x + wide - 2, y + tall - 3], [x + 2, y + tall - 3], [x + 2, y + 3]], EDGE, 2.5);
  }
  grain(context, dots);
  drawTapeWords(hand, width, height, title === whose ? "" : title, { whose, inset });
  for (const { text, x, y, size, align, room } of words) hand.words(text, x, y, fitting(hand, text, size, room ?? width - 24), INK.ink, { align });
  for (const { text, look, isOn, x, y, width: wide, height: tall } of presses) {
    const size = fitting(hand, text, Math.min(26, tall * 0.52), wide - 10);
    if (text) hand.words(text, x + wide / 2, y + tall / 2 + size * 0.34, size, look === "choice" && isOn ? INK.cream : INK.ink);
  }
}
const fitting = (hand: Hand, text: string, size: number, room: number) => Math.min(size, (size * room) / Math.max(1, hand.width(text, size)));

export const dotsPerPixel = () => Math.min(3, devicePixelRatio);

interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function drawScenery(hand: Hand, layout: Layout, { left, right, top, bottom }: Edges): void {
  const { width, height, rail, pitch, isTall, title, status, small } = layout;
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
    Math.abs(x - width / 2) < width * (isTall ? 0.5 : 0.31) && y > title && y < status + small * 3;
  for (let i = 0; i < 70; i++) {
    const [x, y, size] = [left + hand.random() * (right - left), top + hand.random() * (rail - top) * 0.66, unit * (0.5 + hand.random() * 0.7)];
    if (!isOnWords(x, y)) hand.line([[x - size, y], [x + size, y]], "#cfdcf2", size * 0.4).line([[x, y - size], [x, y + size]], "#cfdcf2", size * 0.4);
  }
  // The moon has been sewn on. On a phone it is only seen once the view goes back.
  const shining = isTall ? { x: right - (right - width) * 0.42, y: height * 0.2, size: unit * 26 } : { x: width / 2 - height * 0.57, y: height * 0.3, size: unit * 12 };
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
  const mouth = isTall ? { x: width + (right - width) * 0.5, size: pitch * 1.7 } : { x: Math.min(width * 0.84, width / 2 + height * 0.57), size: pitch * 1.75 };
  const arch = (radius: number): Point[] => [[mouth.x - radius, rail + 4], ...Array.from({ length: 13 }, (_, i): Point => [mouth.x - Math.cos((i / 12) * Math.PI) * radius, rail - mouth.size * 0.5 - Math.sin((i / 12) * Math.PI) * radius]), [mouth.x + radius, rail + 4]];
  hand.shape(arch(mouth.size * 0.62), "#5d5f7d", "#e9c48a", unit * 0.7).shape(arch(mouth.size * 0.42), "#0d1322", "#e9c48a", unit * 0.6);
  // Floor and rails.
  hand.fill(strip(rail, bottom), "#5a3f30", { step: unit * 2.4, streak: "#c99a68", strength: 0.12 });
  for (let x = left; x < right; x += pitch * 0.36) hand.line([[x, rail + 1], [x - 3, rail + pitch * 0.13]], "#2f2018", pitch * 0.075);
  hand.line([[left, rail + 1], [right, rail + 1]], "#b9c0c6", 4);
}

/** Only seen once the view goes back: what didn't fit on a phone. Whoever was measured here is growing. */
function drawBeyond(hand: Hand, { width, height, rail }: Layout, { right }: Edges): void {
  const [x, wide, from, tall] = [right - width * 0.27, width * 0.09, height * 0.3, rail - height * 0.3];
  hand.box(x, from, wide, tall, INK.yellow, INK.ink, 2.5);
  for (let i = 1; i < 12; i++) hand.line([[x, from + (tall * i) / 12], [x + wide * (i % 3 ? 0.35 : 0.7), from + (tall * i) / 12]], INK.ink, 2);
  for (const share of [0.42, 0.55, 0.68]) hand.words("me", x - width * 0.05, from + tall * share, width * 0.07, INK.cream);
}

/** Two goes with the roll, because the first one came out crooked. */
function drawTape(hand: Hand, { x: left, y: top, width, height }: Spot): void {
  const { context } = hand;
  const tall = height - 9;
  const right = left + width;
  const torn = (x: number, way: number): Point[] => Array.from({ length: 11 }, (_, i): Point => [x + (i % 2 ? way * 6 : 0) + hand.off(2), (tall * i) / 10]);
  const strip = (from: number, to: number, y: number, turn: number, points: readonly Point[]) => {
    context.save();
    context.translate(0, top + y);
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
  strip(left + width * 0.4, right, 6, -0.0035, [...torn(left + width * 0.4, -1), ...torn(right, 1).reverse()]);
  strip(left, left + width * 0.56, 2, 0.004, [...torn(left, -1), ...torn(left + width * 0.56, 1).reverse()]);
}

/** Whose it is on the left, and on the right where one is. */
function drawTapeWords(hand: Hand, width: number, height: number, right: string, { whose, inset = 14 }: { whose: string; inset?: number }): void {
  const tape = tapeOf(height);
  const large = lettersOnTape(tape);
  hand.words(whose, inset, tape * 0.64, large, INK.ink, { align: "left", bold: 0.03 }).words(right, width - inset, tape * 0.64, large, INK.ink, { align: "right" });
}
const lettersOnTape = (tape: number) => Math.max(20, Math.min(27, tape * 0.46));
/** The name of the system on the left. On the right, the sound and the way to the settings, both to be pressed. */
function drawTapeOfDesktop(hand: Hand, { tape, sound, settings }: Layout, isSilent: boolean): void {
  const large = lettersOnTape(tape.height);
  const line = tape.y + tape.height * 0.64;
  hand.words(DESKTOP.system, tape.x + 14, line, large, INK.ink, { align: "left", bold: 0.03 });
  for (const { x, y, width, height } of [sound, settings]) hand.box(x + 3, y + 8, width - 6, height - 18, INK.yellow, INK.ink, 3);
  hand.words(DESKTOP.settings, settings.x + settings.width / 2, line, Math.min(large, (large * (settings.width - 16)) / hand.width(DESKTOP.settings, large)), INK.ink);
  const size = Math.min(34, sound.height - 20);
  hand.at(sound.x + (sound.width - size) / 2, sound.y + (sound.height - 2 - size) / 2, size, loudspeaker(isSilent));
}
