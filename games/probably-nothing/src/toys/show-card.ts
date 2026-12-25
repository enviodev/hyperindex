import { CARD_SIZES, cardLettering, type CardShape } from "../collapse/draw-card.ts";
import { PICTURE } from "../collapse/drawings.ts";
import { Sheet } from "../collapse/wax.ts";
import { FONTS } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { wrap } from "../world/screen.ts";
import { drawToy } from "./drawings.ts";
import type { Toy } from "./toys.ts";

export interface ShownCard {
  picture: HTMLCanvasElement;
  /** Everything on it, in the order somebody would read it out. */
  says: string;
}
const NOBODY_ASKED = "A child drew this in a game by Envio. Nobody in it asked us to or paid us to.";
const INK = "#120c08";
/** Baselines and sizes. The story gets the room between the title and `storyEnds`, the typing the width of the card. */
const LAYOUT = {
  wide: { column: { x: 740, width: 432 }, title: { top: 26, size: 84, most: 2 }, picture: { x: 26, width: PICTURE.width }, storyEnds: 448, story: 42, typed: { top: 568, size: 23, line: 25 }, small: { top: 482, size: 17, line: 20 }, address: { y: 534, size: 23 } },
  tall: { column: { x: 40, width: 724 }, title: { top: 16, size: 96, most: 1 }, picture: { x: 40, width: 720 }, storyEnds: 916, story: 50, typed: { top: 956, size: 28, line: 31 }, small: { top: 1134, size: 21, line: 24 }, address: { y: 1196, size: 30 } },
} as const satisfies Record<CardShape, object>;
const LINE = 0.94;

/** The one place that knows how a toy's card is shown: whoever holds a toy calls this and nothing else. `address` is written at its foot. */
export async function showThisCard({ id, card }: Toy, shape: CardShape, address: string): Promise<ShownCard> {
  await cardLettering();
  const { column, title, picture, story, storyEnds, typed, small, address: foot } = LAYOUT[shape];
  const sheet = new Sheet({ ...CARD_SIZES[shape], seed: id });
  const ruler = document.createElement("canvas").getContext("2d")!;
  /** As big as it goes, up to `size`, in no more than `room`. */
  const fit = (text: string, size: number, room: (size: number) => number) => {
    for (let now = size; ; now -= 2) {
      // Letters are put down one by one, without kerning, and that is a little wider.
      ruler.font = `400 ${now * 1.03}px ${FONTS.hand}`;
      const lines = wrap(ruler, text, column.width);
      if (now <= 24 || (lines.length * now * LINE <= room(now) && lines.every((line) => ruler.measureText(line).width <= column.width))) return { lines, size: now };
    }
  };
  let y: number = title.top;
  const head = fit(card.title, title.size, (size) => title.most * size * LINE);
  for (const line of head.lines) {
    y += head.size * LINE;
    // Gone over twice, as whoever is proud of a title does.
    for (const nudge of [0, 1.6]) sheet.write(line, column.x + nudge, y - head.size * 0.12 + nudge, head.size, "red", { tilt: -0.012, press: 1 - nudge / 8, loose: nudge ? 0 : 1 });
  }
  const at = { x: picture.x, y: shape === "wide" ? 24 : y + 20, size: picture.width / PICTURE.width };
  sheet.within(at.x, at.y, at.size, () => drawToy(sheet, id), PICTURE);
  y = shape === "wide" ? y + 16 : at.y + PICTURE.height * at.size + 12;
  const { lines, size } = fit(card.story, story, () => storyEnds - y);
  for (const line of lines) sheet.write(line, column.x, (y += size * LINE), size, "black");

  const canvas = sheet.canvas();
  const context = canvas.getContext("2d")!;
  context.fillStyle = INK;
  const type = (text: string, x: number, width: number, { top, size, line }: { top: number; size: number; line: number }, weight = 700) => {
    context.font = `${weight} ${size}px ${FONTS.typed}`;
    for (const [i, words] of wrap(context, text, width).entries()) context.fillText(words, x, top + i * line);
  };
  type(`${WAYS_BACK.really} ${card.really}`, shape === "wide" ? 34 : column.x, CARD_SIZES[shape].width - 68, typed);
  type(NOBODY_ASKED, column.x, column.width, small, 400);
  const share = Math.min(1, column.width / (address.length * foot.size * 0.601));
  type(address, column.x, Infinity, { top: foot.y, size: foot.size * share, line: 0 });
  return { picture: canvas, says: [card.drawing, card.title, card.story, `${WAYS_BACK.really} ${card.really}`, NOBODY_ASKED].join(" ") };
}
