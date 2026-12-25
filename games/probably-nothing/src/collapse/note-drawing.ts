import { FONTS } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { type CardId, CARDS } from "./cards.ts";
import { drawToy } from "../toys/drawings.ts";
import { drawFoundForFriend } from "../toys/shared-picture.ts";
import { drawPicture, isFramed, PICTURE, stampPicture } from "./drawings.ts";
import { type Icon, iconAt, type Lettering, LINE, MARGIN, type NoteLayout, peepsOut, type WayPlace } from "./note-layout.ts";
import type { Marked } from "./score.ts";
import { drawShared, SHARED } from "./shared-picture.ts";
import { isEnding, type NoteId, toldOn } from "./told.ts";
import { type Canvas, type Color, contextOf, Sheet, WAX } from "./wax.ts";

// All of it is wax, worked out a dot at a time, and takes the better part of a second. So a worker does it where there can be one.

export interface NoteJob {
  card: NoteId;
  layout: NoteLayout;
  /** In a pixel of the window. */
  dots: number;
  found: readonly CardId[];
  /** Hung up for the first time. */
  isNew: boolean;
}
export interface NotePictures {
  page: Canvas | ImageBitmap;
  words: Canvas | ImageBitmap;
  ways: readonly (Canvas | ImageBitmap)[];
}
export interface SharedJob {
  card: NoteId;
  address: string;
  score: Marked | null;
}

/** The first of the ways is the biggest, and the others are paler. Under the words there is less wax than there could be, so that they can be read. */
const TICKETS: readonly { color: Color; press: number; edge: Color; line: number }[] = [{ color: "yellow", press: 0.36, edge: "black", line: 4 }, { color: "sky", press: 0.22, edge: "black", line: 3 }, { color: "white", press: 0, edge: "pencil", line: 3 }];

/** Gone over twice, because the child is proud of it. */
function write(sheet: Sheet, { lines, letters, y }: Lettering, line: number, color: Color): void {
  for (const [i, text] of lines.entries()) for (const press of [1, 0.85]) sheet.write(text, MARGIN + (1 - press) * 6, y + letters * 0.84 + i * letters * line, letters, color, { tilt: -0.006, press, loose: press === 1 ? 1 : 0 });
}

function drawPage({ card, layout: { page, drawing, title }, dots }: NoteJob): Canvas {
  const sheet = new Sheet({ ...page, scale: dots, seed: card });
  sheet.within(drawing.x, drawing.y, drawing.width / PICTURE.width, () => {
    if (!isEnding(card)) return drawToy(sheet, card);
    drawPicture(sheet, card);
    if (toldOn(card).isPretend) stampPicture(sheet, card);
    if (isFramed(card)) for (const side of [[[2, 2], [678, 3]], [[678, 2], [677, 508]], [[678, 508], [2, 507]], [[2, 508], [3, 2]]] as const) sheet.line(side, "black", 5);
  }, PICTURE);
  write(sheet, title, LINE.title, "red");
  return sheet.picture();
}

/** What is beside the drawing or under it, except what is typed and what can be pressed: those are in the page itself. */
function drawWords({ card, layout: { words, punchline, strings, places }, dots, found, isNew }: NoteJob): Canvas {
  const sheet = new Sheet({ ...words, scale: dots, seed: `${card} words` });
  write(sheet, punchline, isEnding(card) ? LINE.punchline : LINE.story, "black");
  for (const { y } of strings) sheet.line(Array.from({ length: 11 }, (_, i) => [6 + (i * (words.width - 12)) / 10, y + Math.sin((i / 10) * Math.PI) * 4]), "pencil", 2.2, 0.9, 0.8);
  const peeps = peepsOut(found);
  for (const [i, { x, y, width, height }] of places.entries()) {
    const { id } = CARDS[i]!;
    if (found.includes(id)) continue;
    const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]] as const;
    for (const [side, from] of corners.entries()) {
      const to = corners[(side + 1) % 4]!;
      for (let k = 0; k < 4; k++) sheet.line([0.05, 0.6].map((share) => [from[0] + ((to[0] - from[0]) * (k + share)) / 4, from[1] + ((to[1] - from[1]) * (k + share)) / 4] as const), "pencil", 1.8, 0.95, 0.2);
    }
  }
  const canvas = sheet.picture();
  const context = contextOf(canvas);
  context.scale(dots, dots);
  for (const [i, { x, y, width, height }] of places.entries()) {
    const { id } = CARDS[i]!;
    const isPeeping = peeps?.place === id;
    if (!found.includes(id) && !isPeeping) continue;
    const isFresh = isNew && id === card;
    context.save();
    context.translate(x + width / 2, y + height / 2);
    context.rotate(isFresh ? -0.09 : Math.sin(i * 3) * 0.05);
    if (isFresh) context.scale(1.16, 1.16);
    Object.assign(context, { shadowColor: "#0006", shadowBlur: 3 * dots, shadowOffsetY: dots, fillStyle: isPeeping ? "#efe2c2" : "#fbf4e2" });
    const high = isPeeping ? height * 0.46 : height;
    context.fillRect(-width / 2, -height / 2, width, high);
    context.shadowColor = "#0000";
    if (!(isPeeping && peeps.isBlank)) {
      const small = new Sheet({ ...PICTURE, scale: Math.min(0.5, (width * dots * 1.25) / PICTURE.width), seed: id });
      drawPicture(small, id);
      const picture = small.picture();
      const [across, down] = [picture.width, picture.height];
      if (isPeeping) context.drawImage(picture, across * 0.3, down * 0.12, across * 0.62, down * 0.2, -width / 2 + 2, -height / 2 + 2, width - 4, high - 5);
      else context.drawImage(picture, -width / 2 + 1.5, -height / 2 + 1.5, width - 3, height - 3);
    }
    context.restore();
  }
  return canvas;
}

function drawWay({ width, height, icon }: WayPlace, index: number, dots: number, seed: string): Canvas {
  const sheet = new Sheet({ width, height, scale: dots, seed: `${seed} way ${index}` });
  const { color, press, edge, line } = TICKETS[index]!;
  const corners = [[4, 5], [width - 5, 4], [width - 4, height - 5], [5, height - 4]] as const;
  if (press) sheet.fill(corners, color, { press, gap: 6, width: 9 });
  sheet.sides(corners, color, { edge, width: line, press: 0 });
  if (icon) ICONS[icon](sheet, height);
  return sheet.picture();
}
const ICONS: Record<Icon, (sheet: Sheet, height: number) => void> = {
  /** Back round the bend. */
  back: (sheet, height) => {
    const { from, width } = iconAt("back", height);
    const at = (dx: number, dy: number) => [from + dx * width, height / 2 + dy * height] as const;
    sheet.line([at(0.66, 0.24), at(1, 0.02), at(0.7, -0.2), at(0.06, -0.15)], "red", height * 0.09, 0.95, 1).line([at(0.28, -0.33), at(0, -0.15), at(0.3, 0.06)], "red", height * 0.09, 0.95, 0.6);
  },
  /** Folded out of the very same paper, to be thrown to somebody. */
  dart: (sheet, height) => {
    const { from, width } = iconAt("dart", height);
    const at = (dx: number, dy: number) => [from + dx * width, height / 2 + dy * height] as const;
    sheet.sides([at(0, 0.02), at(1, -0.3), at(0.48, 0.3)], "white", { edge: "black", width: 2.6, press: 1 }).line([at(1, -0.3), at(0.27, 0.14)], "black", 2.4, 0.95, 0.5);
  },
};

export const drawNote = (job: NoteJob): NotePictures => ({ page: drawPage(job), words: drawWords(job), ways: job.layout.ways.map((place, i) => drawWay(place, i, job.dots, job.card)) });

/** The picture for a friend. On theirs is a small score, which the picture of a link hasn't got. */
export function drawForFriend({ card, address, score }: SharedJob): Canvas {
  if (!isEnding(card)) return drawFoundForFriend(card, address);
  const canvas = drawShared(card, { address });
  if (!score) return canvas;
  const context = contextOf(canvas);
  context.font = `400 34px ${FONTS.hand}`;
  const text = WAYS_BACK.score(score.score);
  const wide = context.measureText(text).width;
  context.fillStyle = "#fbf4e2";
  context.fillRect(0, SHARED.height - 44, wide + 34, 44);
  context.fillStyle = WAX.blue;
  context.fillText(text, 18, SHARED.height - 13);
  return canvas;
}
