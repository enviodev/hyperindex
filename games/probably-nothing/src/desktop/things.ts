import type { Entrance, PaperId } from "../story/desktop-words.ts";
import { type Drawing, type Hand, INK, ring } from "./hand.ts";

function cube(hand: Hand, x: number, y: number, size: number, color: string, side: string, top: string): void {
  const deep = size * 0.24;
  hand.shape([[x + size, y], [x + size + deep, y - deep], [x + size + deep, y + size - deep], [x + size, y + size]], side, INK.ink, 3.5);
  hand.shape([[x, y], [x + deep, y - deep], [x + size + deep, y - deep], [x + size, y]], top, INK.ink, 3.5);
  hand.box(x, y, size, size, color, INK.ink, 3.5);
}
const duck: Drawing = (hand) => {
  hand.shape([[16, 52], [30, 62], [46, 56], [58, 48], [76, 52], [82, 70], [70, 86], [40, 88], [22, 78]], INK.yellow);
  hand.round(62, 34, 18, INK.yellow);
  hand.shape([[79, 30], [97, 36], [79, 43]], INK.orange, INK.ink, 3.5);
  hand.round(66, 30, 2.6, INK.ink, null);
  hand.line([[34, 66], [46, 74], [60, 68]], INK.ink, 3);
};

export const ICONS: Record<PaperId, Drawing> = {
  explorer(hand) {
    cube(hand, 14, 34, 42, INK.wood, INK.woodDark, "#f0cd92");
    hand.line([[74, 72], [92, 92]], INK.ink, 11);
    hand.line([[75, 73], [90, 90]], INK.orange, 6);
    hand.context.globalAlpha = 0.55;
    hand.round(60, 54, 23, INK.sky, null);
    hand.context.globalAlpha = 1;
    hand.line(ring(60, 54, 23), INK.cream, 7);
    hand.line([[48, 48], [53, 41], [60, 39]], "#fff", 4);
  },
  cold(hand) {
    hand.box(24, 6, 52, 86, "#d8edf5");
    hand.line([[24, 38], [76, 38]], INK.ink, 4);
    hand.line([[33, 18], [33, 29]], INK.ink, 5).line([[33, 48], [33, 64]], INK.ink, 5);
    hand.box(48, 48, 18, 20, INK.paper, INK.ink, 2.5);
    hand.round(57, 55, 3, INK.yellow, INK.ink, 2).line([[57, 58], [57, 65]], INK.ink, 2);
    hand.round(57, 47, 2.5, INK.green, null);
    for (const [x, y] of [[62, 20], [51, 27], [68, 30]] as const) hand.line([[x - 5, y], [x + 5, y]], INK.blue, 2.5).line([[x, y - 5], [x, y + 5]], INK.blue, 2.5);
    hand.line([[30, 92], [30, 97]], INK.ink, 5).line([[70, 92], [70, 97]], INK.ink, 5);
  },
  socks(hand) {
    hand.box(8, 44, 84, 46, INK.wood);
    hand.shape([[40, 6], [64, 4], [64, 34], [84, 46], [80, 58], [40, 50]], INK.teal);
    hand.line([[40, 14], [64, 12]], INK.cream, 5).line([[41, 23], [64, 21]], INK.cream, 5);
    hand.round(72, 46, 4.5, INK.pink, INK.ink, 2.5);
    hand.box(4, 52, 92, 38, "#e9bd7e");
    hand.round(50, 70, 6, INK.woodDark, INK.ink, 3.5);
  },
  solitaire(hand) {
    hand.shape([[26, 10], [78, 6], [84, 86], [30, 92]], INK.paper);
    hand.at(32, 24, 46, duck);
    hand.words("1", 34, 30, 20).words("1", 75, 84, 20);
  },
  press(hand) {
    hand.shape([[12, 66], [88, 66], [94, 90], [6, 90]], INK.teal);
    hand.shape([[24, 48], [76, 48], [76, 66], [66, 71], [34, 71], [24, 66]], "#c08d18");
    hand.round(50, 47, 26, INK.yellow, INK.ink, 4.5, 0.5);
    hand.line([[36, 43], [48, 39]], "#fff", 4);
  },
  /** A thumb with jam on it was here. */
  system(hand) {
    for (const radius of [40, 31, 22, 13]) hand.line(ring(50, 50, radius * 0.72, radius), INK.pink, 5);
  },
};

/** What stands beside the button. `day` is written on the leaf of the calendar. */
export function drawObject(hand: Hand, entrance: Entrance, day: { number: string; rest: string }): void {
  switch (entrance) {
    case "card":
      hand.shape([[16, 14], [80, 8], [86, 88], [22, 94]], INK.paper);
      hand.shape([[25, 24], [73, 19], [76, 58], [28, 62]], INK.sky, INK.ink, 3);
      hand.words("?", 52, 57, 42, INK.ink, { bold: 0.05 });
      hand.line([[33, 74], [72, 71]], INK.brown, 3.5).line([[34, 83], [60, 81]], INK.brown, 3.5);
      hand.round(48, 12, 6, INK.green, INK.ink, 3);
      return;
    case "today":
      cube(hand, 8, 34, 60, INK.wood, INK.woodDark, "#f0cd92");
      hand.line([[38, 34], [38, 94]], INK.teal, 9).line([[8, 64], [68, 64]], INK.teal, 9);
      hand.shape([[44, 26], [24, 14], [26, 30]], INK.teal, INK.ink, 3).shape([[44, 26], [64, 10], [66, 28]], INK.teal, INK.ink, 3);
      return;
    case "day":
      hand.shape([[14, 12], [86, 10], [88, 90], [12, 92]], INK.paper);
      hand.shape([[14, 12], [86, 10], [86, 28], [13, 30]], INK.teal);
      hand.words(day.number, 50, 64, 40, INK.ink, { bold: 0.03 }).words(day.rest, 50, 83, 14);
      hand.line([[34, 4], [34, 18]], INK.cream, 5).line([[66, 4], [66, 18]], INK.cream, 5);
      return;
    case "ride":
      hand.shape([[4, 34], [92, 22], [97, 66], [9, 80]], INK.yellow);
      hand.line([[68, 27], [73, 70]], INK.ink, 2.5);
      hand.at(16, 32, 40, duck, -0.13).words("1", 82, 56, 26, INK.ink, { turn: -0.13 });
      return;
  }
}

/** Red, a letter of the button. Any other colour, the wooden block that Envio reads. */
export const letterBlock = (letter: string, color: string): Drawing => (hand) => {
  const isOnButton = color === INK.red;
  hand.box(3, 5, 94, 90, isOnButton ? INK.red : "#eabf81", isOnButton ? INK.redSide : INK.ink, 5);
  if (!isOnButton) hand.line([[12, 13], [88, 12], [89, 87], [12, 88], [12, 13]], INK.woodDark, 2.5);
  const isLong = letter.length > 1;
  hand.words(letter, 50, isLong ? 72 : 80, isLong ? 60 : 82, isOnButton ? INK.cream : color, { bold: 0.055 });
};
export const wagon: Drawing = (hand) => {
  hand.shape([[4, 66], [96, 66], [88, 86], [12, 86]], INK.teal);
  hand.line([[10, 73], [90, 73]], INK.yellow, 4);
  hand.line([[96, 79], [108, 79]], INK.ink, 5);
  for (const x of [28, 72]) hand.round(x, 90, 9, INK.wood, INK.ink, 4).round(x, 90, 1.5, INK.ink, null);
};
export const engine: Drawing = (hand) => {
  hand.at(-2, 0, 62, duck);
  hand.shape([[4, 46], [52, 46], [52, 60], [96, 60], [96, 86], [4, 86]], INK.green);
  hand.line([[8, 73], [92, 73]], INK.yellow, 4);
  hand.shape([[74, 60], [71, 36], [91, 36], [88, 60]], INK.orange);
  for (const x of [26, 74]) hand.round(x, 90, 10, INK.wood, INK.ink, 4).round(x, 90, 1.5, INK.ink, null);
};
export const moon: Drawing = (hand) => {
  hand.round(50, 50, 46, "#f3dfa2", INK.ink, 3.5).round(50, 50, 35, "#ecd28a", "#b8944f", 3);
  for (const [x, y] of [[40, 40], [60, 40], [40, 60], [60, 60]] as const) hand.round(x, y, 5, "#1f3564", INK.ink, 2);
  hand.line([[40, 40], [60, 60]], INK.pink, 4).line([[60, 40], [40, 60]], INK.pink, 4);
};
/** A crayon card that somebody has found, no bigger than a stamp. */
export const smallCard = (color: string): Drawing => (hand) => {
  hand.box(18, 6, 64, 88, INK.paper, INK.ink, 6).box(29, 18, 42, 38, color, INK.ink, 3);
  hand.line([[30, 70], [70, 70]], INK.brown, 5).line([[30, 82], [56, 82]], INK.brown, 5);
};
