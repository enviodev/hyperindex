import { Random } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { type Color, type Point, Sheet } from "../../collapse/wax.ts";
import { EDGES, inOneLine, isPretend, LINKS, type LinkId } from "../words.ts";
import { UPRIGHT, WIDE } from "../front.ts";
import { blank, contextOf, letters, lettersWidth, LINE, mixed, peeled, recolored, type Sticker, traced } from "./sticker.ts";
import { drawnFor, type Neighbour, neighbour, peelOf, smallOne, yearSticker } from "./things.ts";

// The picture of a link, and the front of the card: the same sticker on the page of an album, lying and standing.

/** Dots to one unit. All of it is drawn twice as large and then made smaller, or the wax has jagged edges. */
const SCALE = 2;
const DARK = "#1a0c18";
/** X lays the title over the lowest fifth of a picture, and others cut a bit off all round. Whatever matters is inside of this. */
export const SAFE = { left: 60, top: 45, right: 1140, bottom: 504 };
const TITLE = { left: 60, top: 50, most: 150, width: 505 };
const REST = { most: 52, least: 38, width: 470, gap: 24, line: 1.04 };
const STAMP = { width: 236, height: 84, gap: 16 };
const PLACE = { left: 545, right: 1062, top: 36, bottom: 512 };
const NAME = { x: 1068, y: 110, size: 0.92 };
const YEAR = { x: 1124, y: 224 };
/** The front has nothing but its name, so that goes from side to side, and the train has the rest. */
const POSTER = { title: { top: 44, most: 170, width: 1064 }, thing: { left: 384, right: 1150, top: 190, bottom: 522 }, rest: { size: 60, y: 326 } };

const isDarkOn = (ground: string): Color => {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(ground.slice(at, at + 2), 16)) as [number, number, number];
  return red * 0.3 + green * 0.59 + blue * 0.11 > 140 ? "charcoal" : "white";
};

interface Lying {
  x: number;
  y: number;
  size: number;
  tilt: number;
}
/** With the middle of what the knife left at x and y. */
function placed(context: CanvasRenderingContext2D, { scale, bounds: { left, top, width, height } }: Sticker, { x, y, size, tilt }: Lying, draw: () => void): void {
  context.save();
  context.translate(x, y);
  context.rotate(tilt);
  context.scale(size / scale, size / scale);
  context.translate(-(left + width / 2) * scale, -(top + height / 2) * scale);
  draw();
  context.restore();
}
function lay(context: CanvasRenderingContext2D, sticker: Sticker, lying: Lying, weight = 1): void {
  placed(context, sticker, lying, () => {
    for (const [color, blur, x, y] of [[`rgba(20,8,4,${0.42 * weight})`, 16, 5, 9], [`rgba(20,8,4,${0.35 * weight})`, 2, 1, 2]] as const) {
      Object.assign(context, { shadowColor: color, shadowBlur: blur * SCALE, shadowOffsetX: x * SCALE, shadowOffsetY: y * SCALE });
      context.drawImage(sticker.canvas, 0, 0);
    }
  });
}
/** Its printed place on the page. It shows, for nobody sticks one on quite straight. */
function printedPlace(context: CanvasRenderingContext2D, { shape, ...sticker }: Sticker, { x, y, size }: Lying, ground: string): void {
  const copy = () => {
    const canvas = blank(shape.width, shape.height);
    contextOf(canvas).drawImage(shape, 0, 0);
    return canvas;
  };
  placed(context, { shape, ...sticker }, { x: x + 9, y: y + 12, size, tilt: 0 }, () => {
    const light = recolored(copy(), mixed(ground, "#ffffff", 0.45));
    for (let i = 0; i < 16; i++) context.drawImage(light, Math.cos(i * 0.393) * 5 * sticker.scale, Math.sin(i * 0.393) * 5 * sticker.scale);
    context.drawImage(recolored(copy(), mixed(ground, DARK, 0.3)), 0, 0);
  });
}

/** Of a sticker that is turned by `tilt`. */
const turnedSize = ({ bounds: { width, height } }: Sticker, tilt: number) => ({ width: width * Math.cos(tilt) + height * Math.abs(Math.sin(tilt)), height: height * Math.cos(tilt) + width * Math.abs(Math.sin(tilt)) });
/** As large as it goes, in the middle. */
function fitted(sticker: Sticker, { left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }, tilt: number): Lying {
  const { width, height } = turnedSize(sticker, tilt);
  return { x: (left + right) / 2, y: (top + bottom) / 2, size: Math.min((right - left) / width, (bottom - top) / height), tilt };
}

/** How much of the small sticker lies over the large one, from 0 to 1. */
function overlap(large: Sticker, under: Lying, small: Sticker, over: Lying): number {
  const SHRUNK = 8;
  const seen = (parts: readonly (readonly [Sticker, Lying])[]): number => {
    const canvas = blank(UPRIGHT.width / SHRUNK + 20, UPRIGHT.height / SHRUNK);
    const context = contextOf(canvas);
    context.scale(1 / SHRUNK, 1 / SHRUNK);
    for (const [sticker, lying] of parts) {
      placed(context, sticker, lying, () => context.drawImage(sticker.shape, 0, 0));
      context.globalCompositeOperation = "source-in";
    }
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let dots = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 127) dots++;
    return dots;
  };
  return seen([[small, over], [large, under]]) / seen([[small, over]]);
}

/** One flat colour with the line of the toy train along its foot, and whatever is written on it in chalk. */
function page(id: LinkId, { width, height, rail, light }: { width: number; height: number; rail: number; light: Point }, write: (sheet: Sheet) => void): HTMLCanvasElement {
  const { ground } = LINKS[id];
  const sheet = new Sheet({ width, height, scale: SCALE, seed: id, paper: ground });
  const at = (x: number) => rail + Math.sin(x * 0.009) * 7;
  const [dark, pale] = [mixed(ground, DARK, 0.2), mixed(ground, "#ffffff", 0.2)];
  for (let x = -10; x < width + 20; x += 46) sheet.line([[x, at(x) - 7], [x + 2, at(x) + 31]], dark, 12, 0.95);
  for (const down of [1, 23]) sheet.line(Array.from({ length: Math.ceil(width / 60) + 3 }, (_, i): Point => [i * 60 - 60, at(i * 60 - 60) + down]), pale, 8, 0.95, 1.5);
  write(sheet);
  const canvas = sheet.canvas();
  const context = contextOf(canvas);
  context.scale(SCALE, SCALE);
  // Rays from behind the thing, that are gone before they reach the edge.
  const [x, y] = light;
  const far = Math.min(width, height) * 0.92;
  const rays = context.createRadialGradient(x, y, 60, x, y, far);
  for (const [stop, alpha] of [[0, 0.08], [0.6, 0.055], [1, 0]] as const) rays.addColorStop(stop, `rgba(255,255,255,${alpha})`);
  context.fillStyle = rays;
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2 + 0.12;
    traced(context, [[x, y], ...[-0.12, 0.12].map((aside): Point => [x + Math.cos(angle + aside) * far, y + Math.sin(angle + aside) * far])]);
    context.fill();
  }
  const corners = context.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.5, width / 2, height / 2, Math.hypot(width, height) / 2);
  corners.addColorStop(0, "#00000000");
  corners.addColorStop(1, "#00000016");
  context.fillStyle = corners;
  context.fillRect(0, 0, width, height);
  return canvas;
}
const chalk = (sheet: Sheet, text: string, x: number, y: number, size: number, color: Color, align: "left" | "center" = "left"): void => {
  for (const aside of [0, 1.6, -1.2]) sheet.write(text, x + aside, y, size, color, { press: 1, loose: 0, align });
};
const chalkWidth = (text: string, size: number) => new Sheet({ width: 4, height: 4, seed: "chalk" }).widthOf(text, size);

const NEIGHBOURS: readonly Neighbour[] = ["duck", "sandwich", "house", "cat", "yam", "hamster", "key"];
/** Never the same as what is on the sticker already. */
const IS_THERE: Partial<Record<LinkId, readonly Neighbour[]>> = { tin: ["cat", "house"], cats: ["cat"], yams: ["yam", "sandwich"], twins: ["hamster"], kitten: ["cat"], machine: ["cat"], pieces: ["house"], words: ["house"], safe: ["key"], robot: ["key"], horse: ["yam"], drive: ["key"], snooze: ["key"] };
/** Something of its own for each, and the same every time. */
function chosenFor(id: LinkId): { neighbour: Neighbour; tilt: number } {
  const random = new Random(`${id} sticker`);
  // Most stickers have a duck on them.
  const others = NEIGHBOURS.filter((name) => name !== "duck" && !IS_THERE[id]?.includes(name));
  return { neighbour: others[Math.floor(random.next() * others.length)]!, tilt: (random.next() < 0.5 ? -1 : 1) * (0.02 + random.next() * 0.03) };
}

export interface WideLayout {
  title: { size: number; bottom: number; top: number; width: number };
  rest: { size: number; top: number };
  stamp: number | null;
}
/** The words: as large as they go beside the sticker, and over what X covers. */
export function wideLayout(id: LinkId): WideLayout {
  const { picture: { title, rest } } = LINKS[id];
  let small = REST.most;
  while (small > REST.least && rest.some((line) => chalkWidth(line, small) > REST.width)) small--;
  const below = REST.gap + rest.length * small * REST.line + (isPretend(id) ? STAMP.gap + STAMP.height : 0);
  const high = (size: number) => size * (LINE * (title.length - 1) + 1.02);
  let size = TITLE.most;
  while (title.some((line) => lettersWidth(line, size) > TITLE.width) || TITLE.top + high(size) + below > SAFE.bottom) size--;
  const top = TITLE.top + (SAFE.bottom - TITLE.top - high(size) - below) * 0.4;
  const bottom = top + high(size);
  return {
    title: { size, top, bottom, width: Math.max(...title.map((line) => lettersWidth(line, size))) },
    rest: { size: small, top: bottom + REST.gap },
    stamp: isPretend(id) ? bottom + below - STAMP.height / 2 : null,
  };
}

/** What a chat shows beside the link. */
export function wide(id: LinkId): HTMLCanvasElement {
  if (id === "front") return poster(id);
  const { ground, picture, year } = LINKS[id];
  const layout = wideLayout(id);
  const thing = drawnFor(id);
  const { neighbour: name, tilt } = chosenFor(id);
  const small: [Sticker, Lying][] = [];
  small.push([smallOne("game"), { ...NAME, tilt: 0.09 }]);
  if (year) small.push([yearSticker(year), { ...YEAR, size: 0.94, tilt: 0.1 }]);
  const left = Math.max(PLACE.left, TITLE.left + layout.title.width + 20);
  const upTo = (right: number) => fitted(thing, { ...PLACE, left, right }, tilt);
  let { right } = PLACE;
  while (right > 985 && small.some(([sticker, lying]) => overlap(thing, upTo(right), sticker, lying) > 0.04)) right -= 11;
  const place = upTo(right);
  const canvas = page(id, { ...WIDE, rail: 567, light: [place.x, place.y] }, (sheet) => {
    for (const [i, line] of picture.rest.entries()) chalk(sheet, line, TITLE.left + 6, layout.rest.top + layout.rest.size * (0.8 + i * REST.line), layout.rest.size, isDarkOn(ground));
  });
  const context = contextOf(canvas);
  const beside = neighbour(name);
  lay(context, beside, { x: WIDE.width - 78 + turnedSize(beside, 0.2).width * 0.36, y: 486, size: 0.72, tilt: 0.2 });
  printedPlace(context, thing, place, ground);
  lay(context, peeled(thing, ...peelOf(id)), place);
  const title = letters(picture.title, layout.title.size);
  lay(context, title, { x: TITLE.left + title.bounds.width / 2 - 9, y: (layout.title.top + layout.title.bottom) / 2, size: 1, tilt: -0.02 }, 0.8);
  if (layout.stamp !== null) lay(context, smallOne("pretend"), { x: TITLE.left + STAMP.width / 2, y: layout.stamp, size: 1, tilt: -0.05 });
  for (const [sticker, lying] of small) lay(context, sticker, lying);
  return smaller(canvas, WIDE.width, WIDE.height);
}

function poster(id: LinkId): HTMLCanvasElement {
  const { ground, picture } = LINKS[id];
  const name = inOneLine(picture.title);
  let size = POSTER.title.most;
  while (lettersWidth(name, size) > POSTER.title.width) size--;
  const thing = drawnFor(id);
  const place = fitted(thing, POSTER.thing, chosenFor(id).tilt);
  const canvas = page(id, { ...WIDE, rail: 567, light: [place.x, place.y] }, (sheet) => {
    for (const [i, line] of picture.rest.entries()) chalk(sheet, line, TITLE.left + 6, POSTER.rest.y + i * POSTER.rest.size * REST.line, POSTER.rest.size, isDarkOn(ground));
  });
  const context = contextOf(canvas);
  printedPlace(context, thing, place, ground);
  lay(context, peeled(thing, ...peelOf(id)), place);
  lay(context, letters([name], size), { x: WIDE.width / 2, y: POSTER.title.top + size * 0.51, size: 1, tilt: -0.012 }, 0.8);
  return smaller(canvas, WIDE.width, WIDE.height);
}

const EDGE = { wide: 46, foot: 130, corner: 28, outer: 58 };
const INSIDE = { left: EDGE.wide, top: EDGE.wide, right: UPRIGHT.width - EDGE.wide, bottom: UPRIGHT.height - EDGE.foot };
const HEAD = { top: 66, most: 200, width: 900, high: 262 };
/** Where the thing may be, between the title and what is said under it. It hangs over the foil on the right. */
const STAGE = { left: 92, right: 1066, bottom: 1010 };

/** The title in one line, or cut into two of about the same length. */
function headLines(title: readonly string[]): readonly string[] {
  const words = inOneLine(title).split(" ");
  const ways = [words.length, ...words.keys()].filter((cut) => cut > 0).map((cut) => [words.slice(0, cut).join(" "), words.slice(cut).join(" ")].filter(Boolean));
  return ways.map((lines) => ({ lines, size: headSize(lines) })).reduce((best, way) => (way.size > best.size ? way : best)).lines;
}
function headSize(lines: readonly string[]): number {
  let size = HEAD.most;
  while (lines.some((line) => lettersWidth(line, size) > HEAD.width) || size * (LINE * (lines.length - 1) + 1.02) > HEAD.high) size--;
  return size;
}
/** Matt sweet paper that has been smoothed out again: broad creases, and two tones of one colour. */
function foil(color: string): HTMLCanvasElement {
  const { width, height } = UPRIGHT;
  const canvas = blank(width * SCALE, height * SCALE);
  const context = contextOf(canvas);
  context.scale(SCALE, SCALE);
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  const random = new Random(`foil ${color}`);
  // Large creases first, and small ones over them that let them through.
  for (const [step, strength] of [[132, 0.62], [47, 0.34]] as const) {
    const across = Math.ceil(width / step) + 2;
    const corners = Array.from({ length: Math.ceil(height / step) + 2 }, (_, row) => Array.from({ length: across }, (_, column): Point => [(column - 0.5 + (random.next() - 0.5) * 0.95) * step, (row - 0.5 + (random.next() - 0.5) * 0.95) * step]));
    const layer = blank(canvas.width / 4, canvas.height / 4);
    const creased = contextOf(layer);
    creased.scale(SCALE / 4, SCALE / 4);
    for (let row = 0; row + 1 < corners.length; row++) for (let column = 0; column + 1 < across; column++) {
      const [a, b, c, d] = [corners[row]![column]!, corners[row]![column + 1]!, corners[row + 1]![column + 1]!, corners[row + 1]![column]!];
      for (const crease of random.next() < 0.5 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]]) {
        const tone = random.next() - 0.5;
        creased.globalAlpha = Math.abs(tone) * 2 * strength;
        creased.fillStyle = mixed(color, tone < 0 ? DARK : "#ffffff", 0.6);
        traced(creased, crease);
        creased.fill();
      }
    }
    context.filter = `blur(${step / 14}px)`;
    context.drawImage(layer, 0, 0, width, height);
  }
  context.filter = "none";
  return canvas;
}
const cardShape = (context: CanvasRenderingContext2D, part: "outside" | "inside") => {
  const { width, height } = UPRIGHT;
  context.beginPath();
  if (part === "outside") context.rect(0, 0, width, height);
  else context.roundRect(INSIDE.left, INSIDE.top, INSIDE.right - INSIDE.left, INSIDE.bottom - INSIDE.top, EDGE.corner);
};

/** The front of the card, and in white what of it shines. `address` is printed on its foot, for a picture that travels alone has no other way back. */
export function upright(id: LinkId, address: string): { picture: HTMLCanvasElement; shine: HTMLCanvasElement } {
  const { kind, ground, picture: { title, rest }, year } = LINKS[id];
  const { width, height } = UPRIGHT;
  const { neighbour: name, tilt } = chosenFor(id);
  const lines = headLines(title);
  const size = headSize(lines);
  const headBottom = HEAD.top + size * (LINE * (lines.length - 1) + 1.02);
  // On one line if that can be read, or else on the two that the wide one has.
  const said = inOneLine(rest);
  const sentences = chalkWidth(said, 60) <= 900 ? [said] : rest;
  let small = 72;
  while (sentences.some((line) => chalkWidth(line, small) > 900)) small--;
  const restBottom = INSIDE.bottom - 44;
  const thing = drawnFor(id);
  const stage = { ...STAGE, top: headBottom + 14, bottom: restBottom - sentences.length * small * REST.line - (isPretend(id) ? 70 : 34) };
  const place = fitted(thing, stage, tilt);
  const seen = turnedSize(thing, tilt);
  // A narrow one stays in the middle of the card, and not of where it may be.
  if (seen.width * place.size < STAGE.right - STAGE.left - 60) place.x = width / 2;
  const canvas = page(id, { width, height, rail: INSIDE.bottom - 34, light: [place.x, place.y] }, (sheet) => {
    for (const [i, line] of sentences.entries()) chalk(sheet, line, width / 2, restBottom - small * (0.22 + (sentences.length - 1 - i) * REST.line), small, isDarkOn(ground), "center");
  });
  const context = contextOf(canvas);
  lay(context, neighbour(name), { x: INSIDE.left - 6, y: stage.bottom - 190, size: 0.95, tilt: -0.3 });
  // The foil goes over whatever sticks out of the page.
  const edge = foil(EDGES[kind]);
  const rim = contextOf(edge);
  rim.globalCompositeOperation = "destination-out";
  cardShape(rim, "inside");
  rim.fill();
  context.save();
  Object.assign(context, { shadowColor: "#0008", shadowBlur: 10 * SCALE, shadowOffsetY: 3 * SCALE });
  context.drawImage(edge, 0, 0, width, height);
  context.restore();
  Object.assign(context, { strokeStyle: mixed(EDGES[kind], "#ffffff", 0.55), lineWidth: 4 });
  cardShape(context, "inside");
  context.stroke();
  Object.assign(context, { font: `400 58px ${FONTS.hand}`, textAlign: "center", fillStyle: "#fff6dc", strokeStyle: "#fff6dc", lineWidth: 1.6, shadowColor: "#000c", shadowBlur: 14, shadowOffsetY: 3 });
  context.strokeText(address, width / 2, height - 46);
  context.fillText(address, width / 2, height - 46);
  Object.assign(context, { shadowColor: "#0000", shadowBlur: 0, shadowOffsetY: 0 });

  context.save();
  cardShape(context, "inside");
  context.clip();
  printedPlace(context, thing, place, ground);
  context.restore();
  const held = peeled(thing, ...peelOf(id));
  lay(context, held, place);
  const onTop: [Sticker, Lying][] = [[letters(lines, size, { isCentred: true, rim: 13 }), { x: width / 2, y: (HEAD.top + headBottom) / 2 + 6, size: 1, tilt: -0.02 }]];
  if (isPretend(id)) onTop.push([smallOne("pretend"), { x: INSIDE.left + 168, y: stage.bottom + 4, size: 1.12, tilt: -0.06 }]);
  if (id !== "front") {
    const right = INSIDE.right - 122;
    const corners = [[right, stage.bottom - 50], [right, stage.top + (year ? 190 : 70)], [INSIDE.left + 122, stage.top + 70]] as const;
    const ways = corners.map(([x, y]) => ({ x, y, size: 0.98, tilt: 0.09 })).map((lying) => ({ lying, hidden: overlap(thing, place, smallOne("game"), lying) }));
    onTop.push([smallOne("game"), ways.reduce((best, way) => (way.hidden < best.hidden - 0.02 ? way : best)).lying]);
  }
  if (year) onTop.push([yearSticker(year), { x: INSIDE.right - 70, y: headBottom + 50, size: 1.15, tilt: 0.1 }]);
  for (const [sticker, lying] of onTop) lay(context, sticker, lying, 0.8);

  const shine = blank(canvas.width, canvas.height);
  const light = contextOf(shine);
  light.scale(SCALE, SCALE);
  light.drawImage(edge, 0, 0, width, height);
  light.globalCompositeOperation = "destination-out";
  placed(light, held, place, () => light.drawImage(held.canvas, 0, 0));
  light.globalCompositeOperation = "source-over";
  placed(light, held, place, () => light.drawImage(held.shine, 0, 0));
  light.globalCompositeOperation = "destination-out";
  for (const [sticker, lying] of onTop) placed(light, sticker, lying, () => light.drawImage(sticker.shape, 0, 0));
  return { picture: smaller(canvas, width, height), shine: smaller(recolored(shine, "#ffffff"), width / 2, height / 2) };
}

function smaller(canvas: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  const small = blank(width, height);
  const context = contextOf(small);
  context.imageSmoothingQuality = "high";
  context.drawImage(canvas, 0, 0, width, height);
  return small;
}
