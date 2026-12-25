import { type MakeToy, MASK_EYES } from "../toy-model.ts";
import { INK, MaskBench } from "./mask-bench.ts";

const PAPER = "#b98350";
const DARK = "#8c5a30";
/** Brown paper, corners of envelopes, two toilet rolls and one eyebrow. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench).of("card");
  for (const side of [-1, 1]) mask.ball([0.014, 0.036, 0.013], DARK, [side * 0.062, 0.162, 0.035], { lean: side * -0.42, around: 11 });
  mask.ball([0.084, 0.096, 0.06], PAPER, [0, 0.096, 0.022], { around: 20 });
  // The corners of envelopes, in rows, white side out.
  for (const [row, count] of [[0, 4], [1, 3], [2, 2]] as const) for (let i = 0; i < count; i++) {
    const [x, y] = [(i - (count - 1) / 2) * 0.031, 0.038 - row * 0.0125];
    mask.ball([0.0165, 0.0125, 0.005], (i + row) % 2 ? "#fff3da" : "#e9c998", [x, y, 0.071 - Math.abs(x) * 0.22 - row * 0.008], { tilt: 0.35, turn: x * 7, around: 7 });
  }
  // Rolls, seen from the end, with an eye at the bottom of each.
  for (const side of [-1, 1]) {
    const at = (z: number) => [(side * MASK_EYES.apart) / 2 + side * 0.003, MASK_EYES.y + 0.026, z] as const;
    mask.drum(0.037, 0.037, 0.03, "#dcb584", at(0.076), { tilt: Math.PI / 2, sides: 22 }).ring(0.0345, 0.0042, "#f0d6ac", at(0.0915), { sides: 22 });
    mask.of("paint").ball([0.0315, 0.0315, 0.007], "#fff4cf", at(0.0905), { around: 18 }).ball([0.0245, 0.0245, 0.006], "#f5a92c", at(0.0945), { around: 16 }).ball([0.0165, 0.0175, 0.006], INK, at(0.0985), { around: 14 });
    const [x, y] = at(0);
    mask.ball([0.0055, 0.0055, 0.002], "#fff", [x - 0.0055, y + 0.008, 0.104], { around: 7 }).ball([0.0028, 0.0028, 0.002], "#fff", [x + 0.006, y - 0.007, 0.104], { around: 6 }).of("card");
  }
  // One, for both eyes. It isn't cross. It is concentrating.
  mask.of("felt").string([[-0.07, 0.146, 0.074], [-0.036, 0.134, 0.098], [0, 0.126, 0.1], [0.036, 0.134, 0.098], [0.07, 0.146, 0.074]], 0.0078, "#5f3a1c", 14);
  mask.of("paint").ball([0.0115, 0.017, 0.013], "#f08a2c", [0, 0.066, 0.092], { tilt: 0.3, around: 10 });
  return { group: await mask.glue() };
};
