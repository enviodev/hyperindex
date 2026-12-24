import { FONTS } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { CARDS, type Card, type CardId } from "./cards.ts";
import { drawPicture, isFramed, PICTURE, stampPicture } from "./drawings.ts";
import type { Marked } from "./score.ts";
import { Sheet } from "./wax.ts";

/** `wide` is what pages ask for when a link is unfurled. `tall` is for a phone that is held upright. */
export type CardShape = "wide" | "tall";
export const CARD_SIZES: Record<CardShape, { width: number; height: number }> = { wide: { width: 1200, height: 630 }, tall: { width: 800, height: 1220 } };

export const cardOf = (id: CardId): Card => CARDS.find((card) => card.id === id)!;

/** Waits for the lettering. If it can't be had, other lettering does. */
export async function cardLettering(): Promise<void> {
  await Promise.all([`400 40px ${FONTS.hand}`, `400 40px ${FONTS.typed}`, `700 40px ${FONTS.typed}`, `600 40px ${FONTS.sign}`].map((font) => document.fonts.load(font))).catch(() => {});
}

export interface CardWords {
  /** Nobody's yet: the picture that a link shows. */
  score: Marked | null;
  /** Written at the foot, so that a picture alone still says where to go. */
  address: string;
}

/** Everything on a card in the order somebody would read it out. */
export function readOut(id: CardId, score: Marked | null): string {
  const card = cardOf(id);
  return [card.drawing, card.joke, card.rest, ...(score ? [WAYS_BACK.score(score.score), score.mark, WAYS_BACK.cards(score.cards, score.of)] : []), ...(card.isPretend ? [WAYS_BACK.pretend] : []), `${WAYS_BACK.really} ${card.really}`].join(" ");
}

function lines(measure: (text: string) => number, text: string, width: number): string[] {
  const all: string[] = [];
  for (const word of text.split(" ")) {
    const longer = all.length ? `${all.at(-1)} ${word}` : word;
    if (all.length && measure(longer) <= width) all[all.length - 1] = longer;
    else all.push(word);
  }
  return all;
}

/** Where the typing goes and how big it is. On a tall card it stands on the address, as big as there is room for up to `ceiling`. */
interface Typing {
  x: number;
  width: number;
  size: number;
  top: number | { ceiling: number };
  address: { x: number; y: number; align: CanvasTextAlign; size: number };
}
const DARKEST = "#120c08";

export function drawCard(id: CardId, shape: CardShape, words: CardWords, scale = 1): HTMLCanvasElement {
  const card = cardOf(id);
  const size = CARD_SIZES[shape];
  const sheet = new Sheet({ ...size, scale, seed: id });
  const isWide = shape === "wide";
  // As big as it goes, since this is the part that has to be read in a small picture.
  const column = isWide ? { x: 26 + PICTURE.width + 34, width: size.width - 26 - PICTURE.width - 62 } : { x: 40, width: size.width - 76 };
  const room = isWide ? 268 : 176;
  let letters = isWide ? 84 : 96;
  let joke = lines((text) => sheet.widthOf(text, letters), card.joke, column.width);
  while (joke.length * letters * 0.94 > room || joke.some((line) => sheet.widthOf(line, letters) > column.width)) {
    letters -= 2;
    joke = lines((text) => sheet.widthOf(text, letters), card.joke, column.width);
  }
  // On a tall card there is room for two lines, so there are two.
  const across = joke.length === 1 && sheet.widthOf(card.joke, letters);
  const inTwo = across && !isWide && [0.6, 0.7, 0.8].map((share) => lines((text) => sheet.widthOf(text, letters), card.joke, across * share)).find((broken) => broken.length === 2);
  if (inTwo) joke = inTwo;
  const head = isWide ? 26 : 16;
  const picture = isWide ? { x: 26, y: 24, size: 1 } : { x: 40, y: head + joke.length * letters * 0.94 + 24, size: 720 / PICTURE.width };
  sheet.within(picture.x, picture.y, picture.size, () => {
    drawPicture(sheet, id);
    if (card.isPretend) stampPicture(sheet, id);
  }, PICTURE);
  const right = picture.x + PICTURE.width * picture.size;
  const foot = picture.y + PICTURE.height * picture.size;
  if (isFramed(id)) sheet.line([[picture.x, picture.y], [right, picture.y + 1]], "black", 5).line([[right, picture.y], [right + 1, foot]], "black", 5).line([[right, foot], [picture.x, foot + 1]], "black", 5).line([[picture.x, foot], [picture.x + 1, picture.y]], "black", 5);

  let y = head;
  for (const line of joke) sheet.write(line, column.x, (y += letters * 0.94) - letters * 0.12, letters, "red", { tilt: -0.012, press: 1 }).write(line, column.x + 1.6, y - letters * 0.12 + 1, letters, "red", { tilt: -0.012, press: 0.8, loose: 0 });

  y = isWide ? y + 14 : foot + 4;
  let rest = isWide ? 42 : 46;
  // One word alone on a line of its own looks like a mistake.
  const isLonely = (size: number) => (lines((text) => sheet.widthOf(text, size), card.rest, column.width).at(-1) ?? "").split(" ").length < 2;
  for (let smaller = rest; smaller > 30; smaller -= 1) {
    if (isLonely(smaller)) continue;
    rest = smaller;
    break;
  }
  for (const line of lines((text) => sheet.widthOf(text, rest), card.rest, column.width)) sheet.write(line, column.x, (y += rest * 0.98), rest, "black");

  if (words.score) {
    const { score, mark, cards, of } = words.score;
    const [found, sizes] = [WAYS_BACK.cards(cards, of), isWide ? { ring: 72, number: 80, mark: 40 } : { ring: 52, number: 58, mark: 46 }];
    const at = isWide ? { x: column.x + 74, y: 424 } : { x: column.x + 54, y: y + 66 };
    sheet.line(Sheet.ring(at.x, at.y, sizes.ring, sizes.ring * 0.8, 0.1).concat([[at.x - sizes.ring * 0.55, at.y - sizes.ring * 0.8]]), "blue", isWide ? 9 : 7, 0.95, 3);
    sheet.write(String(score), at.x, at.y + sizes.number * 0.31, sizes.number * (score > 99 ? 0.82 : 1), "blue", { align: "center", press: 1 });
    const beside = at.x + sizes.ring + 16;
    if (isWide) sheet.write(WAYS_BACK.outOf, beside, at.y + 8, 38, "blue").write(found, beside, at.y + 46, 30, "blue");
    else sheet.write(`${WAYS_BACK.outOf}. ${found}`, beside, at.y + 42, 34, "blue");
    const width = isWide ? column.width : column.x + column.width - beside;
    sheet.write(mark, isWide ? column.x : beside, isWide ? at.y + 104 : at.y + 4, Math.min(sizes.mark, (sizes.mark * width) / sheet.widthOf(mark, sizes.mark)), "green");
  }
  const canvas = sheet.canvas();
  type(canvas, card, words.address, scale, isWide
    ? { x: 34, width: 720, size: 21, top: foot + 31, address: { x: size.width - 30, y: 602, align: "right", size: 25 } }
    : { x: 40, width: 724, size: 38, top: { ceiling: y + (words.score ? 130 : 20) }, address: { x: 40, y: 1196, align: "left", size: 32 } });
  return canvas;
}

/** The part a grown-up added on a typewriter. */
function type(canvas: HTMLCanvasElement, card: Card, address: string, scale: number, at: Typing): void {
  const context = canvas.getContext("2d")!;
  context.scale(scale, scale);
  context.fillStyle = DARKEST;
  const { address: foot, top: from } = at;
  const isStanding = typeof from !== "number";
  const fontOf = (size: number) => `700 ${size}px ${FONTS.typed}`;
  const typed = (size: number) => {
    context.font = fontOf(size);
    return lines((line) => context.measureText(line).width, `${WAYS_BACK.really} ${card.really}`, at.width);
  };
  const topOf = (size: number) => (isStanding ? foot.y - 48 - (typed(size).length - 1) * size * 1.08 : from);
  let { size } = at;
  while (isStanding && size > 28 && topOf(size) - size < from.ceiling) size--;
  const [text, top] = [typed(size), topOf(size)];
  context.font = fontOf(size);
  for (const [i, line] of text.entries()) context.fillText(line, at.x, top + i * size * (isStanding ? 1.08 : 1.16));
  context.textAlign = foot.align;
  context.font = `700 ${Math.min(foot.size, (foot.size * at.width) / (address.length * foot.size * 0.601))}px ${FONTS.typed}`;
  context.fillText(address, foot.x, foot.y);
}
