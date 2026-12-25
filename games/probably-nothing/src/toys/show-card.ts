import { CARD_SIZES, cardLettering, type CardShape } from "../collapse/draw-card.ts";
import { PICTURE } from "../collapse/drawings.ts";
import { type Color, Sheet } from "../collapse/wax.ts";
import { FONTS } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { wrap } from "../world/screen.ts";
import { drawToy } from "./drawings.ts";
import type { PlaythingId } from "./masks.ts";
import type { Official } from "./official.ts";
import type { Nod, Plaything } from "./plaything.ts";

export interface ShownCard {
  picture: HTMLCanvasElement;
  /** Everything on it, in the order somebody would read it out. */
  says: string;
  /** Goes beside the picture, small and away from the buttons, so that nobody presses it by mistake. Null where there is nobody to visit. */
  whoIsThisAbout: HTMLAnchorElement | null;
}
const whoMadeIt = (nod: Nod): string => `Made by us at Envio${nod.kind === "company" ? `, not by ${nod.official.name}` : ""}. Nobody asked or paid us to.`;
/** In a tab of its own, since this one would lose the ride. It says where it leads before anybody presses it. */
function linkTo({ website }: Official): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = website;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = `Who is this about? ${new URL(website).hostname.replace(/^www\./, "")} (opens in new tab)`;
  return link;
}
const INK = "#120c08";
/** Baselines and sizes. The story gets the room between the title and `storyEnds`, the typing the width of the card. */
const LAYOUT = {
  wide: { column: { x: 740, width: 432 }, title: { top: 26, size: 84, most: 2 }, picture: { x: 26, width: PICTURE.width }, storyEnds: 448, story: 42, typed: { top: 568, size: 23, line: 25 }, small: { top: 482, size: 17, line: 20 }, address: { y: 534, size: 23 } },
  tall: { column: { x: 40, width: 724 }, title: { top: 26, size: 96, most: 1 }, picture: { x: 40, width: 720 }, storyEnds: 900, story: 50, typed: { top: 964, size: 28, line: 31 }, small: { top: 1134, size: 21, line: 24 }, address: { y: 1196, size: 30 } },
} as const satisfies Record<CardShape, object>;
const LINE = 0.94;

/** The one place that knows how the card of a toy or a mask is shown: whoever holds one calls this and nothing else. `address` is written at its foot. */
export const showThisCard = (plaything: Plaything<PlaythingId>, shape: CardShape, address: string): Promise<ShownCard> => showCardOf(plaything, { shape, address, draw: (sheet) => drawToy(sheet, plaything), smallPrint: whoMadeIt(plaything.nod) });

/** The same for what has its drawing and its small print somewhere else, such as a load of the other train. */
export async function showCardOf({ id, card, nod }: Plaything, { shape, address, draw, smallPrint }: { shape: CardShape; address: string; draw: (sheet: Sheet) => void; smallPrint: string }): Promise<ShownCard> {
  // The straight ones are so thin that the grain of the paper eats them.
  const [heading, told] = [card.title, card.story].map((words) => words.replaceAll("'", "’")) as [string, string];
  await cardLettering();
  const { column, title, picture, story, storyEnds, typed, small, address: foot } = LAYOUT[shape];
  const sheet = new Sheet({ ...CARD_SIZES[shape], seed: id });
  const ruler = document.createElement("canvas").getContext("2d")!;
  /** Gone over twice: a title because the child is proud of it, a story to be read when it is small. */
  const write = (line: string, y: number, size: number, color: Color, nudge: number, tilt = 0) => sheet.write(line, column.x, y, size, color, { tilt, press: 1 }).write(line, column.x + nudge, y + nudge * 0.6, size, color, { tilt, press: 1, loose: 0 });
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
  const head = fit(heading, title.size, (size) => title.most * size * LINE);
  for (const line of head.lines) {
    y += head.size * LINE;
    write(line, y - head.size * 0.12, head.size, "red", 1.6, -0.012);
  }
  const at = { x: picture.x, y: shape === "wide" ? 24 : y + 20, size: picture.width / PICTURE.width };
  sheet.within(at.x, at.y, at.size, () => draw(sheet), PICTURE);
  y = shape === "wide" ? y + 16 : at.y + PICTURE.height * at.size + 12;
  const { lines, size } = fit(told, story, () => storyEnds - y);
  for (const line of lines) write(line, (y += size * LINE), size, "black", 1.5);

  const canvas = sheet.canvas();
  const context = canvas.getContext("2d")!;
  context.fillStyle = INK;
  const type = (text: string, x: number, width: number, { top, size, line }: { top: number; size: number; line: number }, weight = 700) => {
    context.font = `${weight} ${size}px ${FONTS.typed}`;
    for (const [i, words] of wrap(context, text, width).entries()) context.fillText(words, x, top + i * line);
  };
  type(`${WAYS_BACK.really} ${card.really}`, shape === "wide" ? 34 : column.x, CARD_SIZES[shape].width - 68, typed);
  type(smallPrint, column.x, column.width, small, 400);
  const share = Math.min(1, column.width / (address.length * foot.size * 0.601));
  type(address, column.x, Infinity, { top: foot.y, size: foot.size * share, line: 0 });
  return { picture: canvas, says: [card.drawing, card.title, card.story, `${WAYS_BACK.really} ${card.really}`, smallPrint].join(" "), whoIsThisAbout: nod.kind === "company" ? linkTo(nod.official) : null };
}
