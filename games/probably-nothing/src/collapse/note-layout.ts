import { type CardId, CARDS } from "./cards.ts";
import { PICTURE } from "./drawings.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import type { Marked } from "./score.ts";
import type { NoteId, Told } from "./told.ts";

/**
 * Where the paper is folded, as heights in the drawing: from the part that is outside to the last one opened.
 * What is outside is half a drawing. What is inside is why it is funny. Going down, the rest of the drawing is above.
 */
const FOLDS: Record<CardId, readonly number[]> = {
  tin: [0, 374, 510],
  rubber: [510, 378, 215, 0],
  cats: [510, 358, 243, 122, 0],
  yams: [0, 214, 360, 510],
  twins: [0, 160, 330, 510],
  doorman: [0, 165, 340, 510],
  robot: [510, 335, 168, 0],
  words: [0, 250, 380, 510],
  snooze: [510, 290, 145, 0],
  // Two feet, right under the railway. Then whose they are.
  "stayed-up": [0, 206, 300, 510],
};
/** What was found lay about in the open, so nothing of its drawing is hidden: the paper is folded once, over the words. */
const ONE_FOLD: readonly number[] = [0, 510];
export const foldsOf = (id: NoteId): readonly number[] => FOLDS[id as CardId] ?? ONE_FOLD;
export const opensUp = (id: NoteId): boolean => foldsOf(id)[0]! > foldsOf(id)[1]!;

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  x: number;
  y: number;
}
/** Lines of the child's, all as big as each other. `y` is the top of the first. */
export interface Lettering {
  lines: readonly string[];
  letters: number;
  y: number;
}
export type Icon = "back" | "dart";
export interface WayPlace extends Box {
  letters: number;
  /** Null where there is only room for words. */
  icon: Icon | null;
}
/** Everything is in the pixels of the window. The drawing and the title are in the page, the rest in `words`. */
export interface NoteLayout {
  paper: Box;
  isWide: boolean;
  page: Box;
  drawing: { x: number; y: number; width: number };
  title: Lettering;
  /** Heights in the page: the edge of the paper, every fold, and the other edge, in the order that they are opened. */
  cuts: readonly number[];
  words: Box;
  punchline: Lettering;
  really: Box & { letters: number };
  /** Where the part with everything else in it is folded, in `words`. 0 where all of it is opened at once. */
  cut: number;
  strings: readonly { y: number }[];
  places: readonly Box[];
  score: Lettering | null;
  /** Typed small: who made it. */
  small: (Box & { letters: number }) | null;
  ways: readonly WayPlace[];
}
/** How wide the child's letters are, for letters one pixel high. */
export type WidthOf = (text: string) => number;

export const LINE = { title: 0.92, /** Several lines of a story. */ story: 0.98, small: 1.2, /** An apostrophe of the child's stands higher than its line. */ punchline: 1.1, really: 1.16, score: 1.15 };
export const MARGIN = 14;
/** One typed letter, for letters one pixel high. */
const TYPED = 0.601;
/** What the crayon may put on top of what was measured. */
const LOOSE = 1.03;
/** Of a label by itself: smaller than this beside an icon, and the icon isn't worth it. */
const LEAST_BESIDE_ICON = 0.75;
/** A label is in line with the middle of its button, and its icon is this far from the edge, both in heights of the button. */
const ICON = { back: { from: 0.32, wide: 0.86 }, dart: { from: 0.2, wide: 0.66 } };
export const iconAt = (icon: Icon, height: number): { from: number; width: number } => ({ from: ICON[icon].from * height, width: ICON[icon].wide * height });

/** Every way to put a text on one line or two, those with the most even lines first. */
export function brokenUp(text: string, widthOf: WidthOf): string[][] {
  const words = text.split(" ");
  const onTwo = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
  const widest = (lines: string[]) => Math.max(...lines.map(widthOf));
  return [[text], ...onTwo.sort((a, b) => widest(a) - widest(b))];
}
/** The way that can be written biggest in that much room. The first of them wins, if it comes to the same. */
export function biggest(ways: readonly (readonly string[])[], { width, height, most, line, widthOf }: { width: number; height: number; most: number; line: number; widthOf: WidthOf }): { lines: readonly string[]; letters: number } {
  let best = { lines: ways[0]!, letters: 0 };
  for (const lines of ways) {
    const letters = Math.min(most, height / (lines.length * line + 0.16), ...lines.map((text) => width / (widthOf(text) * LOOSE)));
    if (letters > best.letters * 1.04) best = { lines, letters };
  }
  return best;
}
const sentences = (text: string): string[] => text.match(/[^.]+\.?/g)!.map((line) => line.trim());
function linesTyped(text: string, letters: number, width: number): number {
  const room = Math.floor(width / (letters * TYPED));
  let [count, along] = [1, 0];
  for (const word of text.split(" ")) {
    if (along > 0 && along + 1 + word.length > room) [count, along] = [count + 1, word.length];
    else along += (along > 0 ? 1 : 0) + word.length;
  }
  return count;
}
export const reallyOf = (card: Told): string => `${WAYS_BACK.really} ${card.really}`;
export const scoreLine = ({ score }: Marked): string => (score < 100 ? WAYS_BACK.soFar(score) : WAYS_BACK.score(score));

function wrapped(text: string, most: number, widthOf: WidthOf): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && widthOf(longer) <= most) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

interface Sizes {
  really: number;
  punchline: number;
  score: number;
  rows: { first: number; more: number; gap: number };
  strings: 1 | 2;
}
interface Asked {
  card: Told;
  score: Marked | null;
  ways: readonly { text: string; icon: Icon | null }[];
  window: Size;
  widthOf: WidthOf;
}

function measured({ card, score, widthOf }: Asked, sizes: Sizes, width: number) {
  const inner = width - MARGIN * 2;
  const isFound = card.smallPrint !== undefined;
  const told = sentences(card.rest);
  const punchline = isFound ? { lines: wrapped(card.rest, inner / (sizes.punchline * LOOSE), widthOf), letters: sizes.punchline } : biggest(told.length > 1 ? [told] : brokenUp(card.rest, widthOf), { width: inner, height: Infinity, most: sizes.punchline, line: LINE.punchline, widthOf });
  const line = isFound ? LINE.story : LINE.punchline;
  const small = sizes.really * 0.8;
  const cell = (inner * sizes.strings) / CARDS.length;
  const string = cell * 0.8 + 7;
  const [first, mark] = score ? [scoreLine(score), score.mark] : ["", ""];
  const onOne = Math.min(sizes.score, inner / (widthOf(`${first} ${mark}`) * LOOSE));
  const marked = !score ? null : onOne >= Math.min(17, sizes.score) ? { lines: [`${first} ${mark}`], letters: onOne } : { lines: [first, mark], letters: Math.min(sizes.score, ...[first, mark].map((line) => inner / (widthOf(line) * LOOSE))) };
  const heights = {
    punchline: punchline.lines.length * punchline.letters * line + punchline.letters * 0.1,
    really: linesTyped(reallyOf(card), sizes.really, inner) * sizes.really * LINE.really,
    places: isFound ? 0 : string * sizes.strings,
    small: isFound ? linesTyped(card.smallPrint!, small, inner) * small * LINE.small : 0,
    score: marked ? marked.lines.length * marked.letters * LINE.score : 0,
    ways: sizes.rows.first + sizes.rows.gap + sizes.rows.more + 9,
  };
  return { inner, isFound, small, punchline, cell, string, marked, heights, least: Object.values(heights).reduce((sum, height) => sum + height, 0) + sizes.rows.gap * 4 };
}
type Measured = ReturnType<typeof measured>;

/** A row of its own for the first way, and the others side by side under it. */
function waysAt({ ways, widthOf }: Asked, { rows }: Sizes, inner: number, bottom: number): WayPlace[] {
  const [, second, third] = ways;
  const y = bottom - 9 - rows.more;
  const left = Math.round((inner - rows.gap) * 0.57);
  const boxes: Box[] = [{ x: MARGIN, y: y - rows.gap - rows.first, width: inner, height: rows.first }];
  if (second) boxes.push({ x: MARGIN, y, width: third ? left : inner, height: rows.more });
  if (third) boxes.push({ x: MARGIN + left + rows.gap, y, width: inner - left - rows.gap, height: rows.more });
  return boxes.map((box, i) => {
    const { text, icon } = ways[i]!;
    const kept = icon && labelSize([text], box, icon, widthOf) >= LEAST_BESIDE_ICON * labelSize([text], box, null, widthOf) ? icon : null;
    return { ...box, letters: labelSize([text], box, kept, widthOf), icon: kept };
  });
}
/** How big a label is written: clear of the icon beside it, and of the edges. */
export function labelSize(lines: readonly string[], { width, height }: Size, icon: Icon | null, widthOf: WidthOf): number {
  return Math.min((height * 0.8) / (lines.length * 1.05), height * 0.52, ...lines.map((line) => (width - labelFrom(icon, height) - height * 0.2) / (widthOf(line) * LOOSE)));
}
/** How far from the left edge there is room for it. */
export function labelFrom(icon: Icon | null, height: number): number {
  if (!icon) return height * 0.14;
  const { from, width } = iconAt(icon, height);
  return from + width + height * 0.14;
}

function put(asked: Asked, sizes: Sizes, words: Box, all: Measured): Pick<NoteLayout, "words" | "punchline" | "really" | "cut" | "strings" | "places" | "score" | "small" | "ways"> {
  const { inner, isFound, small, cell, string, heights } = all;
  const gap = sizes.rows.gap + Math.max(0, words.height - all.least) / 5;
  const y = { punchline: gap * 0.6, really: 0, places: 0, score: 0 };
  y.really = y.punchline + heights.punchline + gap;
  y.places = y.really + heights.really + gap * 0.9;
  y.score = y.places + heights.places + gap * 0.5;
  const each = CARDS.length / sizes.strings;
  return {
    words,
    punchline: { ...all.punchline, y: y.punchline },
    really: { x: MARGIN, y: y.really, width: inner, height: heights.really, letters: sizes.really },
    cut: isFound ? 0 : Math.round(y.really - gap / 2),
    strings: isFound ? [] : Array.from({ length: sizes.strings }, (_, down) => ({ y: y.places + down * string })),
    places: isFound ? [] : CARDS.map((_, i) => {
      const [along, down] = [i % each, Math.floor(i / each)];
      return { x: MARGIN + (along + 0.06) * cell, y: y.places + down * string + 6 + Math.sin((along / (each - 1)) * Math.PI) * 3, width: cell * 0.88, height: cell * 0.68 };
    }),
    score: all.marked && { ...all.marked, y: y.score },
    small: isFound ? { x: MARGIN, y: y.really + heights.really + gap * 0.7, width: inner, height: heights.small, letters: small } : null,
    ways: waysAt(asked, sizes, inner, words.height),
  };
}

/** The title and the drawing. The title is on the side that the paper is held by. */
function page({ card, widthOf }: Asked, box: Box, width: number, title: { most: number; height: number }): Pick<NoteLayout, "page" | "drawing" | "title" | "cuts"> {
  const isUp = opensUp(card.id);
  const height = (width * PICTURE.height) / PICTURE.width;
  const drawing = { x: (box.width - width) / 2, y: isUp ? 6 : box.height - 6 - height, width };
  // An apostrophe would be over the edge of the paper, were it not for the room below.
  const written = biggest(brokenUp(card.joke, widthOf), { width: box.width - MARGIN * 2, height: title.height, most: title.most, line: LINE.title, widthOf });
  const taken = (written.lines.length * LINE.title + 0.16) * written.letters;
  const cuts = foldsOf(card.id).map((at, i, { length }) => (i === 0 ? (isUp ? box.height : 0) : i === length - 1 ? (isUp ? 0 : box.height) : Math.round(drawing.y + (at * width) / PICTURE.width)));
  return { page: box, drawing, title: { ...written, y: (isUp ? drawing.y + height : 0.08 * written.letters) + Math.max(0, title.height - taken) / 2 }, cuts };
}

function wide(asked: Asked): NoteLayout {
  const { width: W, height: H } = asked.window;
  const isLow = H < 500;
  const width = Math.floor(isLow ? Math.min(W - 24, (H - 14) * 2.2) : Math.min(W * 0.93, H * 0.93 * 1.776, 1500));
  const pageWidth = Math.floor(width * (isLow ? 0.515 : 0.6195));
  const grown = isLow ? 1 : width / 1190;
  const rows = isLow ? { first: 54, more: 44, gap: 6 } : { first: Math.max(56, Math.round(78 * grown)), more: Math.max(46, Math.round(60 * grown)), gap: 14 * grown };
  const highest = H * 0.93;
  let height = isLow ? H - 14 : Math.min(highest, width / 1.776);
  let best: { sizes: Sizes; all: Measured } | null = null;
  // First smaller letters in the punchline, then in the typing, and then a longer sheet, where the window has room for one.
  for (; ; height = Math.min(highest, height + 20)) {
    for (const really of isLow ? [16, 15, 14, 13] : [Math.max(16, Math.round(21 * grown)), 16]) {
      for (let punchline = isLow ? 40 : 58 * grown; punchline > 24; punchline -= 2) {
        const sizes: Sizes = { really, punchline, score: isLow ? 21 : Math.max(18, 28 * grown), rows, strings: isLow ? 1 : 2 };
        const all = measured(asked, sizes, width - pageWidth);
        best = { sizes, all };
        if (all.least <= height) break;
      }
      if (best!.all.least <= height) break;
    }
    if (best!.all.least <= height || height >= highest) break;
  }
  height = Math.floor(height);
  const least = isLow ? 30 : 56 * grown;
  for (let drawing = pageWidth - 12; ; drawing -= 4) {
    const title = { most: isLow ? 64 : 104 * grown, height: height - 12 - (drawing * PICTURE.height) / PICTURE.width };
    const made = page(asked, { x: 0, y: 0, width: pageWidth, height }, drawing, title);
    if (made.title.letters < least && drawing > pageWidth * 0.75) continue;
    return { paper: centred(asked.window, { width, height }, 0.5), isWide: true, ...made, ...put(asked, best!.sizes, { x: pageWidth, y: 0, width: width - pageWidth, height }, best!.all) };
  }
}

function tall(asked: Asked): NoteLayout {
  const { width: W, height: H } = asked.window;
  const isSmall = W < 370 || H < 700;
  const width = Math.min(W - (isSmall ? 16 : 14), 640);
  const height = Math.min(H - (isSmall ? 12 : 14), Math.round(width * 2.25));
  const rows = isSmall ? { first: 54, more: 44, gap: 6 } : { first: 64, more: 52, gap: 9 };
  const full = width - 12;
  let best: { sizes: Sizes; all: Measured; drawing: number; title: { most: number; height: number } } | null = null;
  // Smaller letters before a smaller drawing, down to where letters stop being easy to read.
  for (const really of isSmall ? [15] : [16, 15]) {
    for (let punchline = isSmall ? 34 : 42; punchline > 24; punchline -= 2) {
      const sizes: Sizes = { really, punchline, score: 21, rows, strings: isSmall ? 1 : 2 };
      const all = measured(asked, sizes, width);
      const title = { most: Math.min(80, H * 0.085), height: H * 0.12 };
      const written = biggest(brokenUp(asked.card.joke, asked.widthOf), { ...title, width: width - MARGIN * 2, line: LINE.title, widthOf: asked.widthOf });
      title.height = (written.lines.length * LINE.title + 0.16) * written.letters + 4;
      const drawing = Math.min(full, ((height - all.least - title.height - 12) * PICTURE.width) / PICTURE.height);
      best = { sizes, all, drawing, title };
      if (drawing >= full * 0.94) break;
    }
    if (best!.drawing >= full * 0.94) break;
  }
  const { sizes, all, title } = best!;
  const drawing = Math.max(best!.drawing, 160);
  const pageHeight = Math.floor(12 + title.height + (drawing * PICTURE.height) / PICTURE.width);
  return { paper: centred(asked.window, { width, height }, 0.5), isWide: false, ...page(asked, { x: 0, y: 0, width, height: pageHeight }, drawing, title), ...put(asked, sizes, { x: 0, y: pageHeight, width, height: height - pageHeight }, all) };
}
const centred = (window: Size, { width, height }: Size, down: number): Box => ({ x: Math.round((window.width - width) / 2), y: Math.round((window.height - height) * down), width, height });

/** One sheet that always takes up the window, whatever its shape: words beside the drawing, or under it. */
export const noteLayout = (asked: Asked): NoteLayout => (asked.window.width > asked.window.height * 1.05 ? wide(asked) : tall(asked));

/** These would give the story away. */
const NEVER_PEEPS: readonly CardId[] = ["robot", "words", "snooze", "stayed-up"];
/** Of one that hasn't been found, a corner sticks out of its place. Nobody says how to get it. */
export function peepsOut(found: readonly CardId[]): { place: CardId; isBlank: boolean } | null {
  const missing = CARDS.map(({ id }) => id).filter((id) => !found.includes(id));
  const shown = missing.find((id) => !NEVER_PEEPS.includes(id));
  return shown ? { place: shown, isBlank: false } : missing[0] ? { place: missing[0], isBlank: true } : null;
}
