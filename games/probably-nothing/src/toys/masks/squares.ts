import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatNods } from "./mask-bench.ts";

/** The duck's face, seven by seven. */
const FACE = ["..yyyy.", "yyyyyyy", "yywywyy", "yykykyy", "yoooooy", "pyrrryp", ".yyyyy."] as const;
const CEREAL: Record<string, string> = { y: "#f4c02f", w: "#fffaf0", k: "#17110d", o: "#ea7a26", r: "#c93c2c", p: "#f29aa0" };
const SIDE = 0.026;
/** Column and row of the one that came off, and is back on with tape. */
const LOOSE = [5, 1] as const;

/** Cut out of cereal boxes, and glued on a tray. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  mask.slab([0.196, 0.196, 0.014], "#6fa9c9", [0, 0.098, 0.066], {}, 0.007);
  for (const [row, colors] of FACE.entries()) for (const [column, key] of [...colors].entries()) {
    const color = CEREAL[key];
    if (!color) continue;
    const isLoose = column === LOOSE[0] && row === LOOSE[1];
    const [x, y] = [(column - 3) * SIDE, 0.098 + (3 - row) * SIDE];
    // Some are thicker than others.
    mask.chip([SIDE - 0.0015, SIDE - 0.0015, 0.01 + ((row * 3 + column * 5) % 4) * 0.0022], color, [x + (isLoose ? 0.007 : 0), y + (isLoose ? 0.004 : 0), isLoose ? 0.088 : 0.077], isLoose ? { lean: -0.32, tilt: 0.12 } : {});
    if (isLoose) mask.chip([0.05, 0.011, 0.0015], "#fff3c4", [x + 0.004, y + 0.006, 0.097], { lean: 0.5 });
  }
  return thatNods(await mask.glue(), isStill);
};
