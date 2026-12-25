import { PICTURE } from "../collapse/drawings.ts";
import { dashes } from "../collapse/drawn-things.ts";
import type { Sheet } from "../collapse/wax.ts";
import { type ToyId, toyOf } from "./toys.ts";

type Draw = (sheet: Sheet) => void;

/** On paper of `PICTURE.width` by `PICTURE.height`. */
const DRAWINGS: Partial<Record<ToyId, Draw>> = {};

function notDrawnYet(sheet: Sheet, id: ToyId): void {
  const { width, height } = PICTURE;
  const [left, top, right, bottom] = [110, 90, width - 110, height - 90];
  dashes(sheet, [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]], "pencil");
  sheet.write("not drawn yet", width / 2, height / 2 - 10, 72, "pencil", { align: "center" }).write(toyOf(id).name, width / 2, height / 2 + 56, 40, "pencil", { align: "center" });
}

export function drawToy(sheet: Sheet, id: ToyId): void {
  const draw = DRAWINGS[id];
  if (draw) draw(sheet);
  else notDrawnYet(sheet, id);
}
