import { FONTS } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { CARDS, type Card, type CardId } from "./cards.ts";
import { drawPicture, PICTURE, stampPicture } from "./drawings.ts";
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

export function drawCard(id: CardId, shape: CardShape, words: CardWords, scale = 1): HTMLCanvasElement {
  const card = cardOf(id);
  const size = CARD_SIZES[shape];
  const sheet = new Sheet({ ...size, scale, seed: id });
  const isWide = shape === "wide";
  const picture = isWide ? { x: 26, y: 24, size: 1 } : { x: 34, y: 262, size: 732 / PICTURE.width };
  sheet.within(picture.x, picture.y, picture.size, () => {
    drawPicture(sheet, id);
    if (card.isPretend) stampPicture(sheet, id);
  }, PICTURE);
  const right = picture.x + PICTURE.width * picture.size;
  const foot = picture.y + PICTURE.height * picture.size;
  sheet.line([[picture.x, picture.y], [right, picture.y + 1]], "black", 5).line([[right, picture.y], [right + 1, foot]], "black", 5).line([[right, foot], [picture.x, foot + 1]], "black", 5).line([[picture.x, foot], [picture.x + 1, picture.y]], "black", 5);

  // As big as it goes, since this is the part that has to be read in a small picture.
  const column = isWide ? { x: right + 34, width: size.width - right - 62 } : { x: 40, width: size.width - 76 };
  const room = isWide ? 268 : 196;
  let letters = isWide ? 84 : 100;
  let joke = lines((text) => sheet.widthOf(text, letters), card.joke, column.width);
  while (joke.length * letters * 0.94 > room || joke.some((line) => sheet.widthOf(line, letters) > column.width)) {
    letters -= 2;
    joke = lines((text) => sheet.widthOf(text, letters), card.joke, column.width);
  }
  let y = isWide ? 26 : 34;
  for (const line of joke) sheet.write(line, column.x, (y += letters * 0.94) - letters * 0.12, letters, "red", { tilt: -0.012, press: 1 }).write(line, column.x + 1.6, y - letters * 0.12 + 1, letters, "red", { tilt: -0.012, press: 0.8, loose: 0 });

  y = isWide ? y + 14 : foot + 12;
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
    const low = isWide ? { x: column.x + 74, y: 424 } : { x: 116, y: 964 };
    sheet.line(Sheet.ring(low.x, low.y, 72, 58, 0.1).concat([[low.x - 40, low.y - 58]]), "blue", 9, 0.95, 3);
    sheet.write(String(score), low.x, low.y + 25, score > 99 ? 66 : 80, "blue", { align: "center", press: 1 });
    sheet.write(WAYS_BACK.outOf, low.x + 88, low.y + 8, 38, "blue");
    sheet.write(WAYS_BACK.cards(cards, of), low.x + 88, low.y + 46, 30, "blue");
    const sized = Math.min(isWide ? 40 : 46, ((isWide ? 40 : 46) * column.width) / sheet.widthOf(mark, isWide ? 40 : 46));
    sheet.write(mark, column.x, low.y + (isWide ? 104 : 112), sized, "green");
  }
  const canvas = sheet.canvas();
  type(canvas, card, words.address, scale, isWide ? { x: 34, top: foot + 31, width: 720, size: 21 } : { x: 40, top: 0, width: 720, size: 20 }, isWide ? { x: size.width - 30, y: 602, align: "right" } : { x: 40, y: 1196, align: "left" });
  return canvas;
}

/** The part a grown-up added on a typewriter. */
function type(canvas: HTMLCanvasElement, card: Card, address: string, scale: number, at: { x: number; top: number; width: number; size: number }, foot: { x: number; y: number; align: CanvasTextAlign }): void {
  const context = canvas.getContext("2d")!;
  context.scale(scale, scale);
  context.fillStyle = "#1c1511";
  const bold = `700 ${at.size}px ${FONTS.typed}`;
  const plain = `400 ${at.size}px ${FONTS.typed}`;
  context.font = plain;
  const text = lines((line) => context.measureText(line).width, `${WAYS_BACK.really} ${card.really}`, at.width);
  const top = foot.align === "left" ? foot.y - 36 - (text.length - 1) * at.size * 1.16 : at.top;
  for (const [i, line] of text.entries()) {
    const y = top + i * at.size * 1.16;
    const isFirst = i === 0;
    context.font = bold;
    const word = isFirst ? context.measureText(WAYS_BACK.really).width : 0;
    if (isFirst) context.fillText(WAYS_BACK.really, at.x, y);
    context.font = plain;
    context.fillText(isFirst ? line.slice(WAYS_BACK.really.length) : line, at.x + word, y);
  }
  context.font = `700 ${foot.align === "left" ? 24 : 25}px ${FONTS.typed}`;
  context.textAlign = foot.align;
  context.fillText(address, foot.x, foot.y);
}
