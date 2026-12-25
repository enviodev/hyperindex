import { PICTURE } from "../collapse/drawings.ts";
import { biggest, brokenUp, LINE, type WidthOf } from "../collapse/note-layout.ts";
import { SHARED, signAddress } from "../collapse/shared-picture.ts";
import { type Canvas, Sheet } from "../collapse/wax.ts";
import { drawToy } from "./drawings.ts";
import { FOUND, type PlaythingId } from "./masks.ts";

/** Some chats cut a square out of the middle: the name is in it, and so is what it is the name of. */
const MIDDLE = 604;

const foundOf = (id: PlaythingId) => FOUND.find((plaything) => plaything.id === id)!;

export function sharedFoundLayout(id: PlaythingId, widthOf: WidthOf): { title: { lines: readonly string[]; letters: number }; drawing: { x: number; y: number; size: number } } {
  const title = biggest(brokenUp(foundOf(id).card.title, widthOf), { width: MIDDLE - 10, height: 118, most: 100, line: LINE.title, widthOf });
  const y = 14 + title.lines.length * title.letters * LINE.title + title.letters * 0.16;
  const size = (SHARED.height - y) / PICTURE.height;
  return { title, drawing: { x: (SHARED.width - PICTURE.width * size) / 2, y, size } };
}

/** Its name, and one drawing from edge to edge. `address` is in a corner that may be cut off: the link says it as well. */
export function drawFoundForFriend(id: PlaythingId, address: string | null): Canvas {
  const sheet = new Sheet({ ...SHARED, seed: id });
  const { title, drawing: { x, y, size } } = sharedFoundLayout(id, (text) => sheet.widthOf(text, 100) / 100);
  sheet.within(x, y, size, () => drawToy(sheet, id, { left: -x / size, right: (SHARED.width - x) / size }));
  let line = 14;
  for (const text of title.lines) {
    for (const press of [1, 0.85]) sheet.write(text, SHARED.width / 2 + (1 - press) * 6, line + title.letters * 0.84, title.letters, "red", { align: "center", tilt: -0.006, press, loose: press === 1 ? 1 : 0 });
    line += title.letters * LINE.title;
  }
  const canvas = sheet.picture();
  if (address) signAddress(canvas, address);
  return canvas;
}
