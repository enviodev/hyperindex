import { ON_A_CARD } from "../story/card-words.ts";
import type { LinkId } from "./words.ts";

// The front of a card, for whatever shows, hangs up or sends one. All of it was painted beforehand by `scripts/draw-cards.ts`.

/** The picture of a link, as chats want it. */
export const WIDE = { width: 1200, height: 630 };
/** The front of the card. */
export const UPRIGHT = { width: 1080, height: 1350 };
/** The same, for a clip on a string. */
export const SMALL = { width: 270, height: 338 };

/** Under the address of the page, whichever page of the game that is. */
export const wideOf = (id: LinkId): string => `cards/${id}.jpg`;
export const frontOf = (id: LinkId): string => `cards/${id}-card.jpg`;
/** White where the front shines, and nothing elsewhere: a mask for a light that moves over it. */
export const shineOf = (id: LinkId): string => `cards/${id}-shine.webp`;
export const smallOf = (id: LinkId): string => `cards/${id}-small.webp`;

/** On paper, beside the address, where no card has anything: how far whoever sends it has come. The same place as in `card.css`. */
const TAB = { x: 852, y: 1222, width: 192, height: 112, number: 62, letters: 34 };

/** The front as a file to send or to save. Have it ready before anything is pressed: a browser that waits for a picture forgets the press. */
export async function cardFile(id: LinkId, score: number | null = null): Promise<File> {
  const answer = await fetch(frontOf(id));
  if (!answer.ok) throw new Error(`The picture of the card "${id}" answered ${answer.status}.`);
  const picture = await answer.blob();
  return new File([score === null ? picture : await withScore(picture, score)], `probably-nothing-${id}.jpg`, { type: "image/jpeg" });
}
async function withScore(picture: Blob, score: number): Promise<Blob> {
  const canvas = Object.assign(document.createElement("canvas"), UPRIGHT);
  const context = canvas.getContext("2d")!;
  const bitmap = await createImageBitmap(picture);
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  await document.fonts.load(`400 ${TAB.letters}px "Patrick Hand"`);
  context.translate(TAB.x, TAB.y);
  context.rotate(0.04);
  Object.assign(context, { shadowColor: "#0007", shadowBlur: 10, shadowOffsetY: 5, fillStyle: "#fbf4e2" });
  context.fillRect(0, 0, TAB.width, TAB.height);
  Object.assign(context, { shadowColor: "#0000", fillStyle: "#2b63b8", textAlign: "center" });
  const [number, outOf] = ON_A_CARD.outOf(score);
  for (const [text, size, y] of [[number, TAB.number, 0.5], [outOf, TAB.letters, 0.86]] as const) {
    context.font = `400 ${size}px "Patrick Hand", cursive`;
    context.fillText(text, TAB.width / 2, TAB.height * y);
  }
  return new Promise((done, failed) => canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error("The card can't be made into a file."))), "image/jpeg", 0.88));
}
