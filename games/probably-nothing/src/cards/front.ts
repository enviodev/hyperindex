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

/** On paper, over the lower left corner: how far whoever sends it has come. */
const TAB = { x: 30, y: 1118, padding: 26, height: 72, letters: 44 };

/** The front as a file to send or to save. Have it ready before anything is pressed: a browser that waits for a picture forgets the press. */
export async function cardFile(id: LinkId, tab: string | null = null): Promise<File> {
  const answer = await fetch(frontOf(id));
  if (!answer.ok) throw new Error(`The picture of the card "${id}" answered ${answer.status}.`);
  const picture = await answer.blob();
  return new File([tab ? await withTab(picture, tab) : picture], `probably-nothing-${id}.jpg`, { type: "image/jpeg" });
}
async function withTab(picture: Blob, text: string): Promise<Blob> {
  const canvas = Object.assign(document.createElement("canvas"), UPRIGHT);
  const context = canvas.getContext("2d")!;
  const bitmap = await createImageBitmap(picture);
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  await document.fonts.load(`400 ${TAB.letters}px "Patrick Hand"`);
  context.font = `400 ${TAB.letters}px "Patrick Hand", cursive`;
  const width = context.measureText(text).width + TAB.padding * 2;
  context.translate(TAB.x, TAB.y);
  context.rotate(-0.03);
  Object.assign(context, { shadowColor: "#0007", shadowBlur: 10, shadowOffsetY: 5, fillStyle: "#fbf4e2" });
  context.fillRect(0, 0, width, TAB.height);
  Object.assign(context, { shadowColor: "#0000", fillStyle: "#2b63b8" });
  context.fillText(text, TAB.padding, TAB.height * 0.7);
  return new Promise((done, failed) => canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error("The card can't be made into a file."))), "image/jpeg", 0.88));
}
