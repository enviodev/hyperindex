import type { Entrance } from "../story/desktop-words.ts";
import { type Drawing, type Hand, INK } from "./hand.ts";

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
export const loudspeaker = (isSilent: boolean): Drawing => (hand) => {
  hand.shape([[6, 36], [24, 36], [48, 14], [48, 86], [24, 64], [6, 64]], INK.ink);
  if (isSilent) hand.line([[62, 34], [94, 66]], INK.red, 11).line([[94, 34], [62, 66]], INK.red, 11);
  else for (const [far, half] of [[62, 14], [78, 27]] as const) hand.line([[far, 50 - half], [far + half * 0.45, 50], [far, 50 + half]], INK.ink, 9);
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
